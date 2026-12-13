const {chromium}=require('playwright'),fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const out=process.env.SCREENSHOTS||'/tmp';
let url,errors=[];
const http=require('node:http').createServer((req,res)=>{
 let f=req.url==='/'?'index.html':req.url.slice(1);
 if(!/^[a-z0-9._/-]+$/i.test(f)||f.includes('..'))return res.writeHead(404).end();
 const file=f==='Iskra.html'?'dist/Iskra.html':path.join('web',f);
 const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.webmanifest':'application/manifest+json'};
 if(!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();
 res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(fs.readFileSync(file));
});
const click=(p,s)=>p.locator('[data-a="'+s+'"]').first().click();
const state=p=>p.evaluate(()=>JSON.parse(localStorage.iskra1||'null'));
const queue=p=>p.evaluate(()=>JSON.parse(localStorage['iskra.mesh1']||'{}').queue||[]);
async function device(b,type,width,label) {
 const p=await b.newPage({viewport:{width,height:844},deviceScaleFactor:1});
 p.setDefaultTimeout(5000);
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200));});
 p.on('pageerror',e=>errors.push(String(e)));
 await p.addInitScript(type=>{
  window.sent=[];
  const base={postMessage:s=>sent.push(JSON.parse(s)),hasNfc:()=>true};
  if(type==='ios')window.webkit={messageHandlers:{iskra:base}};
  else if(type==='android')window.Android=base;
 },type);
 await p.goto(url+(type==='android'||type==='bundle'?'Iskra.html':''));
 await p.waitForSelector('.logo');await p.evaluate(()=>document.fonts.ready);
 if(!type){
  await p.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await p.context().setOffline(true);await p.reload();await p.waitForSelector('.logo');
 }
 await p.screenshot({path:out+'/iskra-'+label+'.png',fullPage:true});
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 return p;
}
async function meet(a,b,peer){
 const event=(p,type,data)=>p.evaluate(e=>window.iskraEvent(e),{type,peer,data});
 const drain=p=>p.evaluate(()=>sent.splice(0).filter(c=>c.op==='send'&&c.peer));
 for(const p of [a,b]){await drain(p);await event(p,'up');}
 for(let i=0;i<120;i++){
  const [aa,bb]=await Promise.all([drain(a),drain(b)]);
  if(!aa.length&&!bb.length)break;
  for(const x of aa)await event(b,'data',x.data);
  for(const x of bb)await event(a,'data',x.data);
  assert(i<119);
 }
 await a.waitForTimeout(170);
 for(const p of [a,b])await event(p,'down');
}
async function test(){
 const b=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium'});
 try{
  const a=await device(b,'android',390,'android'),r=await device(b,'android',320,'small'),s=await device(b,'ios',375,'ios'),d=await device(b,'ios',430,'large'),w=await device(b,'',1200,'desktop');
  await click(w,'test');await w.getByText('Проверка пройдена').waitFor();
  await click(a,'create');
  const data=await a.locator('#qr').evaluate(c=>c.toDataURL());
  await click(d,'join');await d.locator('#image').setInputFiles({name:'code.png',mimeType:'image/png',buffer:Buffer.from(data.split(',')[1],'base64')});
  await d.waitForSelector('#draft');assert.equal((await state(a)).code,(await state(d)).code);
  await click(a,'close');
  for(const p of [r,s]){await click(p,'relay');await click(p,'toggle');await p.waitForSelector('[data-a="start"]');}
  const text='Встречаемся в шесть у озера.';
  await a.fill('#draft',text);await a.click('.composer button');
  await a.fill('#draft','АБВГ 🧭'.repeat(140));await a.click('.composer button');
  for(const p of [a,r,s,d])assert.ok(await p.evaluate(()=>sent.some(e=>e.op==='start')));
  await meet(a,r,'ble:1');
  assert.equal((await queue(r)).length,5);
  assert.equal(await state(r),null);
  await r.reload();await r.waitForSelector('.logo');assert.ok(await r.evaluate(()=>sent.some(e=>e.op==='start')));
  await meet(r,s,'lan:2');
  await meet(s,d,'ble:3');
  assert.equal((await state(d)).messages[0].text,text);
  await d.locator('.bubble').first().waitFor();
  await d.screenshot({path:out+'/iskra-received.png'});
  assert.equal((await state(a)).messages.some(m=>m.done),false);
  await meet(s,r,'lan:4');await meet(r,a,'ble:5');
  assert.ok((await state(a)).messages.every(m=>m.done));
  assert.equal((await queue(a)).length,0);
  await a.getByText(/Доставлено/).first().waitFor();
  await a.screenshot({path:out+'/iskra-chat.png'});
  await click(r,'net');await r.screenshot({path:out+'/iskra-net.png'});
  console.log('PASS four simulated devices, Android + iOS bridges, pair QR image, automatic retransmission over BLE→LAN→BLE and ACK return, courier restart, offline PWA, browser self test');
  await a.fill('#draft','Проверка WAV');await a.click('.composer button');
  await click(a,'details:2');await click(a,'save');
  const wav=await a.evaluate(()=>sent.find(e=>e.op==='save').data);
  await click(d,'receive');await d.locator('#wave').setInputFiles({name:'test.wav',mimeType:'audio/wav',buffer:Buffer.from(wav,'base64')});
  await d.getByText('Проверка WAV').waitFor();
  assert.equal((await state(d)).messages.at(-1).text,'Проверка WAV');
  console.log('PASS WAV generated by Android web layer -> iOS-style UI reads authenticated packet.');
  assert.deepEqual(errors,[]);
 }finally{await b.close();}
}
http.listen(0,'127.0.0.1',()=>{url='http://127.0.0.1:'+http.address().port+'/';test().catch(e=>{console.error(e,errors);process.exitCode=1;}).finally(()=>http.close());});
