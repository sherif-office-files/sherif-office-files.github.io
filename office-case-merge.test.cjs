const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
let db;
const plan=()=>({id:'keep',number:78,clientId:'client-a',coClientIds:['client-b'],ref:'2026/123',court:'اختبار',files:[{id:'f1',name:'same',size:42},{id:'f3',name:'extra',size:19}],history:[{date:'first'},{date:'second'}],caseAudit:[{id:'not-accepted',by:'not-the-actor'}]});
const archive={id:'a1',caseId:'drop',clientId:'client-b',name:'أرشيف'};
const sample=(id,number,ref,files,date)=>({id,number,ref,files,court:'اختبار',clientId:id==='keep'?'client-a':'client-b',stamp:date,history:[{date:id==='keep'?'first':'second'}],caseAudit:[{id:id+'-audit',by:'prior-'+id,at:date}]});
const oldA=sample('keep',78,'2026/123',[{id:'f1',name:'same',size:42}],'2026-12-21T07:34:00Z');
const oldB=sample('drop',79,'123/2026',[{id:'f2',name:'same',size:42},{id:'f3',name:'extra',size:19}],'2026-12-21T07:35:00Z');
const sql=fs.readFileSync(path.join(__dirname,'office-case-merge-v1.sql'),'utf8');
before(async()=>{
 db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create schema app; create schema extensions;
  create type app.accounts as (role text,username text);
  create table app.records(kind text,id text,data jsonb,deleted boolean default false,rev int default 1,updated_by text,primary key(kind,id));
  create table app.blobs(kind text,id text,complete boolean);create table app.chunks(kind text,id text);create sequence app.rev_seq;
  create function app.who(x text) returns app.accounts language sql as $$select (case x when 'member' then 'member' else 'main' end,'verified-'||x)::app.accounts$$;
  create function public.office_push(p_token text,p_items jsonb) returns jsonb language plpgsql as $$
  declare it jsonb; n int:=0;
  begin
   for it in select value from jsonb_array_elements(p_items) loop
    if p_token='reject-one' and it->>'id'='a1' then continue; end if;
    if it->>'del'='true' then
     update app.records set data=null,deleted=true where kind=it->>'kind' and id=it->>'id';
     delete from app.blobs where kind=it->>'kind' and id=it->>'id';
    else
     update app.records set data=case when kind='cases' then jsonb_set(it->'data','{caseAudit}',coalesce(data->'caseAudit','[]'::jsonb)||coalesce(it->'data'->'caseAudit','[]'::jsonb)) else it->'data' end
     where kind=it->>'kind' and id=it->>'id';
    end if;
    n:=n+1;
   end loop;
   return jsonb_build_object('accepted',n,'rejected','[]'::jsonb);
  end $$;`);
 if(process.env.OFFICE_PUSH_REFERENCE)await db.exec(fs.readFileSync(process.env.OFFICE_PUSH_REFERENCE,'utf8'));
 await db.exec(sql);
});
after(async()=>{await db?.close()});
async function fixture(){
 await db.exec('truncate app.records,app.blobs');
 for(const [kind,id,data] of [['cases','keep',oldA],['cases','drop',oldB],['archive','a1',archive],['files','f1',{id:'f1',caseId:'keep'}],['files','f2',{id:'f2',caseId:'drop'}],['files','f3',{id:'f3',caseId:'drop'}]]){
  await db.query('insert into app.records(kind,id,data) values ($1,$2,$3)',[kind,id,data]);
  if(kind==='files'||kind==='archive')await db.query('insert into app.blobs values ($1,$2,true)',[kind,id]);
 }
}
async function merge(token='owner',params={}){
 const result=await db.query('select public.office_merge_cases_v1($1,$2,$3,$4,$5,$6,$7) as outcome',[
  token,params.keep??'keep',params.drop??'drop',params.stamp??JSON.stringify(oldA.stamp),JSON.stringify(oldB.stamp),params.data??plan(),params.archive??JSON.stringify([archive])]);
 return result.rows[0].outcome;
}
const state=async()=>({rows:(await db.query('select * from app.records order by kind,id')).rows,blobs:(await db.query('select * from app.blobs order by kind,id')).rows});

test('server locks, keeps the lower case, moves private file IDs and archive, and attributes the merge to the authenticated owner',async()=>{
 await fixture();assert.deepEqual(await merge(),{kept:'keep'});
 const {rows,blobs}=await state(),record=(id)=>rows.find(r=>r.id===id),survivor=record('keep').data;
 assert.equal(survivor.number,78);assert.equal(survivor.ref,oldA.ref);assert.deepEqual(survivor.history,plan().history);
 assert.equal(record('drop').deleted,true);assert.equal(record('f2').deleted,true);
 assert.equal(record('f3').data.caseId,'keep');assert.equal(record('a1').data.caseId,'keep');assert.equal(record('a1').data.clientId,'client-b');
 assert.ok(blobs.some(b=>b.id==='f3'));assert.ok(!blobs.some(b=>b.id==='f2'));
 assert.deepEqual(survivor.caseAudit.filter(a=>a.by.startsWith('prior-')).map(a=>a.by).sort(),['prior-drop','prior-keep']);
 assert.ok(!survivor.caseAudit.some(a=>a.by==='not-the-actor'));
 const event=survivor.caseAudit.find(a=>a.changes?.some(c=>c.field==='caseMerge'));assert.equal(event.by,'verified-owner');assert.ok(event.id);assert.match(event.changes[0].to,/من مسلسل 79.*إلى مسلسل 78/);
});

test('member, stale case, reversed ordering, stale archive and incomplete files do not change any records',async()=>{
 await fixture();let before=await state();
 for(const [token,params,error] of [['member',{},'MERGE_OWNER'],['owner',{stamp:'"stale"'},'MERGE_STALE'],['owner',{keep:'drop',drop:'keep'},'MERGE_STALE'],['owner',{archive:'[]'},'MERGE_STALE'],['owner',{data:{...plan(),files:[...plan().files,{id:'foreign',name:'foreign',size:1}]}},'MERGE_INVALID']]){
  await assert.rejects(merge(token,params),new RegExp(error));assert.deepEqual(await state(),before);
 }
 await db.exec("update app.blobs set complete=false where id='f3'");before=await state();
 await assert.rejects(merge(),/MERGE_FILES/);assert.deepEqual(await state(),before);
});

test('all records and blob deletions roll back if a downstream office_push item fails',async()=>{
 await fixture();
 if(process.env.OFFICE_PUSH_REFERENCE)await db.exec("update app.blobs set complete=false where id='a1'");
 const before=await state();
 await assert.rejects(merge('reject-one'),/MERGE_REJECTED/);assert.deepEqual(await state(),before);
});
