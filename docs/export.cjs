const {chromium}=require('playwright'),fs=require('fs'),path=require('path');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium'});
 try{
  const p=await b.newPage();
  const data=fs.readFileSync(path.join(__dirname,'guide.html'),'utf8').replace(/\.\.\/web\/(?:vendor\/\w+.woff2|logo.svg)|home\.png/g,s=>{
   const mime=s.endsWith('woff2')?'font/woff2':s.endsWith('svg')?'image/svg+xml':'image/png';
   return 'data:'+mime+';base64,'+fs.readFileSync(path.resolve(__dirname,s)).toString('base64');
  });
  await p.setContent(data);await p.evaluate(()=>document.fonts.ready);
  await p.pdf({path:'dist/Iskra-guide.pdf',preferCSSPageSize:true,printBackground:true});
 }finally{await b.close();}
})();
