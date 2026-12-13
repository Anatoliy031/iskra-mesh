// Exercises the real browser DSP and scheduling, with virtual cables replacing air and phone hardware.
const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
const server=require('node:http').createServer((req,res)=>{
 res.writeHead(200,{'Content-Type':'text/html'});res.end(fs.readFileSync('dist/Iskra.html'));
});
async function test(){
 const b=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium'});
 try{
  const errors=[];
  async function create(){
   const p=await b.newPage({viewport:{width:400,height:820}});
   p.on('pageerror',e=>errors.push(String(e)));
   await p.addInitScript(()=>{
    window.outputs=[];
    const create=AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource=function(){
     const src=create.call(this),start=src.start.bind(src);
     src.start=(...args)=>{
      const x=src.buffer.getChannelData(0),a=new Int16Array(x.length);
      for(let i=0;i<x.length;i++)a[i]=x[i]*32767;
      let text='';const raw=new Uint8Array(a.buffer);
      for(let i=0;i<raw.length;i+=16000)text+=String.fromCharCode(...raw.subarray(i,i+16000));
      outputs.push(btoa(text));start(...args);
     };
     return src;
    };
    navigator.mediaDevices.getUserMedia=async()=>{
      const ctx=new AudioContext(),d=ctx.createMediaStreamDestination();
      await ctx.resume();
      window.inject=data=>{
        const src=create.call(ctx),raw=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
        const values=new Int16Array(raw.buffer);
        const buf=ctx.createBuffer(1,values.length,12000),x=buf.getChannelData(0);
        for(let i=0;i<values.length;i++)x[i]=values[i]/32767;
        src.buffer=buf;src.connect(d);src.start();
      };
      return d.stream;
    };
   });
   await p.goto('http://127.0.0.1:'+server.address().port);
   return p;
  }
  const a=await create(),d=await create();
  const tap=(p,a)=>p.locator('[data-a="'+a+'"]').first().click();
  await tap(a,'create');const code=await a.locator('code').textContent();await tap(a,'close');
  await tap(d,'join');await d.fill('#code',code);await d.click('#codeform button');
  for(const p of [d,a]){
   await tap(p,'receive');await tap(p,'audio');await tap(p,'listen');await tap(p,'chat');
  }
  await a.fill('#draft','Привет!');await a.click('.composer button');
  for(const [x,y] of [[a,d],[d,a]]){
    await x.waitForFunction(()=>outputs.length>0,null,{timeout:21000});
    const bytes=await x.evaluate(()=>outputs.shift());
    console.log('Auto sound captured, base64 chars:',bytes.length);
    await y.evaluate(bytes=>inject(bytes),bytes);
  }
  await a.waitForFunction(()=>JSON.parse(localStorage.iskra1).messages[0].done,null,{timeout:18000});
  assert.equal(await d.evaluate(()=>JSON.parse(localStorage.iskra1).messages[0].text),'Привет!');
  assert.deepEqual(errors,[]);
  console.log('PASS automatic browser audio dispatch, capture via virtual media streams and automatic receipt.');
 }finally{await b.close();}
}
server.listen(0,'127.0.0.1',()=>test().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close()));
