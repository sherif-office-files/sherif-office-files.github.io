// Synthetic parser regressions. Run: node --test court-import.test.cjs
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(require('node:path').join(__dirname,'index.html'),'utf8');
const source=(a,b)=>{const start=html.indexOf(a);assert(start>=0,a);const end=html.indexOf(b,start);assert(end>start,b);return html.slice(start,end)};
const scope=vm.createContext({});
vm.runInContext([
 source('const CASE_STAGES=','const names='),source('const arKey=','const arCmp='),source('function norm(', 'function caseClassValues('),source('function iso(', 'async function docx('),
 source('const rdcText=', 'function reviewTools('),source('function pdfNeedsOcr(', 'function withReadTimeout('),source('const digitsFix=', 'function fixPhoneInput('),source('function analyze(', 'async function smart(')
].join('\n'),scope);
function run(expr,vars={}){Object.assign(scope,vars);return JSON.parse(JSON.stringify(vm.runInContext(expr,scope)));}
const minutes=`الإاستئناف التجاري / مكتب إدارة الدعوى
رقم القضية٢٠٢٨/٩٤١
محضر الجلسة (3)
انه في يوم الخميس الموافق 10 / 02 / 2028
مستأئف / شركة حدائق النور NOOR GARDENS FZ-LLC
مستائف ضده / شركة السنابل التعليمية
بالنداء : حضر وكيل المستأنف بموجب توكيل
وبعرض الملف على القاضي المشرف على مكتب إدارة الدعوى قرر :
ندب خبير وأمانة قدرها 4500 درهم تسددها المستأنفة.
حددت جلسة 15/02/2028 في حالة عدم سداد الأمانة وجلسة 22/02/2028 في حالة سدادها.`;
test('minutes OCR: tightly scoped fields, swapped roles and two conditional dates, not a deposit deadline',()=>{
 const n=run('courtNarrative(text,"respondent",{ocr:true,masthead:"Ras Al Khaimah Courts"})',{text:minutes});
 assert.deepEqual(n.values,{ref:'2028/941',court:'محاكم رأس الخيمة',stage:'استئناف',type:'تجاري',client:'شركة السنابل التعليمية',opponent:'NOOR GARDENS FZ-LLC',day:'2028-02-10'});
 assert(n.details.some(([k,v])=>k.includes('عدم')&&v==='2028-02-15'));
 assert(n.details.some(([k,v])=>k==='جلسة في حال سداد الأمانة'&&v==='2028-02-22'));
 assert(n.details.some(([k,v])=>k.includes('أمانة الخبرة')&&v==='4500 درهم'));
 assert(!n.details.some(([k])=>k.includes('موعد سداد صريح')));assert(n.order.includes('ندب خبير'));
 const unknown=run('courtNarrative(text)',{text:minutes});assert(!('client' in unknown.values));assert(!('court' in unknown.values));
});
test('explicit deposit deadline vs hearing; ambiguous refs and corrupted names are not filled',()=>{
 const n=run('courtNarrative(text,"claimant",{ocr:true})',{text:minutes.replace('محضر الجلسة','رقم الدعوى: 2028/929\nمحضر الجلسة').replace('شركة السنابل التعليمية','شركة (@#) السنابل').replace('تسددها المستأنفة.','تسددها المستأنفة، إيداع الأمانة في موعد أقصاه 13/02/2028.')});
 assert(!n.values.ref);assert(!n.values.client);assert(!n.values.opponent);assert(n.details.some(([k,v])=>k.includes('موعد سداد صريح')&&v==='2028-02-13'));
});
test('ordinary text judgment remains on existing high-trust header parser',()=>{
 const text=`اللجنة الاستئنافية\nفي الدعوى الأصلية رقم 09/765/2028\nتاريخ الحكم: 08/02/2028\nالمستأنف / المدعي\nشركة الندى التجارية\nالمستأنف ضده\nشركة الربيع الطبية\nحكمت اللجنة بقبول الاستئناف شكلاً.`;
 assert.equal(run('courtNarrative(text)',{text}),null);const h=run('judgmentHeader(text)',{text});assert.equal(h.refs[0].id,'09/765/2028');assert.equal(h.judgment,'2028-02-08');assert(h.decision.includes('قبول'));
});
test('mixed/scanned PDF page flags and native structured fields',()=>{
 assert.equal(run('pdfNeedsOcr("")'),true);assert.equal(run('pdfNeedsOcr("رقم القضية: 655/2028\\nالمحكمة: محكمة دبي")'),false);
 assert.equal(run('structuredFormFields(["رقم القضية: 655/2028\\nالمحكمة: محكمة دبي"],"").values.ref'),'655/2028');
 const text=`نسخة من الحكم\nرقم القضية: 2028/75\nمحكمة دبي\nبالجلسة العلنية المنعقدة في 13/01/2028\nحكمت المحكمة برفض الدعوى.`;
 const scanned=run('courtNarrative(text,"",{ocr:true})',{text});assert.equal(scanned.values.ref,'2028/75');assert(!scanned.values.decision);assert(!scanned.values.day);assert(scanned.order.includes('برفض الدعوى'));
});
test('RDC execution reader still separates case data from review and roles',()=>{
 const text=`مركز فض المنازعات الإيجارية\nاللائحة التنفيذية\nقطاع: إيجارات\nرقم التنفيذ: سكني/04/91077/2028\nالدعوى المرتبطة: 02/81177/2028\nتاريخ القيد: 18/02/2028\nأطراف التنفيذ\nطالب التنفيذ: شركة النخبة العقارية\nالمنفذ ضده: شركة المرسى التعليمية\nتفاصيل المأجور\nنوع الوحدة: شقة\nالطلبات\nنوع الطلب: إخلاء`;
 const h=run('rdcExecution(text,"enforced")',{text});assert.equal(h.values.ref,'سكني/04/91077/2028');assert.equal(h.values.client,'شركة المرسى التعليمية');assert.equal(h.values.opponent,'شركة النخبة العقارية');assert(!h.values.judgment);assert(h.claims.some(c=>c.label==='إخلاء'));
});

test('criminal classifications recognize older court wording and use جزائي',()=>{
 for(const type of ['جنائي','جنائى','جزائي']){
  assert.equal(run('analyze(text,"").type',{text:'نوع القضية: '+type}),'جزائي');
  assert.equal(run('courtNarrative(text,"",{ocr:true}).values.type',{text:minutes.replace('التجاري',type)}),'جزائي');
 }
});
test('specific criminal party labels preserve distinct roles and flag ambiguity',()=>{
 const vars={text:'الشاكي: علي التجريبي\nالمتهم: ناصر التجريبي\nالمشكو في حقه: سامر التجريبي'};
 assert.deepEqual(run('structuredFormFields([text],"accused").values',vars),{client:'ناصر التجريبي',opponent:'علي التجريبي'});
 assert.deepEqual(run('structuredFormFields([text],"complainedAgainst").values',vars),{client:'سامر التجريبي',opponent:'علي التجريبي'});
 const c=run('structuredFormFields([text],"complainant")',vars);
 assert.equal(c.values.client,'علي التجريبي');assert(!c.values.opponent);assert(c.conflicts.includes('opponent'));
});
