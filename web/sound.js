(function(root){
'use strict';
const node=typeof module==='object';
const M=node?require('./modem.js'):root.Modem;
const I=node?require('./protocol.js'):root.Iskra;
function samples(wire){
 const frames=I.frames(wire), blocks=frames.map(M.encode), size=blocks[0].length;
 const pcm=new Float32Array(size*blocks.length);
 blocks.forEach((b,i)=>pcm.set(b,i*size));
 return pcm;
}
function wav(pcm){
 const bytes=new Uint8Array(44+pcm.length*2), dv=new DataView(bytes.buffer);
 const ascii=(p,s)=>bytes.set(I.enc(s),p),u16=(p,x)=>dv.setUint16(p,x,true),u32=(p,x)=>dv.setUint32(p,x,true);
 ascii(0,'RIFF');u32(4,bytes.length-8);ascii(8,'WAVEfmt ');u32(16,16);u16(20,1);u16(22,1);u32(24,M.rate);
 u32(28,M.rate*2);u16(32,2);u16(34,16);ascii(36,'data');u32(40,bytes.length-44);
 for(let i=0;i<pcm.length;i++)dv.setInt16(44+2*i,Math.round(Math.max(-1,Math.min(1,pcm[i]))*32767),true);
 return bytes;
}
function readWav(bytes){
 const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const str=i=>String.fromCharCode(...bytes.slice(i,i+4));
 const bad=()=>{throw Error('Нужен файл WAV, PCM 16 бит, моно или стерео.')};
 if(str(0)!=='RIFF'||str(8)!=='WAVE')bad();
 let rate,ch;
 for(let p=12;p+8<=bytes.length;){
  const n=dv.getUint32(p+4,true);if(p+8+n>bytes.length)bad();
  if(str(p)==='fmt '){
   if(n<16||dv.getUint16(p+8,true)!==1||dv.getUint16(p+22,true)!==16)bad();
   rate=dv.getUint32(p+12,true);ch=dv.getUint16(p+10,true);
  }
  if(str(p)==='data'){
   if(!rate||rate<8000||rate>192000||![1,2].includes(ch)||n%(ch*2))bad();
   const pcm=new Float32Array(n/(2*ch));
   for(let i=0;i<pcm.length;i++)pcm[i]=dv.getInt16(p+8+i*2*ch,true)/32768;
   return {pcm,rate};
  }
  p+=8+n+(n%2);
 }
 bad();
}
// Stateful fractional sample clock. A short moving average before decimation suppresses out-of-band noise.
class Input{
 constructor(onFrame){
  this.decoder=new M.Decoder(onFrame);this.rate=0;
 }
 push(x,rate){
  if(rate===M.rate){this.decoder.push(x);return;}
  if(!Number.isFinite(rate)||rate<8000||rate>192000||!x.length)return;
  if(this.rate!==rate){this.rate=rate;this.t=0;this.last=0;this.ring=new Float32Array(Math.max(1,Math.floor(rate/M.rate)));this.acc=0;this.pos=0;}
  const step=rate/M.rate,y=new Float32Array(Math.ceil(x.length/step)+3);
  let count=0;
  for(let i=0;i<x.length;i++){
   this.acc+=x[i]-this.ring[this.pos];this.ring[this.pos]=x[i];this.pos=(this.pos+1)%this.ring.length;
   const val=this.acc/this.ring.length;
   while(this.t<=i){y[count++]=val+(this.last-val)*(i-this.t);this.t+=step;}
   this.last=val;
  }
  this.t-=x.length;
  this.decoder.push(y.subarray(0,count));
 }
}
function selfTest(){
 const dummy={getItem:()=>null,setItem:()=>{}};
 const a=new I.Chat(dummy),b=new I.Chat(dummy),code=I.invite();
 a.pair(code,0);b.pair(code,1);
 const sent=a.send('Сигнал дошёл. Проверка связи!'),parts=I.frames(sent.wire);
 let result,received=0;
 const col=new I.Collector(),input=new Input(frame=>{
  received++;const packet=col.push(frame);if(packet?.wire)result=b.receive(packet.wire);
 });
 // Drop the first frame and run remaining PCM through a WAV round trip.
 for(const frame of parts.slice(1)){
  const {pcm,rate}=readWav(wav(M.encode(frame)));input.push(pcm,rate);
 }
 if(result?.text!==sent.text||!a.receive(result.wire).ack)throw Error('Не удалось восстановить контрольное сообщение.');
 return {received,total:parts.length};
}
root.Sound={Input,wav,readWav,samples,selfTest};
if(node)module.exports=root.Sound;
})(globalThis);
