'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Chat,invite,Collector,frames} = require('../web/protocol.js');
const Mesh = require('../web/mesh.js');

function storage() {
  const values = new Map();
  return {
    getItem:key=>values.get(key) ?? null,
    setItem:(key,value)=>values.set(key,value),
    removeItem:key=>values.delete(key)
  };
}

// Deliver native events explicitly, including non-simultaneous contacts and loss.
function network() {
  const nodes = {}, pending = [], history = [];
  function phone(name, code, side) {
    const store = nodes[name]?.store || storage(), chat = new Chat(store);
    if (code) chat.pair(code,side);
    const node = {store,chat,events:[],changes:0};
    node.mesh = new Mesh(store,chat,(to,data) => {
      assert.equal(data[0],'M');
      assert.ok(Buffer.byteLength(data) <= 4096);
      pending.push({from:name,to,data});
      history.push(data);
    },result=>node.events.push(result),()=>node.changes++);
    nodes[name] = node;
    return node;
  }
  function flush() {
    for (let count=0;pending.length;count++) {
      if (count > 30000) throw Error('Protocol loop');
      const {from,to,data} = pending.shift();
      nodes[to].mesh.data(from,data);
    }
  }
  function up(a,b) { nodes[a].mesh.up(b); nodes[b].mesh.up(a); }
  function down(a,b) { nodes[a].mesh.down(b); nodes[b].mesh.down(a); }
  function meet(a,b) { up(a,b); flush(); down(a,b); }
  return {phone,pending,history,flush,up,down,meet};
}

test('two unpaired couriers, six separate meetings, offline restarts and a real return receipt', () => {
  const net = network(), code = invite();
  let a = net.phone('a',code,0), b = net.phone('b',code,1);
  let c = net.phone('c'), d = net.phone('d');
  const message = a.chat.send('Подойду к переправе утром');
  a.mesh.enqueue(message.wire);
  c.mesh.setRelay(true);
  d.mesh.setRelay(true);
  net.meet('a','c');
  assert.equal(c.mesh.queue[0].kind,'relay');
  assert.equal(c.mesh.queue[0].exp,a.mesh.queue[0].exp);
  assert.equal(c.chat.s,null);
  assert.equal(c.events.length,0);
  assert.ok(!a.chat.s.messages[0].done);
  c = net.phone('c');
  assert.equal(c.mesh.relay,true);
  net.meet('c','d');
  d = net.phone('d');
  assert.equal(d.mesh.queue[0].wire,message.wire);
  net.meet('d','b');
  assert.equal(b.events[0].text,message.text);
  assert.equal(b.mesh.queue[0].kind,'ack');
  assert.ok(!a.chat.s.messages[0].done);
  net.meet('d','b'); // already delivered
  assert.equal(b.chat.s.messages.length,1);
  assert.equal(b.events.length,1);
  net.meet('d','c');
  a = net.phone('a');
  net.meet('c','a');
  assert.equal(a.chat.s.messages[0].done,true);
  assert.deepEqual(a.events,[{ack:true,duplicate:false}]);
  assert.equal(a.mesh.queue.length,0);
  assert.equal(net.phone('a').chat.s.messages[0].done,true);
  for (const raw of [...net.history,c.store.getItem('iskra.mesh1')]) {
    assert.ok(!raw.includes(message.text) && !raw.includes(code));
  }
});

test('default opt-out, manual transport, toggles, dropping and reset', () => {
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1);
  const c = net.phone('c');
  const m = a.chat.send('Встреча на станции');
  assert.equal(c.mesh.relay,false);
  assert.throws(()=>c.mesh.import(m.wire));
  assert.throws(()=>c.mesh.enqueue(m.wire));
  assert.throws(()=>a.mesh.enqueue('IM1.!!!'));
  a.mesh.enqueue(m.wire);
  net.up('a','c'); net.flush();
  assert.equal(c.mesh.queue.length,0);
  c.mesh.setRelay(true); net.flush();
  assert.equal(c.mesh.queue.length,1);
  c.mesh.setRelay(false);
  assert.equal(c.mesh.queue.length,0);
  c.mesh.setRelay(true); net.flush();
  assert.equal(c.mesh.queue[0].wire,m.wire);
  net.down('a','c');
  c.mesh.reset();
  c.mesh.setRelay(true);
  const receiver = new Collector();
  let rebuilt;
  for (const fragment of frames(m.wire)) {
    const result = receiver.push(fragment);
    if (result?.wire) { rebuilt = result.wire; break; }
  }
  assert.equal(c.mesh.import(rebuilt),'relay');
  assert.equal(c.mesh.import(rebuilt),'duplicate');
  assert.equal(c.mesh.queue.length,1);
  assert.equal(b.mesh.import(c.mesh.queue[0].wire),'in');
  assert.equal(b.mesh.import(m.wire),'duplicate');
  assert.equal(b.events.length,1);
  assert.equal(b.mesh.queue.length,0); // manual return channel
  b.mesh.enqueue(b.events[0].wire);
  assert.equal(a.mesh.import(b.mesh.queue[0].wire),'ack');
  assert.equal(a.mesh.queue.length,0);
  assert.equal(a.mesh.import(b.events[0].wire),'duplicate');
  c.mesh.drop(c.mesh.queue[0].id);
  assert.equal(c.mesh.import(m.wire),'duplicate');
  assert.equal(c.mesh.queue.length,0);
  c.mesh.reset();
  assert.equal(net.phone('c').mesh.relay,false);
});

