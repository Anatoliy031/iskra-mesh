/* Runs exclusively while no UI owns the links. Each step is synchronous.
   The host commits a changed checkpoint before delivering its frames. */
(function(g){
 'use strict';
 let chat,mesh,link,changed,frames;
 function emit(peer,data){frames.push([peer,data]);}
 function checkpoint(){return JSON.stringify({chat:chat.s,mesh:mesh.state});}
 function seed(hex){
  if(typeof hex!=='string'||!/^[a-fA-F0-9]{64}$/.test(hex))throw Error('Missing system entropy');
  const data=new Uint8Array(36);
  for(let i=0;i<32;i++)data[i]=parseInt(hex.slice(2*i,2*i+2),16);
  const view=new DataView(data.buffer);let counter=0;
  // A single radio event can release several pending acknowledgments.
  nacl.setPRNG((target,count)=>{
   for(let p=0;p<count;p+=64){
    view.setUint32(32,++counter);
    target.set(nacl.hash(data).subarray(0,Math.min(64,count-p)),p);
   }
  });
  return data;
 }
 function noEntropy(){throw Error('Randomness outside radio event');}
 g.iskraBoot=function(s){
  const init=JSON.parse(s);
  if(!init||!init.mesh||!Array.isArray(init.mesh.queue)||typeof init.mesh.relay!=='boolean'||
    !init.mesh.seen||typeof init.mesh.seen!=='object'||
    (init.chat!==null&&(!init.chat||![0,1].includes(init.chat.side)||!Array.isArray(init.chat.messages))))throw Error('Invalid checkpoint');
  const storage={
   getItem(k){return JSON.stringify(k==='iskra1'?init.chat:init.mesh);},
   setItem(){changed=true;}
  };
  frames=[];changed=false;nacl.setPRNG(noEntropy);
  chat=new Iskra.Chat(storage);
  mesh=new Mesh(storage,chat,emit);
  link=new Iskra.Link(chat,emit,()=>mesh.clean(),()=>{});
  return 'ready';
 };
 g.iskraStep=function(type,peer,data,randomHex){
  if(!mesh)throw Error('Missing checkpoint');
  const material=seed(randomHex);
  frames=[];
  try{
   switch(type){
    case 'up':
     if(chat.s)link.up(peer);
     mesh.up(peer);break;
    case 'down':link.down(peer);mesh.down(peer);break;
    case 'data':
     if(typeof data==='string'&&data.length<=4096){
      if(data[0]==='M')mesh.data(peer,data);
      else if(chat.s)link.data(peer,data);
     }break;
    case 'tick':mesh.tick();link.tick();break;
    default:throw Error('Unknown radio event');
   }
   if(changed||type==='up'||type==='tick')mesh.refill();
   const out={frames};
   if(changed){out.snapshot=checkpoint();changed=false;}
   return JSON.stringify(out);
  }finally{material.fill(0);nacl.setPRNG(noEntropy);}
 };
})(globalThis);
