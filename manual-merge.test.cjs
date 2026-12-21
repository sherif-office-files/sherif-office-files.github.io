const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
let origin,server,browser;
before(async()=>{
 server=http.createServer((req,res)=>{
  if(req.url!=='/')return res.writeHead(404).end();
  res.setHeader('Content-Type','text/html; charset=utf-8');fs.createReadStream(path.join(__dirname,'index.html')).pipe(res);
 });
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 origin='http://127.0.0.1:'+server.address().port;browser=await chromium.launch();
});
after(async()=>{await browser?.close();if(server)await new Promise(ok=>server.close(ok))});
const click=(p,action,scope='#app')=>p.locator(`${scope} button[data-act="${action}"]`).first().click();
async function setup(t){
 const context=await browser.newContext({viewport:{width:412,height:915},serviceWorkers:'block'});t.after(()=>context.close());
 await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 await context.addInitScript(()=>{sessionStorage.setItem('jalsa-ok','1');sessionStorage.setItem('jalsa-user','demo-owner')});
 const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));t.after(()=>assert.deepEqual(errors,[]));
 await p.goto(origin);await p.locator('#app h1').first().waitFor();
 await p.evaluate(async()=>{
  const file=(id,name)=>({id,name,size:4,kind:'مذكرة'});
  await runTx(['cases','clients','files','archive'],'readwrite',t=>{
   const put=(kind,entry)=>t.objectStore(kind).put(entry);
   for(const id of ['ألف','باء','جيم'])put('clients',{id,name:'موكّل تجريبي '+id});
   const shared={status:'في انتظار القرار',stamp:'2026-12-20T00:00:00.000Z',emirate:'عجمان',stage:'ابتدائي',type:'جنائي'};
   put('cases',{...shared,id:'keep',ref:'2026/123',number:78,clientId:'ألف',opponents:['خصم أول'],history:[{date:'2026-12-19',action:'السجل الأول'}],files:[file('a','مشترك.txt')],day:'2026-12-28',court:'محكمة تجريبية'});
   put('cases',{...shared,id:'drop',ref:'123/2026',number:79,clientId:'باء',coClientIds:['جيم','ألف'],opponents:['خصم أول','خصم ثان'],history:[{date:'2026-12-18',action:'السجل الثاني'}],caseAudit:[{at:'2026-12-19',by:'demo-member',changes:[{field:'day',to:'2026-12-29'}]}],files:[file('b','مشترك.txt'),file('c','مرفق ثان.txt')],day:'2026-12-29',claim:'بلاغ تجريبي'});
   put('cases',{...shared,id:'unrelated',ref:'456/2026',number:80,clientId:'ألف',history:[],files:[]});
   for(const [id,caseId] of [['a','keep'],['b','drop'],['c','drop']])put('files',{id,caseId,blob:new Blob(['demo'])});
   put('archive',{id:'arch',caseId:'drop',clientId:'باء',name:'أرشيف تجريبي',origName:'record.txt',size:4,blob:new Blob(['arch'])});
  });await reload();
 });
 await click(p,'settings','#nav');return p;
}
async function pick(p,x='٧٩',y='۷۸'){
 await click(p,'manualMerge');await p.locator('#mergeSerial1').fill(x);await p.locator('#mergeSerial2').fill(y);
 await click(p,'manualMergeReview');
 if (x==='٧٩'&&y==='۷۸') await p.locator('#mergeAgree').waitFor();
}
async function waitText(el,text){await el.filter({hasText:text}).waitFor()}
const checkCounts=async (p,expected)=>assert.equal(await p.evaluate(async()=>(await readAll('cases')).length),expected);
async function confirmMerge(p){await p.locator('#mergeAgree').check();await click(p,'manualMergeApply')}
async function screenshot(p,file){if(process.env.DEMO_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DEMO_SCREENSHOTS,file+'.png'),fullPage:true})}

