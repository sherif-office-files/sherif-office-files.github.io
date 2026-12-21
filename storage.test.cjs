const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8');
const code=html.slice(html.indexOf('const OFFICE_STORAGE'),html.indexOf('function strip('));
const path='attachments/00000000-1111-2222-3333-444444444444';
const body=Uint8Array.from([0,50,128,255]);
const tok='test-session';
function setup(rpc,fetch){return vm.runInNewContext(code+';({uploadBlob,downloadBlob})',{fetch,rpc,Blob,atob,btoa,CLOUD:{url:'https://storage.example.test',key:'anon-demo'}})}
test('new upload sends private raw bytes and awaits confirmed app metadata',async()=>{
 const order=[];
 const {uploadBlob}=setup(async(n,a)=>{order.push(n);assert.equal(a.p_token,tok);if(n==='office_storage_start'){assert.equal(a.p_size,4);return{path}}if(n==='office_storage_finish')return{complete:true};throw Error(n)},async(u,o)=>{
  order.push('storage transfer'); assert.match(u,/\/storage\/v1\/object\/office-attachments-v1\/attachments\//);assert.equal(o.method,'POST');assert.equal(o.headers['x-office-session'],tok);assert.equal(o.headers['x-office-object'],path);assert.equal(o.headers['x-upsert'],'false');assert.deepEqual(new Uint8Array(await o.body.arrayBuffer()),body);return new Response('{}',{status:200})});
 await uploadBlob(tok,'archive','id',new Blob([body],{type:'application/pdf'}));assert.deepEqual(order,['office_storage_start','storage transfer','office_storage_finish']);
});
test('an unconfirmed HTTP success does not count as an upload, and retries may finalize a duplicate', async()=>{
 const {uploadBlob}=setup(async(n)=>n==='office_storage_start'?{path}:{complete:false},async()=>new Response('{}',{status:200}));
 await assert.rejects(uploadBlob(tok,'files','id',new Blob([body])),/STORAGE_UNCONFIRMED/);
 const retry=setup(async(n)=>n==='office_storage_start'?{path}:{complete:true},async()=>new Response('{"statusCode":"409"}',{status:400}));await retry.uploadBlob(tok,'files','id',new Blob([body]));
});
test('private authenticated read preserves binary bytes and PDF type',async()=>{
 const {downloadBlob}=setup(async(n)=>{assert.equal(n,'office_storage_find');return{path,size:4,mime:'application/pdf',legacy:true}},async(u,o)=>{assert.match(u,/\/functions\/v1\/office-attachment-read$/);assert.equal(o.method,'POST');assert.equal(o.cache,'no-store');assert.equal(JSON.parse(o.body).p_token,tok);return new Response(body)});
 const result=await downloadBlob(tok,'files','id');assert.deepEqual(new Uint8Array(await result.arrayBuffer()),body);assert.equal(result.type,'application/pdf');
});
test('verified originals stay readable without the new object; bad or truncated reads fail closed',async()=>{
 const rpc=async(n)=>n==='office_storage_find'?{legacy:true,path,size:4,mime:'application/pdf'}:{n:1,mime:'application/pdf',data:'ADKA/w=='};
 const {downloadBlob}=setup(rpc,async()=>new Response('{}',{status:404}));assert.deepEqual(new Uint8Array(await (await downloadBlob(tok,'files','id')).arrayBuffer()),body);
 const wrong=setup(async()=>({legacy:false,path,size:4}),async()=>new Response(Uint8Array.from([0])));await assert.rejects(wrong.downloadBlob(tok,'files','id'),/STORAGE_SIZE/);
 const denied=setup(rpc,async()=>new Response('{}',{status:403}));await assert.rejects(denied.downloadBlob(tok,'files','id'),/STORAGE_DOWNLOAD/);
});
test('service worker never intercepts or caches cross-origin attachment reads',()=>{
 let fetchHandler;vm.runInNewContext(fs.readFileSync('sw.js','utf8'),{self:{location:{origin:'https://app.example.test'},addEventListener:(event,fn)=>{if(event==='fetch')fetchHandler=fn}},URL});
 fetchHandler({request:{method:'GET',url:'https://storage.example.test/storage/v1/object/authenticated/office-attachments-v1/example'},respondWith:()=>assert.fail('private object was intercepted')});
});
test('download proxy authorizes each POST before fetching privately with server credentials',async()=>{
 let proxy, allow=false; const calls=[];
 const fakeEnv={SUPABASE_URL:'https://backend.example.test',SUPABASE_ANON_KEY:'public-test',SUPABASE_SERVICE_ROLE_KEY:'private-server-test'};
 vm.runInNewContext(fs.readFileSync('office-attachment-edge.js','utf8'),{Deno:{env:{get:k=>fakeEnv[k]},serve:f=>proxy=f},Response,fetch:async(u,o)=>{calls.push([u,o]);return u.includes('/rest/')?new Response(JSON.stringify(allow?{path}:{message:'AUTH'}),{status:allow?200:400}):new Response(body)}});
 const origin='https://sherif-office-files.github.io';
 const call=()=>proxy(new Request('https://proxy.example.test',{method:'POST',headers:{origin},body:JSON.stringify({p_token:'a'.repeat(48),p_kind:'files',p_id:'sample'})}));
 assert.equal((await proxy(new Request('https://proxy.example.test',{headers:{origin}}))).status,405);
 assert.equal((await call()).status,401);assert.equal(calls.length,1);
 allow=true;const r=await call();assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store, max-age=0');assert.equal(calls[2][1].headers.Authorization,'Bearer private-server-test');assert.deepEqual(new Uint8Array(await r.arrayBuffer()),body);
 allow=false;assert.equal((await call()).status,401);assert.equal(calls.length,4);
});
