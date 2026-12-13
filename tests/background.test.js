'use strict';
// Exercise the native host contract with a fresh JS realm for each cold start.
// No Node, DOM, TextEncoder, atob, btoa or randomness is injected into the realm.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomBytes} = require('node:crypto');
const {Chat, Link, invite} = require('../web/protocol.js');
const Mesh = require('../web/mesh.js');

function realm() {
  const js = vm.createContext(Object.create(null), {codeGeneration:{strings:false,wasm:false}});
  for (const file of ['runtime.js','vendor/nacl.js','protocol.js','mesh.js','worker.js']) {
    const source = fs.readFileSync(path.join(__dirname,'../web',file),'utf8');
    vm.runInContext(source,js,{filename:file});
  }
  return js;
}
function background(snapshot) {
  const js = realm();
  js.iskraBoot(snapshot);
  return {
    get snapshot() { return snapshot; },
    step(type,peer='',data='') {
      const result = JSON.parse(js.iskraStep(type,peer,data,randomBytes(32).toString('hex')));
      if (result.snapshot !== undefined) {
        assert.equal(typeof result.snapshot,'string');
        const parsed = JSON.parse(result.snapshot);
        assert.ok(Object.hasOwn(parsed,'chat') && Array.isArray(parsed.mesh.queue));
        snapshot = result.snapshot; // The native host commits before releasing frames.
      }
      assert.ok(Array.isArray(result.frames));
      return result.frames;
    }
  };
}

// A regular foreground peer using the existing app protocol.
function foreground(snapshot) {
  const values = new Map();
  if (snapshot) {
    const {chat,mesh} = JSON.parse(snapshot);
    if (chat) values.set('iskra1',JSON.stringify(chat));
    values.set('iskra.mesh1',JSON.stringify(mesh));
  }
  const storage = {
    getItem:key=>values.get(key)??null,
    setItem:(key,value)=>values.set(key,value),
    removeItem:key=>values.delete(key)
  };
  const chat = new Chat(storage), frames = [];
  const emit = (peer,msg)=>frames.push([peer,msg]);
  const mesh = new Mesh(storage,chat,emit);
  const link = new Link(chat,emit,()=>{},()=>{});
  return {
    chat,mesh,
    get snapshot(){return JSON.stringify({chat:chat.s,mesh:mesh.state});},
    step(type,peer,data){
      if(type==='data') (data[0]==='M'?mesh:link).data(peer,data);
      else {
        mesh[type](peer);
        if(chat.s) link[type](peer);
      }
      return frames.splice(0);
    }
  };
}

function paired(code,side,message) {
  const app = foreground();
  app.chat.pair(code,side);
  if (message) for(const m of app.chat.compose(message)) app.mesh.enqueue(m.wire);
  return background(app.snapshot);
}
function courier() {
  const app = foreground();
  app.mesh.setRelay(true);
  return background(app.snapshot);
}
const restart = node => background(node.snapshot);
const state = node => JSON.parse(node.snapshot);

function meet(a,b,transport='ble',drop=()=>false) {
  const journal=[], pending=[];
  function event(i,type,data){
    const peer = transport+':'+(1-i);
    for(const [to,frame] of [a,b][i].step(type,peer,data)) {
      assert.equal(to,peer);
      assert.ok(typeof frame==='string' && Buffer.byteLength(frame)<=4096);
      journal.push(frame);
      if(!drop(i,frame)) pending.push([1-i,frame]);
    }
  }
  event(0,'up');event(1,'up');
  while(pending.length){
    assert.ok(journal.length<5000,'endless inventory exchange');
    const [i,frame]=pending.shift();
    event(i,'data',frame);
  }
  event(0,'down');event(1,'down');
  return journal;
}

