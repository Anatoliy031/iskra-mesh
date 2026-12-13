/* Искра. Optional store-carry-forward transport for intact IM1 ciphertexts.
 * A neighbour can offer a packet or request one. Neither action confirms delivery.
 * Only Chat.receive authenticates the other endpoint's encrypted receipt. */
(function (root) {
'use strict';
const node = typeof module === 'object';
const nacl = node ? require('./vendor/nacl.js') : root.nacl;
const KEY = 'iskra.mesh1', WEEK = 7 * 86400, PAGE = 12, RETRY = 20;
const LIMIT = {out:512, ack:512, relay:192};
const now = () => Math.floor(Date.now() / 1000);
const validID = id => typeof id === 'string' && /^[\w-]{22}$/.test(id);
const base64 = s => btoa(s).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const empty = () => ({relay:false, queue:[], seen:{}});

// Hash the whole ciphertext. A corrupt packet with a copied nonce must not
// prevent the original packet from being requested or authenticated later.
function identity(wire) {
  const invalid = () => { throw Error('Нужен целый пакет сообщения «Искры»'); };
  if (typeof wire !== 'string' || !/^IM1\.[\w-]{46,684}$/.test(wire) || wire.length % 4 === 1) invalid();
  const encoded = wire.slice(4);
  const bytes = atob(encoded.replace(/-/g,'+').replace(/_/g,'/'));
  if (base64(bytes) !== encoded) invalid();
  return base64(String.fromCharCode(...nacl.hash(new TextEncoder().encode(wire)).slice(0,16)));
}

class Mesh {
  constructor(storage, chat, emit, received=()=>{}, changed=()=>{}) {
    this.storage = storage;
    this.chat = chat;
    this.emit = emit;
    this.received = received;
    this.changed = changed;
    this.peers = new Map();
    this.frames = [];
    this.state = JSON.parse(storage.getItem(KEY) || 'null') || empty();
    this.clean(false);
  }

  get queue() { return this.state.queue; }
  get relay() { return this.state.relay; }

  save(next, notify=true) {
    try { this.storage.setItem(KEY, JSON.stringify(next)); }
    catch (_) { throw Error('Не удалось сохранить очередь. Освободите место на телефоне.'); }
    this.state = next;
    if (notify) {
      this.changed();
      for (const p of this.peers.values()) this.offer(p);
    }
  }

  clean(notify=true) {
    const t = now(), seen = {...this.state.seen};
    let changed = false;
    for (const id of Object.keys(seen)) if (seen[id] <= t) { delete seen[id]; changed = true; }
    // A receipt may have arrived directly, for example via the camera.
    const active = new Set((this.chat.s?.messages || []).filter(m => !m.done).map(m => m.wire));
    const queue = this.queue.filter(p => p.exp > t && (p.kind === 'relay' ? this.relay : active.has(p.wire)));
    if (changed || queue.length !== this.queue.length) this.save({...this.state, queue, seen}, notify);
  }

  setRelay(on) {
    const relay = !!on;
    if (relay === this.relay) return;
    const queue = relay ? this.queue : this.queue.filter(p => p.kind !== 'relay');
    const seen = {...this.state.seen};
    if (!relay) for (const p of this.queue) if (p.kind === 'relay') delete seen[p.id];
    this.save({relay, queue, seen});
    if (relay) for (const p of this.peers.values()) this.send(p,'refresh');
  }

  reset() {
    this.storage.removeItem(KEY);
    this.state = empty();
    this.frames.length = 0;
    for (const p of this.peers.values()) {
      p.known.clear();
      p.incoming = p.outgoing = null;
    }
    this.changed();
  }

  drop(id) {
    const queue = this.queue.filter(p => p.id !== id);
    if (queue.length !== this.queue.length) this.save({...this.state,queue});
  }

  has(id) {
    return this.state.seen[id] > now() || this.queue.some(p => p.id === id && p.exp > now());
  }

  // Distinct quotas prevent strangers from exhausting outgoing or receipt slots.
  // Keep a short record of dropped/evicted packets to break cycles across restarts.
  record(id, exp, entry=null) {
    const seen = {...this.state.seen, [id]:exp};
    let queue = this.queue;
    if (entry && !queue.some(p => p.id === entry.id)) {
      const kind = entry.kind;
      if (queue.filter(p => p.kind === kind).length >= LIMIT[kind]) {
        if (kind === 'out') throw Error('В очереди уже 512 исходящих пакетов. Освободите место.');
        const oldest = queue.find(p => p.kind === kind);
        queue = queue.filter(p => p !== oldest);
      }
      queue = [...queue, entry];
      seen[entry.id] = entry.exp;
    }
    const keys = Object.keys(seen);
    for (let i=0; i<keys.length-3072; ++i) delete seen[keys[i]];
    this.save({...this.state,queue,seen});
  }

  // Merge only receipts created at the moment the foreground detached.
  // Never extend a lifetime, revive a deleted receipt or exceed the usual cap.
  mergeReceipts(state, late) {
    if (!late.size) return;
    const ids = new Set(state.queue.map(p=>p.id));
    const t = now();
    for (const p of this.queue) {
      if (p.kind !== 'ack' || !late.has(p.wire) || p.exp <= t || ids.has(p.id)) continue;
      if (state.queue.filter(q=>q.kind==='ack').length >= LIMIT.ack)
        state.queue.splice(state.queue.findIndex(q=>q.kind==='ack'),1);
      state.queue.push(p);
      state.seen[p.id] = p.exp;
      ids.add(p.id);
    }
    const keys = Object.keys(state.seen);
    for (let i=0; i<keys.length-3072; ++i) delete state.seen[keys[i]];
  }

  // Refill the same persistent outbox after launch, a UI handoff or a receipt.
  refill() {
    if (!this.chat.s) return;
    const queued = new Set(this.queue.map(p=>p.wire));
    let remaining = LIMIT.out - this.queue.filter(p=>p.kind==='out').length;
    const earliest = Date.now() - WEEK*1000;
    for (const m of this.chat.s.messages) {
      if (!m.out || m.done || m.removed || queued.has(m.wire) || m.at<=earliest) continue;
      if (remaining--<=0) break;
      this.enqueue(m.wire);
    }
  }

  enqueue(wire) {
    const id = identity(wire);
    const message = this.chat.s?.messages.find(m => m.wire === wire);
    if (!message) throw Error('Выберите своё сообщение или квитанцию для отправки');
    if (message.done) throw Error('Доставка уже подтверждена');
    this.clean();
    if (this.queue.some(p => p.id === id)) return id;
    const exp = now() + WEEK;
    for (const p of this.peers.values()) p.known.delete(id);
    this.record(id, exp, {id, wire, exp, kind:message.out ? 'out' : 'ack'});
    return id;
  }

  // Camera, sound and pasted IM1 packets carry no relay metadata. A manual
  // import starts a fresh local lifetime and leaves the return channel to the user.
  import(wire) {
    this.clean();
    return this.accept(wire, identity(wire), now() + WEEK, false);
  }

  accept(wire, id, exp, automatic) {
    if (this.has(id)) return 'duplicate';
    let result;
    if (this.chat.s) {
      if (this.chat.s.messages.some(m => m.wire === wire)) return 'duplicate';
      try { result = this.chat.receive(wire); }
      catch (error) {
        // Never treat storage failures or rejected local receipts as foreign mail.
        if (error.message !== 'Другая пара или повреждённое сообщение') throw error;
      }
    }
    if (!result) {
      if (!this.relay && !this.chat.s) throw Error('Сначала создайте пару или включите ретрансляцию.');
      if (!this.relay) throw Error('Это пакет другой пары или данные повреждены. Для переноса чужих пакетов включите ретрансляцию.');
      this.record(id, exp, {id, wire, exp, kind:'relay'});
      return 'relay';
    }
    let receipt = null;
    if (result.ack) this.clean();
    else if (automatic) {
      const ackID = identity(result.wire);
      if (!this.has(ackID)) receipt = {id:ackID, wire:result.wire, exp:now()+WEEK, kind:'ack'};
    }
    this.record(id, exp, receipt);
    if (result.duplicate) return 'duplicate';
    this.received(result);
    return result.ack ? 'ack' : 'in';
  }

  // Each direction advances independently: inventory page, one pull at a time,
  // then next page. A page response is flow control only. Nothing here sets done.
  up(peer) {
    // The same GATT/TCP connection may outlive the UI or headless interpreter.
    // Start a distinct inventory session and avoid reusing an in-flight page
    // number after a cold start. A tag identifies a session, never a person.
    const bytes = nacl.randomBytes(16);
    const tag = base64(String.fromCharCode(...bytes));
    let seq = 0;
    for (let i=0; i<6; i++) seq = 256*seq + bytes[i];
    const p = {peer, tag, seq, ready:false, known:new Set(), ping:now(), incoming:null, outgoing:null};
    this.peers.set(peer,p);
    this.send(p,'hello',p.tag);
  }

  down(peer) { this.peers.delete(peer); }

  send(p,...parts) {
    // Also support synchronous transports without recursive calls per fragment.
    this.frames.push([p,'M'+JSON.stringify(parts)]);
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.frames.length) {
        const [target,frame] = this.frames.shift();
        if (this.peers.get(target.peer) === target) this.emit(target.peer,frame);
      }
    } finally { this.sending = false; }
  }

  offer(p) {
    if (!p.ready || p.outgoing) return;
    const ids = [], t = now();
    for (const kind of ['ack','out','relay']) {
      for (const entry of this.queue) {
        if (entry.kind === kind && entry.exp > t && !p.known.has(entry.id)) ids.push(entry.id);
        if (ids.length === PAGE) break;
      }
      if (ids.length === PAGE) break;
    }
    if (!ids.length) return;
    const token = ++p.seq;
    p.outgoing = {token,ids,at:t};
    this.send(p,'list',token,ids);
  }

  next(p) {
    const page = p.incoming;
    if (!page) return;
    while (page.ids.length && (this.chat.s || this.relay)) {
      const id = page.ids.shift();
      if (this.has(id)) continue;
      page.waiting = id;
      page.at = now();
      this.send(p,'get',page.token,id);
      return;
    }
    p.incoming = null;
    this.send(p,'next',page.token);
  }

  data(peer,msg) {
    const p = this.peers.get(peer);
    if (!p || typeof msg !== 'string' || msg[0] !== 'M' || msg.length > 4096) return;
    let parts;
    try { parts = JSON.parse(msg.slice(1)); } catch (_) { return; }
    if (!Array.isArray(parts)) return;
    const [op,token,value,expiry,wire] = parts;
    const t = now();
    if (op === 'hello' || op === 'ready' || op === 'refresh') {
      // v0.1 omits the tag and ignores the new extra field. For v0.2 a
      // changed tag means the remote app switched owners mid-transfer.
      // Re-offer immediately instead of waiting for a background timer.
      if (op !== 'refresh' && parts.length !== 1) {
        if (parts.length !== 2 || !validID(token)) return;
        if (p.remoteTag !== token) {
          p.remoteTag = token;
          p.known.clear();
          p.incoming = p.outgoing = null;
        }
      }
      p.ready = true;
      if (op === 'hello') this.send(p,'ready',p.tag);
      if (op === 'refresh') p.known.clear();
      this.offer(p);
      return;
    }
    if (!Number.isSafeInteger(token) || token < 1) return;
    if (op === 'list') {
      if (!Array.isArray(value) || value.length > PAGE || !value.every(validID)) return;
      if (p.incoming && t - p.incoming.at < RETRY) return;
      p.incoming = {token,ids:value,at:t};
      this.next(p);
    } else if (op === 'get' && p.outgoing?.token === token && p.outgoing.ids.includes(value)) {
      p.outgoing.at = t;
      const item = this.queue.find(e => e.id === value && e.exp > t);
      this.send(p,'packet',token,value,item?.exp || 0,item?.wire || null);
    } else if (op === 'packet' && p.incoming?.token === token && p.incoming.waiting === value) {
      if (Number.isSafeInteger(expiry) && expiry > t && expiry <= t + WEEK + 300) {
        try {
          if (identity(wire) === value) {
            p.known.add(value);
            this.accept(wire,value,Math.min(expiry,t+WEEK),true);
          }
        } catch (_) { /* A bad or unrelated packet cannot block the rest of the page. */ }
      }
      this.next(p);
    } else if (op === 'next' && p.outgoing?.token === token) {
      for (const id of p.outgoing.ids) p.known.add(id);
      p.outgoing = null;
      this.offer(p);
    }
  }

  tick() {
    this.clean();
    const t = now();
    for (const p of this.peers.values()) {
      if (p.incoming && t - p.incoming.at >= RETRY) p.incoming = null;
      if (p.outgoing && t - p.outgoing.at >= RETRY) p.outgoing = null;
      if (p.known.size > 2048) p.known = new Set(this.queue.filter(e => p.known.has(e.id)).map(e => e.id));
      if (!p.ready || t - p.ping >= 30) {
        p.ping = t;
        this.send(p,'hello',p.tag);
      }
      this.offer(p);
    }
  }
}

root.Mesh = Mesh;
if (node) module.exports = Mesh;
})(globalThis);
