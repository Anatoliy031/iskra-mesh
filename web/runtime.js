/* Host primitives for the network-only JS runtimes. No DOM, networking,
   dynamic code loading, clock timers or filesystem access is exposed. */
(function(g){
 'use strict';
 g.self=g;
 const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
 if(!g.btoa)g.btoa=function(s){
  let out='',bits=0,v=0;
  for(let i=0;i<s.length;i++){
   const x=s.charCodeAt(i);
   if(x>255)throw Error('Non-byte');
   v=(v<<8)|x;bits+=8;
   while(bits>=6){bits-=6;out+=chars[(v>>>bits)&63];}
  }
  if(bits)out+=chars[(v<<(6-bits))&63];
  return out+'='.repeat((4-out.length%4)%4);
 };
 if(!g.atob)g.atob=function(s){
  if(typeof s!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(s)||s.length%4===1)throw Error('Invalid base64');
  let out='',bits=0,v=0;
  for(let i=0;i<s.length&&s[i]!=='=';i++){
   v=(v<<6)|chars.indexOf(s[i]);bits+=6;
   if(bits>=8){bits-=8;out+=String.fromCharCode((v>>>bits)&255);}
  }
  return out;
 };
 if(!g.TextEncoder)g.TextEncoder=class{
  encode(s){
   const b=[];
   for(const c of String(s)){
    let x=c.codePointAt(0);
    if(x>=0xd800&&x<0xe000)x=0xfffd;
    if(x<128)b.push(x);
    else if(x<2048)b.push(192|(x>>6),128|(x&63));
    else if(x<65536)b.push(224|(x>>12),128|((x>>6)&63),128|(x&63));
    else b.push(240|(x>>18),128|((x>>12)&63),128|((x>>6)&63),128|(x&63));
   }
   return new Uint8Array(b);
  }
 };
 if(!g.TextDecoder)g.TextDecoder=class{
  // protocol.js uses strict UTF-8 preserving leading BOM within a fragment.
  decode(bytes){
   let escaped='';
   for(const b of bytes)escaped+='%'+b.toString(16).padStart(2,'0');
   return decodeURIComponent(escaped);
  }
 };
})(globalThis);
