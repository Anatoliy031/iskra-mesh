/* The native radio worker and the WebView never process a peer concurrently.
 * The app serializes handoffs. A pending native checkpoint is acknowledged
 * only after both parts are written to the WebView's persistent storage. */
(function(g){
 'use strict';
 class Handoff {
  constructor(storage,post){
   this.base=storage;
   this.post=post;
   this.ready=false;
   this.queued=false;
   this.pending=false;
   this.last='';
   this.epoch=0;
   this.store={
    getItem:k=>storage.getItem(k),
    setItem:(k,v)=>{storage.setItem(k,v);this.changed();},
    removeItem:k=>{storage.removeItem(k);this.changed();}
   };
  }
  changed(){
   if(!this.ready||this.queued)return;
   this.queued=true;
   const epoch=this.epoch;
   // Collapse chat write, receipt and several enqueue operations into one commit.
   Promise.resolve().then(()=>{if(epoch===this.epoch){this.queued=false;this.flush();}});
  }
  flush(){
   if(!this.ready||this.pending)return;
   const c=this.base.getItem('iskra1');
   const m=this.base.getItem('iskra.mesh1');
   if(!c&&!m)return;
   const data='{"chat":'+(c||'null')+',"mesh":'+(m||'{"relay":false,"queue":[],"seen":{}}')+'}';
   if(data!==this.last){this.post('bgSync',data);this.last=data;}
  }
  resume(){
   // An asynchronous post may have arrived after the native UI detached.
   // Offer the current storage again when this same page regains the links.
   this.last='';
   this.flush();
  }
  clear(){
   this.epoch++;this.queued=false;this.last='';this.pending=false;
   this.post('bgClear');
  }
  restore(data,chat,mesh){
   this.pending=true;
   const {chat:incoming,mesh:state}=JSON.parse(data);
   if(!state||!Array.isArray(state.queue)||typeof state.relay!=='boolean'||!state.seen||
      (incoming!==null&&(!incoming||!Array.isArray(incoming.messages)||![0,1].includes(incoming.side))))
     throw Error('Ошибка сохранённой очереди');
   if(incoming)g.Iskra.normalize(incoming.code);
   let current=incoming;
   if(chat.s){
    if(!incoming||chat.s.code!==incoming.code||chat.s.side!==incoming.side)
     throw Error('Найдены разные пары. Фоновая очередь не перезаписана.');
    // Preserve local edits at the visibility boundary and monotonically merge
    // delivery status. A packet ID is a random nonce, not a row number.
    const all=new Map(chat.s.messages.map(m=>[m.id,m]));
    for(const m of incoming.messages){
     const old=all.get(m.id);
     if(!old)all.set(m.id,m);
     else if(m.done&&!old.done)all.set(m.id,{...old,done:true});
     else if(!m.out&&old.wire!==m.wire)all.set(m.id,m);
    }
    current={...incoming,messages:[...all.values()]};
    const known=new Set(incoming.messages.map(m=>m.id));
    mesh.mergeReceipts(state,new Set(current.messages.filter(m=>!m.out&&!known.has(m.id)).map(m=>m.wire)));
   }
   const removed=new Set((current?.messages||[]).filter(m=>m.removed||m.done).map(m=>m.wire));
   // Consent belongs to the user. An older radio snapshot must never
   // turn forwarding back on after it was disabled in the foreground.
   const local=this.base.getItem('iskra.mesh1');
   if(local)state.relay=JSON.parse(local).relay===true;
   if(!state.relay)for(const p of state.queue)if(p.kind==='relay')delete state.seen[p.id];
   state.queue=state.queue.filter(m=>(state.relay||m.kind!=='relay')&&!removed.has(m.wire));
   // Interrupted writes are idempotent. On failure keep the native dirty flag
   // and do not send stale data. Reopening retries the protected checkpoint.
   if(current)this.base.setItem('iskra1',JSON.stringify(current));
   this.base.setItem('iskra.mesh1',JSON.stringify(state));
   chat.s=current;mesh.state=state;
   mesh.peers.clear();mesh.frames.length=0;
   this.pending=false;
   this.last=data;
   this.post('bgAck');
   this.flush();
  }
 }
 g.Handoff=Handoff;
 if(typeof module==='object')module.exports=Handoff;
})(globalThis);