test('locked endpoints and two unpaired couriers recover across process restarts with a real ACK path',()=>{
  const code=invite();
  const text='Завтра в 7:00 у станции 🚉. «Договорились?» 中文 مرحبا\n'.repeat(16).trim();
  let a=paired(code,0,text), b=paired(code,1), c=courier(), d=courier();
  const count=state(a).chat.messages.length;
  assert.ok(count>1);
  const history=meet(a,c);
  assert.equal(state(c).mesh.queue.length,count);
  a=restart(a); c=restart(c);
  history.push(...meet(c,d,'lan'));
  d=restart(d);
  assert.deepEqual(state(d).mesh.queue,state(c).mesh.queue);
  for(const node of [c,d]){
    assert.equal(state(node).chat,null);
    assert.ok(state(node).mesh.queue.every(p=>p.kind==='relay'));
    assert.ok(!node.snapshot.includes('Завтра')&&!node.snapshot.includes(code));
  }
  history.push(...meet(d,b));
  // Interpret a background snapshot with the actual foreground classes.
  b=restart(b);
  const opened=foreground(b.snapshot);
  assert.equal(opened.chat.timeline()[0].text,text);
  assert.equal(opened.mesh.queue.length,count);
  assert.ok(opened.mesh.queue.every(p=>p.kind==='ack'));
  assert.ok(!state(a).chat.messages.some(m=>m.done));
  history.push(...meet(b,d)); // duplicate encounter does not display a second copy
  assert.equal(state(b).chat.messages.length,count);
  history.push(...meet(restart(d),c,'lan'));
  history.push(...meet(restart(c),a));
  a=restart(a);
  assert.equal(foreground(a.snapshot).chat.timeline()[0].done,true);
  assert.deepEqual(state(a).mesh.queue,[]);
  assert.ok(history.every(s=>!s.includes('Завтра')&&!s.includes(code)));
});

test('foreground and background peers interoperate in both directions and can swap roles',()=>{
  const code=invite();
  let a=foreground(paired(code,0,'С первого 📡').snapshot), b=paired(code,1,'Со второго 🔊');
  meet(a,b,'lan');
  for(const device of [a,b]){
    const messages=state(device).chat.messages;
    assert.equal(messages.length,2);
    assert.ok(messages.some(m=>m.out&&m.done));
    assert.deepEqual(state(device).mesh.queue.map(x=>x.kind),['ack']);
  }
  const text='x'.repeat(464)+'\uFEFF следующее окно';
  for(const s of a.chat.compose(text)) a.mesh.enqueue(s.wire);
  a=restart(a); b=foreground(b.snapshot);
  meet(a,b);
  assert.equal(b.chat.timeline().at(-1).text,text);
  assert.ok(state(a).chat.messages.at(-1).done);
});

test('a process killed after accepting a packet keeps the receipt until a new connection',()=>{
  const code=invite(), a=paired(code,0,'Нужна квитанция');
  let b=paired(code,1);
  meet(a,b,'ble',i=>i===1 && state(b).chat.messages.length>0);
  assert.equal(state(b).mesh.queue[0].kind,'ack');
  assert.ok(!state(a).chat.messages[0].done);
  b=restart(b);
  meet(a,b,'lan');
  assert.equal(state(b).chat.messages.length,1);
  assert.ok(state(a).chat.messages[0].done);
  assert.equal(state(a).mesh.queue.length,0);
});

test('corrupt but correctly inventoried ciphertext is not delivered, and cannot confirm the original',()=>{
  const code=invite(), a=paired(code,0,'Проверка подлинности'), b=paired(code,1);
  const corrupt=wire=>{
    const bytes=Buffer.from(wire.slice(4),'base64url');
    bytes[18]^=1;
    return 'IM1.'+bytes.toString('base64url');
  };
  function offerBad(wire,to){
    const relay=foreground(courier().snapshot);
    relay.mesh.import(corrupt(wire));
    meet(background(relay.snapshot),to);
  }
  offerBad(state(a).mesh.queue[0].wire,b);
  assert.deepEqual(state(b).chat.messages,[]);
  assert.deepEqual(state(b).mesh.queue,[]);
  meet(a,b,'ble',i=>i===1 && state(b).chat.messages.length>0);
  offerBad(state(b).mesh.queue[0].wire,a);
  assert.ok(!state(a).chat.messages[0].done);
  assert.equal(state(a).mesh.queue.length,1);
  const untrusted=paired(invite(),1);
  meet(a,untrusted);
  assert.deepEqual(state(untrusted).chat.messages,[]);
  assert.deepEqual(state(untrusted).mesh.queue,[]);
});

test('no forwarding of expired packets after a cold start or packets without relay consent',()=>{
  const code=invite(), a=paired(code,0,'Просрочено'), b=paired(code,1);
  const off=foreground(courier().snapshot);
  off.mesh.setRelay(false);
  const unpaired=background(off.snapshot);
  meet(a,unpaired);
  assert.deepEqual(state(unpaired).mesh.queue,[]);
  const expired=state(a);
  expired.mesh.queue[0].exp=Math.floor(Date.now()/1000)-10;
  expired.chat.messages[0].at=Date.now()-8*86400000;
  const cold=background(JSON.stringify(expired));
  cold.step('tick');
  meet(cold,b);
  assert.equal(state(b).chat.messages.length,0);
  assert.equal(state(b).mesh.queue.length,0);
});

