/* Искра v1. The invitation is a secret, not a public handle. Exactly two endpoints. */
(function(root){
'use strict';
const node=typeof module==='object';
const N=node?require('./vendor/nacl.js'):root.nacl;
const F=node?require('./fec.js'):root.Fec;
const enc=s=>new TextEncoder().encode(s), dec=b=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);
const b64=b=>btoa(String.fromCharCode(...b)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const fail=s=>{throw Error(s)};
function un64(s){
 if(typeof s!=='string'||s.length>900||!/^[a-zA-Z0-9_-]+$/.test(s)||s.length%4===1)fail('Неверный формат');
 const b=Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
 if(b64(b)!==s)fail('Код повреждён'); return b;
}
const MAX=480, UNIT=31, ABC='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const digest=(s,n)=>[...N.hash(enc(s)).subarray(0,n)].map(b=>ABC[b&31]).join('');
const group=s=>'I1-'+s.match(/.{1,4}/g).join('-');
function invite(){
 const raw=Array.from(N.randomBytes(24),x=>ABC[x&31]).join('');
 return group(raw+digest('check/'+raw,4));
}
function normalize(s){
 const t=String(s).trim().toUpperCase().replace(/[-\s]/g,'').replace(/^I1/,'');
 if(t.length!==28||![...t].every(c=>ABC.includes(c))||digest('check/'+t.slice(0,24),4)!==t.slice(24))
   fail('Проверьте код пары. Нужен код с префиксом I1.');
 return group(t);
}
const key=code=>N.hash(enc('iskra:1/'+normalize(code))).slice(0,32);
function packet(code,side,kind,data){
 const nonce=N.randomBytes(16), iv=Uint8Array.of(...enc('ISKRA-01'),...nonce);
 const raw=N.secretbox(Uint8Array.of(side*4+kind,...data),iv,key(code));
 return 'IM1.'+b64(Uint8Array.of(...nonce,...raw));
}
function body(w){
 if(typeof w!=='string'||!w.startsWith('IM1.'))fail('Это не сообщение «Искры»');
 const b=un64(w.slice(4)); if(b.length<34||b.length>MAX+33)fail('Неверный размер сообщения');
 return b;
}
function open(code,side,w){
 const b=body(w),id=b64(b.slice(0,16));
 const raw=N.secretbox.open(b.slice(16),Uint8Array.of(...enc('ISKRA-01'),...b.slice(0,16)),key(code));
 if(!raw)fail('Другая пара или повреждённое сообщение');
 const kind=raw[0]-4*(1-side);
 if(kind===1){const text=dec(raw.slice(1));if(!text.trim())fail('Пустое сообщение');return {id,text};}
 if(kind===3&&raw.length>17&&raw.length<=MAX+1){
  const v=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
  const index=v.getUint32(9),total=v.getUint32(13);
  if(index>=total||total<2)fail('Неверный номер части');
  return {id,text:dec(raw.slice(17)),index,total,group:b64(raw.slice(1,9))};
 }
 if(kind===2&&raw.length===17)return {id,ack:b64(raw.slice(1))};
 fail('Это не входящее сообщение для этого телефона');
}
class Chat{
 constructor(storage){
  this.store=storage;
  this.s=JSON.parse(storage.getItem('iskra1')||'null');
  if(this.s)normalize(this.s.code);
 }
 commit(s){
  if(s)this.store.setItem('iskra1',JSON.stringify(s));else this.store.removeItem('iskra1');
  this.s=s;
 }
 pair(code,side){
  if(this.s)fail('Сначала завершите текущую пару');
  if(![0,1].includes(side))fail('Неизвестная роль');
  this.commit({code:normalize(code),side,messages:[]});
 }
 get mark(){return digest('mark/'+this.s.code,6);}
 append(m){this.commit({...this.s,messages:[...this.s.messages,m]});return m;}
 compose(text){
  text=text.trim();
  if(enc(text).length<=MAX)return [this.send(text)];
  const parts=[];
  let piece='',used=0;
  for(const cp of text){
    const size=enc(cp).length;
    if(used+size>MAX-16){parts.push(piece);piece='';used=0;}
    piece+=cp;used+=size;
  }
  parts.push(piece);
  const tag=N.randomBytes(8),total=parts.length,group=b64(tag),at=Date.now();
  const messages=parts.map((text,index)=>{
   const h=new Uint8Array(16),view=new DataView(h.buffer);
   h.set(tag);view.setUint32(8,index);view.setUint32(12,total);
   const wire=packet(this.s.code,this.s.side,3,Uint8Array.of(...h,...enc(text)));
   return {id:b64(body(wire).slice(0,16)),text,wire,out:true,at,index,total,group};
  });
  this.commit({...this.s,messages:[...this.s.messages,...messages]});
  return messages;
 }
 timeline(){
  const groups=new Map(),rows=[];
  for(const m of this.s.messages){
    const group=(m.out?'O':'I')+(m.group||m.id);
    let r=groups.get(group);
    if(!r){r={out:m.out,at:m.at,total:m.total||1,items:[]};groups.set(group,r);rows.push(r);}
    r.items.push(m);
  }
  for(const r of rows){
    r.items.sort((a,b)=>(a.index||0)-(b.index||0));
    r.complete=r.items.length===r.total&&r.items.every((m,i)=>(m.index||0)===i&&(m.total||1)===r.total);
    r.text=r.complete?r.items.map(m=>m.text).join(''):'';
    r.done=r.out&&r.complete&&r.items.every(m=>m.done);
  }
  return rows;
 }
 send(text){
  text=text.trim();
  if(!text||enc(text).length>MAX)fail('Нужно от 1 до 480 байт');
  const wire=packet(this.s.code,this.s.side,1,enc(text));
  return this.append({id:b64(body(wire).slice(0,16)),text,wire,out:true,at:Date.now()});
 }
 receive(wire){
  const {code,side,messages}=this.s;
  const r=open(code,side,wire);
  if(r.ack){
   const m=messages.find(m=>m.id===r.ack&&m.out);
   if(!m)fail('Нет исходного сообщения для квитанции');
   if(!m.done)this.commit({...this.s,messages:messages.map(x=>x===m?{...m,done:true}:x)});
   return {ack:true,duplicate:!!m.done};
  }
  const prev=messages.find(m=>!m.out&&m.id===r.id);
  if(prev)return {...prev,duplicate:true};
  const ack=packet(code,side,2,un64(r.id));
  return this.append({...r,wire:ack,out:false,at:Date.now()});
 }
}
function shape(len){const k=Math.ceil(len/UNIT);return {k,n:k+Math.ceil(k/2)};}
function frames(wire){
 const b=body(wire), {n}=shape(b.length), tag=N.hash(b).slice(0,6);
 return F.split(b,UNIT,n).map((part,i)=>Uint8Array.of(...tag,b.length>>8,b.length&255,i,...part));
}
class Collector{
 constructor(){this.bins=new Map();}
 push(frame){
  if(!(frame instanceof Uint8Array)||frame.length!==40)return null;
  const tag=b64(frame.slice(0,6)),len=frame[6]*256+frame[7],index=frame[8];
  const {k,n}=shape(len);
  if(len<34||len>MAX+33||index>=n)return null;
  const id=tag+'-'+len;
  if(!this.bins.has(id)){
   if(this.bins.size>=8)this.bins.delete(this.bins.keys().next().value);
   this.bins.set(id,new Map());
  }
  const parts=this.bins.get(id);parts.set(index,frame.slice(9));
  if(parts.size<k)return {have:parts.size,k,n};
  this.bins.delete(id);
  const bytes=F.recover([...parts],k).slice(0,len);
  if(b64(N.hash(bytes).slice(0,6))!==tag)fail('Часть сигнала повреждена. Повторите ещё раз.');
  return {have:k,k,n,wire:'IM1.'+b64(bytes)};
 }
}
// A random challenge per link prevents discovery by a static pair identifier.
// All data are separately authenticated under the pair key. No forwarding.
class Link{
 constructor(chat,emit,received,changed){
  this.chat=chat;this.emit=emit;this.received=received;this.changed=changed;this.peers=new Map();
 }
 up(peer){
  this.peers.set(peer,{token:b64(N.randomBytes(16)),ready:false,pending:[]});
  this.hello(peer);
 }
 hello(peer){this.emit(peer,'H'+this.peers.get(peer).token);}
 down(peer){this.peers.delete(peer);this.changed();}
 get ready(){return [...this.peers.values()].some(p=>p.ready);}
 tick(){for(const [peer,p] of this.peers)if(!p.ready)this.hello(peer);}
 proof(token,side){
  const sk=N.hash(enc('proof/'+this.chat.s.code+'/'+side)).slice(0,32);
  return b64(N.secretbox(new Uint8Array(0),Uint8Array.of(...enc('ISKRA-H1'),...un64(token)),sk));
 }
 send(wire){
  for(const [peer,p] of this.peers)if(p.ready){this.emit(peer,'D'+wire);return true;}
  return false;
 }
 data(peer,s){
  const p=this.peers.get(peer);
  if(!this.chat.s||!p||typeof s!=='string'||s.length>800)return;
  try{
   if(s[0]==='H'&&s.length===23){
    this.emit(peer,'P'+this.proof(s.slice(1),this.chat.s.side));
    if(!p.greeted){p.greeted=true;this.hello(peer);}
   }else if(s[0]==='P'&&!p.ready&&s.slice(1)===this.proof(p.token,1-this.chat.s.side)){
    p.ready=true;this.changed();
    for(const frame of p.pending.splice(0))this.data(peer,frame);
   }else if(s[0]==='D'&&!p.ready){
    if(p.pending.length<4)p.pending.push(s);
   }else if(s[0]==='D'&&p.ready){
    const r=this.chat.receive(s.slice(1));
    if(!r.ack)this.emit(peer,'D'+r.wire);
    this.received(r);
   }
  }catch(e){if(p.ready&&s[0]==='D')this.received({error:e.message});}
 }
}
root.Iskra={Chat,Link,invite,normalize,frames,Collector,MAX,enc};
if(node)module.exports=root.Iskra;
})(globalThis);
