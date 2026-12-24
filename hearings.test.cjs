// Synthetic schedule regressions. Run: node --test hearings.test.cjs
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(require('node:path').join(__dirname,'index.html'),'utf8');
const source=(a,b)=>{const start=html.indexOf(a),end=html.indexOf(b,start);assert(start>=0&&end>start,a);return html.slice(start,end)};
const app=vm.createContext({fields:{type:'نوع القضية'},norm:s=>String(s??''),root:{dataset:{},innerHTML:''},nav:()=>{},E:String,btn:(_,label)=>label,clientsOf:()=>[],sessionStorage:{removeItem:()=>{}},localStorage:{getItem:()=>null}});
vm.runInContext([
 source('const CRIMINAL_TYPE_KEY=', 'const CASE_CLASS_VERSION='),
 source('const arKey=', 'const arCmp='),
 source('function chooseOption(', 'function storedCaseType('),
 source('function iso(', 'async function docx('),
 source('const APP_VERSION=', 'function nav('),
 source('const officeToday=', 'function decisionEN('),
 `const DemoDate=Date;Date=class extends DemoDate{constructor(...a){super(...(a.length?a:['2026-12-20T10:01:00Z']))}}`
].join('\n'),app);
const caseWith=(ref,fields)=>({id:ref,ref,status:'في انتظار القرار',...fields});
function render(cases){app.cases=cases;vm.runInContext('sessions()',app);return app.root.innerHTML.split('</section>');}
const run=(str,vars={})=>{Object.assign(app,vars);return JSON.parse(JSON.stringify(vm.runInContext(str,app)))};
test('a case saved with only tomorrow in the hearing field appears in upcoming hearings and alerts',()=>{
 const [alerts,upcoming]=render([caseWith('DEMO-TOMORROW',{day:'2026-12-21',stage:'استئناف',type:'تجاري',eventType:'متابعة مكتبية'})]);
 assert.match(upcoming,/2026-12-21 · جلسة[\s\S]*DEMO-TOMORROW/);
 assert.match(alerts,/جلسة غدًا[\s\S]*DEMO-TOMORROW/);
});
test('past hearing fields stay out of the upcoming list; dated past follow-ups remain separate',()=>{
 const [alerts,upcoming,past]=render([caseWith('PAST-HEARING',{day:'2026-12-19'}),caseWith('PAST-FOLLOWUP',{next:'2026-12-19',eventType:'جلسة'})]);
 assert.doesNotMatch(upcoming,/PAST-/);assert.doesNotMatch(alerts,/PAST-/);
 assert.match(past,/PAST-FOLLOWUP/);assert.doesNotMatch(past,/PAST-HEARING/);
});
test('explicit follow-up takes precedence; closed files stay out and upcoming events stay sorted',()=>{
 const [,upcoming]=render([caseWith('LATER',{day:'2026-12-21',next:'2026-12-22',eventType:'نطق بالحكم'}),caseWith('CLOSED',{day:'2026-12-21',status:'مغلق'}),caseWith('SOONER',{day:'2026-12-20'})]);
 assert.match(upcoming,/2026-12-20 · جلسة[\s\S]*SOONER[\s\S]*2026-12-22 · نطق بالحكم[\s\S]*LATER/);assert.doesNotMatch(upcoming,/CLOSED|2026-12-21/);
});
test('upcoming cutoff and alerts use Dubai midnight rather than UTC or the device timezone',()=>{
 assert.equal(run("officeToday(new Date('2026-12-20T19:59:59Z'))"),'2026-12-20');
 assert.equal(run("officeToday(new Date('2026-12-20T20:00:00Z'))"),'2026-12-21');
 const c=caseWith('DEMO',{day:'2026-12-20'});
 assert.deepEqual(run("alertFor(c,officeToday(new Date('2026-12-20T19:59:59Z')))",{c}),['جلسة اليوم']);
 assert.equal(run("scheduledEvent(c,officeToday(new Date('2026-12-20T20:00:00Z')))"),null);
});