test('invalid initialization and missing or malformed per-event entropy fail closed',()=>{
  const js=realm();
  assert.throws(()=>js.iskraBoot('{'));
  js.iskraBoot(paired(invite(),1).snapshot);
  for(const malformed of ['', 'a'.repeat(63), 'F'.repeat(65), 'z'.repeat(64), undefined]){
    assert.throws(()=>js.iskraStep('up','ble:1','',malformed));
  }
  const result=JSON.parse(js.iskraStep('up','lan:ok','',randomBytes(32).toString('hex').toUpperCase()));
  assert.ok(result.frames.length>0);
});

test('headless tick refills persisted chat backlog and excludes cancelled, confirmed or stale items',()=>{
  const code=invite(), a=foreground();
  a.chat.pair(code,0);
  for(const text of ['на отправку','отменено','доставлено','старше недели'])a.chat.send(text);
  const local=state(a);
  local.chat.messages[1].removed=true;
  local.chat.messages[2].done=true;
  local.chat.messages[3].at=Date.now()-8*86400000;
  const cold=background(JSON.stringify(local));
  cold.step('tick');
  assert.deepEqual(state(cold).mesh.queue.map(x=>x.wire),[local.chat.messages[0].wire]);
  const b=paired(code,1);
  meet(cold,b);
  assert.deepEqual(state(b).chat.messages.map(m=>m.text),['на отправку']);
});

test('headless runtime preserves UTF-8 boundaries and treats payloads as data',()=>{
  const text='x'.repeat(464)+'\uFEFF\u0000\u2028\u2029 / 💬\n"); globalThis.injected=true;//';
  const code=invite(), a=foreground(paired(code,1,text).snapshot), b=paired(code,0);
  meet(a,b);
  assert.equal(foreground(b.snapshot).chat.timeline()[0].text,text);
  assert.equal(a.chat.timeline()[0].done,true);
});

test('a BLE connection can refill a pending checkpoint on up without any timer ticks',()=>{
  const code=invite(), a=foreground(), b=paired(code,1);
  a.chat.pair(code,0);
  a.chat.send('Закрыли между сохранением и постановкой в очередь');
  const cold=restart(a);
  meet(cold,b);
  assert.ok(state(cold).chat.messages[0].done);
  assert.equal(state(b).chat.messages[0].text,a.chat.s.messages[0].text);
});

test('owner changes mid-inventory restart a live transport without timer or disconnect',()=>{
  const code=invite(), sender=paired(code,0,'Текущий канал'), screen=foreground(paired(code,1).snapshot);
  const a='ble:A', b='ble:B';
  const byType=(frames,op)=>frames.find(([,s])=>s.startsWith('M["'+op+'"'))?.[1];
  sender.step('up',b);
  const firstHello=byType(screen.step('up',a),'hello');
  const firstList=byType(sender.step('data',b,firstHello),'list');
  assert.ok(firstList);
  // The pending list never reaches the old UI. A repeated greeting from the
  // same owner should not reset progress. Invalid tokens must not reset it either.
  for(const stale of [firstHello,'M["hello",null]','M["hello","short"]','M["ready",{}]']){
    assert.equal(byType(sender.step('data',b,stale),'list'),undefined);
  }
  const locked=restart(screen);
  const nextHello=byType(locked.step('up',a),'hello');
  assert.notEqual(nextHello,firstHello);
  const fresh=sender.step('data',b,nextHello);
  const secondList=byType(fresh,'list');
  assert.ok(secondList,'the sender should immediately re-offer a lost batch');
  assert.notEqual(firstList,secondList);
  const pending=fresh.map(([,frame])=>[1,frame]);
  let count=0;
  while(pending.length){
    assert.ok(++count<100);
    const [i,frame]=pending.shift();
    for(const [,out] of [sender,locked][i].step('data',[b,a][i],frame))pending.push([1-i,out]);
  }
  assert.equal(state(locked).chat.messages[0].text,'Текущий канал');
  assert.ok(state(sender).chat.messages[0].done);
});