test('simultaneous neighbours, cyclic topology, and reassembly of many pages', () => {
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1);
  const c = net.phone('c'), d = net.phone('d',invite(),1);
  c.mesh.setRelay(true); d.mesh.setRelay(true);
  net.up('a','c'); net.up('a','d'); net.up('c','d'); net.up('d','b'); net.flush();
  const text = '🌊 Всё ещё в пути. '.repeat(450).trim();
  const messages = a.chat.compose(text);
  assert.ok(messages.length > 24);
  for (const m of messages) a.mesh.enqueue(m.wire);
  assert.equal(net.pending.length,2,'only one page in flight per neighbour');
  net.flush();
  assert.equal(b.chat.timeline()[0].text,text);
  assert.equal(b.events.length,messages.length);
  assert.equal(a.chat.timeline()[0].done,true);
  assert.equal(a.mesh.queue.length,0);
  assert.equal(d.chat.s.messages.length,0);
  for (const device of [c,d]) {
    assert.equal(device.mesh.queue.length,2*messages.length);
    assert.ok(device.mesh.queue.every(p => p.kind === 'relay'));
  }
  assert.equal(net.pending.length,0);
});

test('an inventory acknowledgement, forged packet or duplicate never confirms delivery', () => {
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1);
  const c = net.phone('c');
  const m = a.chat.send('Дождись подтверждения');
  a.mesh.enqueue(m.wire);
  net.meet('a','c');
  assert.ok(!a.chat.s.messages[0].done);
  const damaged = wire => {
    const bytes = Buffer.from(wire.slice(4),'base64url');
    bytes[20] ^= 128;
    return 'IM1.' + bytes.toString('base64url');
  };
  c.mesh.setRelay(true);
  c.mesh.import(damaged(m.wire));
  net.meet('c','b');
  assert.deepEqual(b.chat.s.messages,[]);
  assert.equal(b.mesh.queue.length,0);
  c.mesh.import(m.wire);
  net.meet('c','b');
  assert.equal(b.chat.s.messages.length,1);
  assert.throws(()=>a.mesh.import(damaged(b.events[0].wire)));
  assert.ok(!a.chat.s.messages[0].done);
  assert.equal(a.mesh.import(m.wire),'duplicate');
  assert.equal(a.mesh.import(b.events[0].wire),'ack');
  assert.equal(a.chat.s.messages[0].done,true);
  assert.equal(a.mesh.queue.length,0);
});

test('stalled transfers retry on tick, unlike expired packets which stop permanently', t => {
  let ms = 1_800_000_000_000;
  t.mock.method(Date,'now',()=>ms);
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1), c = net.phone('c');
  c.mesh.setRelay(true);
  const message = a.chat.send('Нужен повтор');
  a.mesh.enqueue(message.wire);
  a.mesh.up('c'); net.flush(); // peer not yet listening
  c.mesh.up('a'); net.flush();
  assert.equal(c.mesh.queue.length,1);
  net.down('a','c');
  ms += 86400*1000;
  net.up('c','b');
  net.pending.length = 0;
  c.mesh.tick(); b.mesh.tick();
  while (net.pending.length) {
    const {from,data,to} = net.pending.shift();
    if (!data.startsWith('M["packet"')) ({b,c})[to].mesh.data(from,data);
  }
  assert.equal(b.mesh.queue.length,0);
  ms += 25_000;
  c.mesh.tick(); b.mesh.tick(); net.flush();
  assert.equal(b.events[0].text,message.text);
  assert.equal(c.mesh.queue.find(p=>p.wire===message.wire).exp,a.mesh.queue[0].exp);
  ms += 6 * 86400*1000;
  c.mesh.tick(); a.mesh.tick();
  assert.equal(a.mesh.queue.length,0);
  assert.equal(c.mesh.queue.length,1); // only the newer receipt
  assert.ok(!a.chat.s.messages[0].done);
  ms += 86400*1000;
  assert.equal(net.phone('c').mesh.queue.length,0);
});