test('owner reviews two distinct serials, can cancel, then merges with preserved data and audit',async t=>{
 const p=await setup(t);
 await pick(p,'79','٧٩');await waitText(p.locator('#msg'),'أدخل رقمين مسلسلين مختلفين');await checkCounts(p,3);
 await p.locator('#mergeSerial2').fill('999');await click(p,'manualMergeReview');await waitText(p.locator('#msg'),'تعذّر تحديد ملف واحد');
 await click(p,'settings','#nav');await click(p,'manualMerge');await p.locator('#mergeSerial1').fill('٧٩');await p.locator('#mergeSerial2').fill('۷۸');await p.locator('#mergeSerial2').blur();await screenshot(p,'manual-merge-picker');await click(p,'manualMergeReview');await p.locator('#mergeAgree').waitFor();
 const preview=await p.locator('#app').innerText();
 assert.match(preview,/هذا الملف سيبقى · مسلسل 78/);assert.match(preview,/هذا الملف سيُحذف بعد الدمج · مسلسل 79/);
 assert.match(preview,/1 مستند يُنقل و1 ملف أرشيف يُعاد ربطه/);assert.match(preview,/1 مكرر/);
 await p.locator('summary').filter({hasText:'عرض البيانات المختلفة'}).click();
 const diff=await p.locator('#app table').innerText();assert.match(diff,/2026-12-28/);assert.match(diff,/2026-12-29/);
 await screenshot(p,'manual-merge-review');
 await click(p,'manualMergeApply');await waitText(p.locator('#msg'),'أكّد أولًا');await checkCounts(p,3);
 await click(p,'settings');await checkCounts(p,3);await pick(p);await confirmMerge(p);
 await waitText(p.locator('#msg'),'تم دمج القضيتين');
 const result=await p.evaluate(async()=>({cases:await readAll('cases'),files:(await readAll('files')).map(({id,caseId,blob})=>({id,caseId,size:blob.size})),archive:(await readAll('archive')).map(({id,caseId,clientId,blob})=>({id,caseId,clientId,size:blob.size})),dirty:syncState().dirty}));
 assert.deepEqual(result.cases.map(c=>c.id),['keep','unrelated']);const c=result.cases[0];
 assert.equal(c.number,78);assert.equal(c.ref,'2026/123');assert.equal(c.day,'2026-12-28');assert.equal(c.claim,'بلاغ تجريبي');
 assert.deepEqual(c.coClientIds,['باء','جيم']);assert.deepEqual(c.opponents,['خصم أول','خصم ثان']);
 assert.deepEqual(c.history.map(h=>h.action),['السجل الثاني','السجل الأول']);
 assert.deepEqual(c.caseAudit.map(a=>a.by),['demo-member','demo-owner']);assert.match(c.caseAudit.at(-1).changes[0].to,/من مسلسل 79.*إلى مسلسل 78/);
 assert.deepEqual(result.files,[{id:'a',caseId:'keep',size:4},{id:'c',caseId:'keep',size:4}]);
 assert.deepEqual(result.archive,[{id:'arch',caseId:'keep',clientId:'باء',size:4}]);
 for(const [key,op] of [['cases|keep','put'],['cases|drop','del'],['files|b','del'],['files|c','put'],['archive|arch','put']])assert.ok(result.dirty[key].startsWith(op+'@'));
 await waitText(p.locator('#app'), 'دمج يدوي للقضايا');
});

test('manual merge is hidden and denied to a member',async t=>{
 const p=await setup(t);
 await p.evaluate(()=>{cloudMode=true;sessionStorage.setItem('jalsa-role','member');settingsView0()});
 assert.equal(await p.locator('[data-act=manualMerge]').count(),0);
 await p.evaluate(()=>act('manualMerge',''));await waitText(p.locator('#msg'),'للحساب الرئيسي فقط');await checkCounts(p,3);
});

test('a record change or missing retained attachment blocks confirmation without writes',async t=>{
 const p=await setup(t);await pick(p);
 await p.evaluate(async()=>{const c=(await readAll('cases')).find(c=>c.id==='drop');await runTx(['cases'],'readwrite',t=>t.objectStore('cases').put({...c,decision:'تعديل من نافذة أخرى'}))});
 await confirmMerge(p);await waitText(p.locator('#msg'),'تغيّرت بيانات إحدى القضيتين');await checkCounts(p,3);
 await click(p,'manualMerge');await p.locator('#mergeSerial1').fill('78');await p.locator('#mergeSerial2').fill('79');await click(p,'manualMergeReview');await p.locator('#mergeAgree').waitFor();
 await p.evaluate(()=>runTx(['files'],'readwrite',t=>t.objectStore('files').delete('c')));
 await confirmMerge(p);await waitText(p.locator('#msg'),'بعض المستندات غير محفوظة');await checkCounts(p,3);
 assert.equal(await p.evaluate(async()=>(await readAll('archive'))[0].caseId),'drop');
});

test('cloud confirmation sends one authenticated atomic request and does not delete locally on refusal',async t=>{
 const p=await setup(t);
 await p.evaluate(()=>{
  window.mergeCalls=[];cloudMode=true;
  sessionStorage.setItem('jalsa-role','main');sessionStorage.setItem('jalsa-tok','synthetic-test');
  SYNC_META={role:'main',email:'',pending:0};syncCycle=async()=>({changed:false});
  rpc=async(name,payload)=>{
   if(name!=='office_merge_cases_v1')throw Error('unexpected RPC: '+name);
   mergeCalls.push(payload);const error=Error('MERGE_REJECTED');error.code='MERGE_REJECTED';throw error;
  };
  settingsView0();
 });
 await pick(p);assert.equal(await p.evaluate(()=>mergeCalls.length),0);await checkCounts(p,3);
 await confirmMerge(p);await waitText(p.locator('#msg'),'رفض الخادم الدمج');await checkCounts(p,3);
 const calls=await p.evaluate(()=>mergeCalls);assert.equal(calls.length,1);
 assert.equal(calls[0].p_keep,'keep');assert.equal(calls[0].p_drop,'drop');assert.equal(calls[0].p_token,'synthetic-test');
 assert.ok(calls[0].p_keep_stamp);assert.ok(calls[0].p_drop_stamp);assert.equal(calls[0].p_archive_before[0].caseId,'drop');
 assert.deepEqual(calls[0].p_keep_data.files.map(f=>f.id),['a','c']);
});