test('legacy peers without tagged greetings can still pull encrypted packets',()=>{
  const a=paired(invite(),0,'Совместимость');
  a.step('up','ble:v1');
  const offer=a.step('data','ble:v1','M["hello"]');
  const list=offer.find(([,f])=>f.startsWith('M["list",'));
  assert.ok(list);
  const [,token,[id]]=JSON.parse(list[1].slice(1));
  assert.ok(Number.isSafeInteger(token)&&token>0);
  const pull='M'+JSON.stringify(['get',token,id]);
  const packet=a.step('data','ble:v1',pull).find(([,f])=>f.startsWith('M["packet",'));
  assert.equal(JSON.parse(packet[1].slice(1))[4],state(a).mesh.queue[0].wire);
});

const Handoff = require('../web/handoff.js');
function attach(snapshot) {
  const storage=foreground(snapshot).chat.store, events=[];
  const h=new Handoff(storage,(op,data)=>events.push({
    op,data,
    // At the instant of an ACK, both durable items must already be readable.
    saved:{chat:JSON.parse(storage.getItem('iskra1')),mesh:JSON.parse(storage.getItem('iskra.mesh1'))}
  }));
  const chat=new Chat(h.store), mesh=new Mesh(h.store,chat,()=>{});
  return {storage,events,h,chat,mesh};
}

test('returning UI commits both stores before ACK and merges a late edit with background delivery',async()=>{
  const code=invite(), a=paired(code,0,'до блокировки'), b=paired(code,1,'пока экран выключен');
  const {chat,mesh,h,events}=attach(a.snapshot);
  h.ready=true;
  const edge=chat.send('закрытие окна');
  mesh.enqueue(edge.wire);
  meet(a,b); // a separate owner has checkpointed a new message and our receipt
  h.restore(a.snapshot,chat,mesh);
  mesh.refill(); // normal UI scheduling after handoff
  await Promise.resolve();
  assert.equal(events[0].op,'bgAck');
  const saved=events[0].saved;
  assert.equal(saved.chat.messages.length,3);
  assert.ok(saved.chat.messages[0].done);
  assert.ok(saved.chat.messages.some(m=>m.id===edge.id));
  assert.ok(saved.mesh.queue.some(p=>p.kind==='ack'));
  assert.ok(!saved.mesh.queue.some(p=>p.wire===saved.chat.messages[0].wire));
  assert.ok(events.slice(1).every(e=>e.op==='bgSync'));
  const last=events.at(-1);
  assert.equal(last.op,'bgSync');
  assert.deepEqual(JSON.parse(last.data),last.saved);
  assert.ok(JSON.parse(last.data).mesh.queue.some(p=>p.wire===edge.wire));
  const resumed=background(last.data);
  meet(resumed,b);
  assert.ok(state(resumed).chat.messages.find(m=>m.id===edge.id).done);
});

test('failed second store write suppresses stale UI sync and ACK until checkpoint retry succeeds',async()=>{
  const code=invite(), a=paired(code,0,'восстановить при перезапуске'), b=paired(code,1);
  const {storage,events,h,chat,mesh}=attach(b.snapshot);
  meet(a,b);
  h.ready=true;
  h.changed(); // stale queued flush from the old UI
  const write=storage.setItem;
  storage.setItem=(key,value)=>{
    if(key==='iskra.mesh1')throw Error('quota');
    write(key,value);
  };
  assert.throws(()=>h.restore(b.snapshot,chat,mesh),/quota/);
  assert.ok(h.pending);
  h.flush();
  await Promise.resolve();
  assert.deepEqual(events,[]);
  storage.setItem=write;
  h.restore(b.snapshot,chat,mesh);
  assert.equal(h.pending,false);
  assert.equal(events[0].op,'bgAck');
  assert.deepEqual(events[0].saved,state(b));
  assert.equal(chat.s.messages.length,1);
  assert.equal(mesh.queue.length,1);
});

test('wrong pair or side cannot overwrite an existing conversation during restore',async()=>{
  const code=invite(), current=paired(code,0,'сохранённая переписка');
  for(const incoming of [paired(invite(),0).snapshot,paired(code,1).snapshot,courier().snapshot,'{}']){
    const {events,h,chat,mesh}=attach(current.snapshot);
    h.ready=true;
    h.changed();
    assert.throws(()=>h.restore(incoming,chat,mesh));
    h.flush();
    await Promise.resolve();
    assert.ok(h.pending);
    assert.deepEqual(events,[]);
    assert.deepEqual(chat.s,state(current).chat);
    assert.deepEqual(mesh.state,state(current).mesh);
  }
});

