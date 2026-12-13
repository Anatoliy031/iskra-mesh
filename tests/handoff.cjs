/*
 * Lifecycle integration: Android WebView layer (Chromium) -> teardown ->
 * QuickJS/JNI VM with scripts extracted from the signed APK -> page recreation.
 * Simulate the radio and the Android OS, not the user protocol.
 */
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process'),readline=require('node:readline');
const dir=process.env.ISKRA_HOST||'/tmp/iskra-jvm',out=process.env.SCREENSHOTS||'/tmp';
execFileSync('java',['-m','jdk.compiler/com.sun.tools.javac.Main','-d',dir,'android/engine/IskraJs.java','android/engine/HostWorker.java']);
const avd=process.env.ISKRA_TEST_AVD;
if(avd&&!/^emulator-\d+$/.test(avd))throw Error('Use only a test emulator');
const remote=process.env.ISKRA_REMOTE||'/data/local/tmp/iskra-dex';
if(avd&&!/^\/data\/local\/tmp\/iskra-[a-zA-Z0-9]+$/.test(remote))throw Error('Use an isolated test directory');
const html=execFileSync('unzip',['-p','dist/Iskra.apk','assets/index.html'],{maxBuffer:2097152});
const server=require('node:http').createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end(html);});
const click=(p,s)=>p.locator('[data-a="'+s+'"]').first().click();
const errors=[],workers=new Set();
function endpoint(b){
 const dev={allow:true,stop:false,dirty:false,state:null,running:false};
 dev.open=async()=>{
  dev.context??=await b.newContext({viewport:{width:392,height:860}});
  const p=dev.page=await dev.context.newPage();
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(String(e)));
  await p.addInitScript(()=>{
   window.calls=[];
   window.Android={supportsBackground:()=>true,hasNfc:()=>false,postMessage:s=>calls.push(JSON.parse(s))};
  });
  await p.goto('http://127.0.0.1:'+server.address().port+'/');
  await p.waitForFunction(()=>calls.some(c=>c.op==='bgHello'));
  if(dev.dirty)await dev.event('bgState',dev.state);
  await dev.report();await dev.drain();
  return p;
 };
 dev.event=(type,data)=>dev.page.evaluate(e=>window.iskraEvent(e),{type,data});
 dev.report=()=>dev.event('bgStatus',JSON.stringify({allowed:dev.allow,stopped:dev.stop,running:dev.running,detail:''}));
 dev.drain=async()=>{
  const calls=await dev.page.evaluate(()=>window.calls.splice(0));
  for(const c of calls)switch(c.op){
   case 'bgSync':assert(!dev.dirty,'stale checkpoint write');dev.state=c.data;break;
   case 'bgAck':assert(dev.dirty);dev.dirty=false;break;
   case 'bgClear':dev.state=null;break;
   case 'start':dev.stop=false;dev.running=dev.allow;await dev.report();break;
   case 'stopBLE':dev.stop=true;dev.running=false;await dev.report();break;
   case 'background':dev.allow=c.data==='on';dev.running=dev.allow&&!dev.stop;await dev.report();break;
  }
  return calls;
 };
 dev.lock=async()=>{
  if(dev.page){await dev.drain();await dev.page.close();dev.page=null;}
  assert(dev.state);assert(dev.running);
  const opt={stdio:['pipe','pipe','inherit']};
  const proc=avd?
    spawn('adb',['-s',avd,'shell','-T','CLASSPATH='+remote+'/engine.jar:'+remote+'/Iskra.apk app_process -Djava.library.path='+remote+' /system/bin org.iskra.direct.HostWorker '+remote+'/Iskra.apk'],opt):
    spawn('java',['-Djava.library.path='+dir,'-cp',dir,'org.iskra.direct.HostWorker','dist/Iskra.apk'],opt);
  workers.add(proc);
  const iter=readline.createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  const request=async(type,data='')=>{
   proc.stdin.write(type+' ble:test '+Buffer.from(data).toString('base64')+'\n');
   const {value}=await iter.next();assert(value,'Worker closed');return value;
  };
  assert.equal(await request('boot',dev.state),'ready');
  dev.step=async(type,data)=>{
   const reply=JSON.parse(await request(type,data));
   if(reply.snapshot){dev.state=reply.snapshot;dev.dirty=true;}
   return reply.frames.map(([peer,wire])=>{assert.equal(peer,'ble:test');return wire;});
  };
  dev.kill=()=>{proc.stdin.end();workers.delete(proc);};
 };
 return dev;
}
async function meet(a,b){
 let x=await a.step('up'),y=await b.step('up');
 for(let i=0;x.length||y.length;i++){
  assert(i<200,'Unexpected exchange loop');
  const nextA=[],nextB=[];
  for(const s of x)nextB.push(...await b.step('data',s));
  for(const s of y)nextA.push(...await a.step('data',s));
  x=nextA;y=nextB;
 }
 await a.step('down');await b.step('down');
}
async function test(){
 const b=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium'});
 try{
  const a=endpoint(b),r=endpoint(b),d=endpoint(b);
  await a.open();await d.open();await r.open();
  await click(a.page,'create');const code=await a.page.locator('code').textContent();await click(a.page,'close');
  await click(d.page,'join');await d.page.fill('#code',code);await d.page.click('#codeform button');await d.drain();
  await click(r.page,'relay');await click(r.page,'toggle');await r.drain();
  const phrase='Уже на месте 🌍';
  await a.page.fill('#draft',phrase);await a.page.click('.composer button');await a.drain();
  // A late post can be ignored by the native view after detach. Re-attaching
  // the existing page must force a resend even with a clean native snapshot.
  const posted=a.state;a.state=null;
  await a.event('bgResume');await a.drain();assert.equal(a.state,posted);
  await click(a.page,'net');await a.page.waitForTimeout(300);
  await a.page.screenshot({path:out+'/iskra-background.png',fullPage:false});
  await click(a.page,'background');await a.drain();assert(!a.running);
  await a.page.waitForTimeout(200);await click(a.page,'background');await a.drain();assert(a.running);
  for(const x of [a,r,d])await x.lock();
  await meet(a,r);assert(!r.state.includes(phrase));assert.equal(JSON.parse(r.state).mesh.queue.length,1);
  r.kill();await r.lock();
  await meet(r,d);assert.equal(JSON.parse(d.state).chat.messages[0].text,phrase);
  assert(!JSON.parse(a.state).chat.messages[0].done);
  await meet(r,a);assert(JSON.parse(a.state).chat.messages[0].done);
  for(const x of [a,r,d])x.kill();
  await d.open();await d.page.getByText(phrase).waitFor();assert(!d.dirty);
  await a.open();await a.page.getByText(/Доставлено/).waitFor();assert(!a.dirty);
  await a.page.close();a.stop=true;a.running=false;
  await a.open();const starts=await a.drain();assert(!a.running&&!starts.some(c=>c.op==='start'));
  await click(a.page,'net');await a.page.getByText('Включить поиск').waitFor();
  await click(a.page,'start');await a.drain();assert(a.running);
  await click(a.page,'chat');await click(a.page,'pair');await click(a.page,'reset');await click(a.page,'forget');await a.drain();
  assert.equal(a.state,null);assert(!a.running);assert.deepEqual(errors,[]);
  console.log('PASS APK, locked UI teardown, QuickJS/JNI ('+(avd?'Android emulator':'Linux')+'), relay restart, restored recipient, sender ACK, toggle and persistent notification stop simulation');
 }finally{for(const proc of workers)proc.kill();await b.close();}
}
server.listen(0,'127.0.0.1',()=>test().catch(e=>{console.error(e,errors);process.exitCode=1;}).finally(()=>server.close()));