test('quota failures and malformed inputs cannot create local receipts', () => {
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1);
  const m = a.chat.send('Только после сохранения');
  a.mesh.enqueue(m.wire);
  const write = b.store.setItem;
  b.store.setItem = () => { throw Error('quota'); };
  net.meet('a','b');
  assert.equal(b.chat.s.messages.length,0);
  assert.equal(b.mesh.queue.length,0);
  assert.ok(!a.chat.s.messages[0].done);
  b.store.setItem = write;
  b.mesh.up('bad');
  for (const frame of ['M[','M[]','M'+JSON.stringify(['packet',1,'x',0,m.wire]),null,1,{},'M'.repeat(4097),'D'+m.wire]) {
    b.mesh.data('bad',frame);
  }
  assert.equal(b.chat.s.messages.length,0);
  for (const wire of [code,'IM1.bad','IM1.'+'A'.repeat(685),m.wire+'=',null,{},'']) {
    assert.throws(()=>b.mesh.import(wire));
  }
  net.pending.length=0;
  net.meet('a','b');
  assert.equal(b.chat.s.messages.length,1);
  assert.equal(a.chat.s.messages[0].done,true);
});

test('separate queue quotas, direct-link receipts and explicit outgoing control', () => {
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1), c = net.phone('c',invite(),0);
  const own = a.chat.send('Моё');
  a.mesh.setRelay(true);
  for (let i=0;i<195;i++) a.mesh.import(c.chat.send('Пакет '+i).wire);
  assert.equal(a.mesh.queue.length,192);
  assert.ok(a.mesh.queue.every(e => e.kind === 'relay'));
  a.mesh.enqueue(own.wire);
  a.mesh.enqueue(own.wire);
  assert.equal(a.mesh.queue.length,193);
  a.mesh.setRelay(false);
  assert.deepEqual(a.mesh.queue.map(p=>p.wire),[own.wire]);
  a.chat.receive(b.chat.receive(own.wire).wire);
  a.mesh.tick();
  assert.equal(a.mesh.queue.length,0);
  assert.throws(()=>a.mesh.enqueue(own.wire));
  a.chat.send('Только напрямую');
  net.meet('a','b');
  assert.equal(b.chat.s.messages.length,1);
});

test('invalid packet content and out-of-range relay lifetimes are not accepted', () => {
  const net = network(), code = invite();
  const a = net.phone('a',code,0), b = net.phone('b',code,1);
  const wire = a.chat.send('Срок доставки').wire;
  const id = a.mesh.enqueue(wire);
  const now = Math.floor(Date.now()/1000);
  b.mesh.up('x');
  let token = 0;
  for (const [exp,data] of [[0,wire],[now-1,wire],[now+8*86400,wire],
    [now+500,'IM1.bad'],[now+500,a.chat.send('Подмена').wire]]) {
    b.mesh.data('x','M'+JSON.stringify(['list',++token,[id]]));
    b.mesh.data('x','M'+JSON.stringify(['packet',token,id,exp,data]));
    assert.equal(b.chat.s.messages.length,0);
    assert.equal(b.mesh.queue.length,0);
  }
  net.pending.length=0;
  b.mesh.down('x');
  net.meet('a','b');
  assert.equal(a.chat.s.messages[0].done,true);
});

test('synchronous links can drain a long backlog without a recursive call per packet', () => {
  const code = invite(), a = new Chat(storage()), b = new Chat(storage());
  a.pair(code,0); b.pair(code,1);
  const left = new Mesh(a.store,a,(_,msg)=>right.data('a',msg));
  const right = new Mesh(b.store,b,(_,msg)=>left.data('b',msg));
  const text = 'Ёжик в тумане. '.repeat(1900).trim();
  const packets = a.compose(text);
  assert.ok(packets.length > 100);
  for (const message of packets) left.enqueue(message.wire);
  left.up('b'); right.up('a');
  assert.equal(b.timeline()[0].text,text);
  assert.equal(a.timeline()[0].done,true);
  assert.equal(left.queue.length,0);
});