test('one checkpoint per batch of foreground edits, and clear cancels a stale scheduled checkpoint',async()=>{
  const {events,h,chat,mesh}=attach(paired(invite(),0).snapshot);
  h.ready=true;
  for(const m of chat.compose('Большой текст. '.repeat(130)))mesh.enqueue(m.wire);
  await Promise.resolve();
  assert.equal(events.length,1);
  assert.equal(events[0].op,'bgSync');
  const saved=JSON.parse(events[0].data);
  assert.equal(saved.chat.messages.length,saved.mesh.queue.length);
  assert.ok(saved.chat.messages.length>2);
  h.flush();
  assert.equal(events.length,1);
  mesh.enqueue(chat.send('перед сбросом').wire);
  mesh.reset();chat.commit(null);h.clear();
  await Promise.resolve();
  assert.deepEqual(events.map(x=>x.op),['bgSync','bgClear']);
  assert.deepEqual(events.at(-1).saved,{chat:null,mesh:null});
});

test('late revocation of relay consent wins over a prior native checkpoint',async()=>{
  const initial=foreground(paired(invite(),0,'своё сообщение').snapshot);
  initial.mesh.setRelay(true);
  const old=restart(initial);
  const {h,events,chat,mesh}=attach(initial.snapshot);
  h.ready=true;
  mesh.setRelay(false);
  meet(paired(invite(),1,'не сохранять'),old);
  assert.deepEqual(state(old).mesh.queue.map(x=>x.kind),['out','relay']);
  h.restore(old.snapshot,chat,mesh);
  await Promise.resolve();
  assert.equal(mesh.relay,false);
  assert.deepEqual(mesh.queue.map(x=>x.kind),['out']);
  assert.equal(events.at(-1).op,'bgSync');
  const persisted=JSON.parse(events.at(-1).data);
  assert.equal(persisted.mesh.relay,false);
  assert.ok(persisted.mesh.queue.every(p=>p.kind!=='relay'));
});

test('resume retries the last checkpoint dropped by a detached native host, but never during restore',async()=>{
  const code=invite(), {events,h,chat,mesh}=attach(paired(code,0).snapshot);
  h.resume();
  assert.deepEqual(events,[]);
  h.ready=true;
  mesh.enqueue(chat.send('перед уходом в фон').wire);
  await Promise.resolve();
  assert.equal(events.length,1);
  const dropped=events.pop(); // The post reached the bridge after the host had detached.
  assert.equal(dropped.op,'bgSync');
  h.flush();
  assert.deepEqual(events,[]);
  h.resume();
  h.flush();
  assert.deepEqual(events,[dropped]);
  h.pending=true;
  mesh.enqueue(chat.send('нельзя перезаписать очередь').wire);
  h.resume();
  await Promise.resolve();
  assert.equal(events.length,1);
  const receiver=paired(code,1);
  meet(background(events[0].data),receiver);
  assert.equal(state(receiver).chat.messages[0].text,'перед уходом в фон');
});

test('a late local import retains its live receipt alongside native ACKs through a repeated restore',async()=>{
  const code=invite(), receiver=paired(code,1), sender=paired(code,0,'вручную');
  const {events,h,chat,mesh}=attach(receiver.snapshot);
  h.ready=true;
  // The headless owner received a different message before returning the links.
  meet(paired(code,0,'в фоне'),receiver);
  const nativeReceipt=state(receiver).mesh.queue[0];
  assert.equal(nativeReceipt.kind,'ack');
  function importManually(from){
    assert.equal(mesh.import(state(from).chat.messages[0].wire),'in');
    const id=mesh.enqueue(chat.s.messages.at(-1).wire);
    return mesh.queue.find(p=>p.id===id);
  }
  const expired=importManually(paired(code,0,'давно'));
  const localReceipt=importManually(sender);
  expired.exp=Math.floor(Date.now()/1000)-1;
  mesh.save({...mesh.state,seen:{...mesh.state.seen,[expired.id]:expired.exp}});
  for(let retry=0;retry<2;retry++){
    h.restore(receiver.snapshot,chat,mesh);
    mesh.refill();
    await Promise.resolve();
    assert.equal(chat.s.messages.length,3);
    assert.deepEqual(mesh.queue.map(p=>p.id).sort(),[nativeReceipt.id,localReceipt.id].sort());
    assert.equal(events.at(-1).op,'bgSync');
    assert.deepEqual(JSON.parse(events.at(-1).data).mesh.queue,mesh.queue);
  }
  // The sender never meets the recipient directly. The merged ACK must travel separately.
  const relay=courier();
  meet(background(events.at(-1).data),relay);
  meet(relay,sender);
  assert.ok(state(sender).chat.messages[0].done);
});
