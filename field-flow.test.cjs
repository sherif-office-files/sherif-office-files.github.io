const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

let server, browser, origin;
before(async () => {
  server = http.createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname;
    const mime = { '/': 'text/html; charset=utf-8', '/manifest.webmanifest': 'application/manifest+json', '/icon-180.png': 'image/png', '/icon-192.png': 'image/png', '/icon-512.png': 'image/png' }[name];
    if (!mime) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': mime }).end(await fs.readFile(path.join(__dirname, name === '/' ? 'index.html' : path.basename(name))));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); if (server) await new Promise(r => server.close(r)); });

const today = '2026-12-20', tomorrow = '2026-12-21', yesterday = '2026-12-19';
const caseFields = {
  f_ref: '98765/2026', f_claim: '11111/2025', f_client: 'موكل تجربة أول', f_opponent: 'خصم تجربة أول',
  phone: '+971 50 000 0001', email: 'demo@example.test', f_court: 'محكمة دبي التجريبية',
  f_day: tomorrow, f_decision: 'قرار للاختبار فقط', f_action: 'إجراء للاختبار فقط', f_judgment: yesterday,
};
const picks = { f_emirate: 'الشارقة', f_stage: 'استئناف', f_type: 'تجاري', status: 'في انتظار الحكم', eventType: 'نطق بالحكم' };
const textFile = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
const onClick = (page, name, scope = '') => page.locator(`${scope} button[data-act="${name}"]`.trim()).first().click();
const textOf = (p, s) => p.locator(s).innerText();
const has = async (p, s, value) => assert.ok((await textOf(p, s)).includes(value), `${s} should display ${value}`);
const waitFor = (p, s) => p.locator(s).first().waitFor();
async function using(t) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  t.after(() => ctx.close());
  await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await ctx.addInitScript(() => {
    sessionStorage.setItem('jalsa-ok', '1');
    sessionStorage.setItem('jalsa-user', 'demo-only');
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.clock.setFixedTime(new Date(`${today}T10:00:00Z`));
  await page.goto(origin); await waitFor(page, '#app h1');
  return page;
}
async function fillCase(p, overrides = {}, extra = true) {
  await onClick(p, 'cases', '#nav'); await onClick(p, 'new', '#app');
  for (const [id, value] of Object.entries({ ...caseFields, ...overrides })) await p.locator('#'+id).fill(value);
  for (const [id, value] of Object.entries(picks)) await p.locator('#'+id).selectOption(value);
  await p.locator('#checked').check();
  if (extra) {
    await p.locator('.cox').first().fill('موكل تجربة ثان');
    await p.locator('.oppx').first().fill('خصم تجربة ثان');
  }
}
async function upload(p, s, name, text) { await p.locator(s).setInputFiles(textFile(name, text)); }
async function commit(p) { await p.locator('#commit').click(); await waitFor(p, '#app button[data-act="edit"]'); }
async function dl(p, action, scope = '#app') {
  const [download] = await Promise.all([p.waitForEvent('download'), onClick(p, action, scope)]);
  return await fs.readFile(await download.path(), 'utf8');
}
async function shot(p, name) {
  if (process.env.DEMO_SCREENSHOTS) await p.screenshot({ path: path.join(process.env.DEMO_SCREENSHOTS, name+'.png'), fullPage: true });
}

test('case form round trips all case and party fields, including the next appointment type and judgment review', async t => {
  const p = await using(t); await fillCase(p, {f_next: tomorrow}); await commit(p);
  for (const k of ['f_ref','f_claim','f_client','f_opponent','f_court','f_day','f_decision','f_action','f_judgment']) await has(p, '#app', caseFields[k]);
  for (const k of ['f_emirate','f_stage','f_type','status']) await has(p, '#app', picks[k]);
  await has(p, '#app','موكل تجربة ثان'); await has(p, '#app','خصم تجربة ثان');
  await shot(p,'case-details');
  await t.test('saved appointment type appears on the case page', async () => await has(p,'#app .fields', 'نطق بالحكم'));
  await t.test('saved judgment review is visible on the case page', async () => await has(p,'#app .fields', 'تمت متابعة الحكم'));
  await onClick(p, 'edit', '#app');
  assert.equal(await p.locator('#eventType').inputValue(), 'نطق بالحكم');
  assert.equal(await p.locator('#checked').isChecked(), true);
});

test('hearing-only case reaches all case and client lists, alerts, schedule and calendar', async t => {
  const p = await using(t); await fillCase(p); await commit(p);
  await onClick(p,'cases','#nav');
  await shot(p,'case-list');
  await t.test('the case list previews the same derived appointment', async () => await has(p,'#list', tomorrow+' · جلسة'));
  const find = p.locator('#search'); await find.fill(caseFields.f_claim); await has(p,'#list',caseFields.f_ref);
  await onClick(p,'people','#nav');
  await p.locator('#list button[data-act="person"]').filter({hasText:caseFields.f_client}).click();
  for (const key of ['f_ref','f_client','phone','email']) await has(p,'#app',caseFields[key]);
  await t.test('client case list previews the same derived appointment', async () => await has(p,'#app .record', tomorrow+' · جلسة'));
  await onClick(p,'psessions','#app');
  await has(p, '#app section:nth-child(1)', 'جلسة غدًا'); await has(p, '#app section:nth-child(2)', tomorrow+' · جلسة');
  assert.ok(!(await textOf(p,'#app')).includes('راجع الحكم'));
  const rawICS = await dl(p,'cal');
  for (const line of rawICS.split('\r\n')) assert.ok(Buffer.byteLength(line)<=75);
  const ics = rawICS.replace(/\r\n /g,'');
  assert.match(ics,/DTSTART;VALUE=DATE:20261221/); assert.match(ics,/SUMMARY:جلسة · القضية 98765\/2026 · نوع القضية: تجاري · المحكمة: محكمة دبي التجريبية/); assert.match(ics,/DESCRIPTION:تذكير · القضية 98765\/2026 · نوع القضية: تجاري · المحكمة: محكمة دبي التجريبية/);
  await t.test('the exported meeting has the saved court as its location', () => assert.ok(ics.includes('LOCATION:'+caseFields.f_court)));
});

test('CSV case register carries saved judgment and appointment metadata', async t => {
  const p = await using(t); await fillCase(p); await commit(p); await onClick(p,'cases','#nav');
  const csv = await dl(p,'sheet');
  await t.test('judgment date is exported', () => { assert.ok(csv.includes('تاريخ صدور الحكم فعليًا')); assert.ok(csv.includes(yesterday)); });
  await t.test('appointment and judgment review fields are exported distinctly', () => { assert.ok(csv.includes('نوع موعد المتابعة')); assert.ok(csv.includes('نطق بالحكم')); assert.ok(csv.includes('تمت متابعة الحكم')); });
});

test('document text entry points and named archive fields reach the case, clients and a restorable backup', async t => {
  const p = await using(t); await fillCase(p);
  await p.locator('#role').selectOption('claimant');
  const doc = 'رقم القضية: 98765/2026\nالمدعي: اسم من الورق\nالمدعى عليه: خصم من الورق\nتاريخ الجلسة: 2026-12-22';
  await upload(p,'#upload','ملف-تجربة.txt',doc); await waitFor(p,'#reads details');
  assert.equal(await p.locator('#f_day').inputValue(),tomorrow); assert.equal(await p.locator('#f_client').inputValue(),caseFields.f_client);
  await commit(p); await has(p,'#app','ملف-تجربة.txt'); assert.equal(await dl(p,'download'),doc);
  await p.locator('#app button[data-act="person"]').filter({hasText:caseFields.f_client}).click();
  await onClick(p,'arcclient','#app'); await waitFor(p,'#arcClient'); await has(p,'#app','ملف-تجربة.txt');
  await upload(p,'#arcUpload','أرشيف-تجربة.txt','محتوى محفوظ للاختبار');
  await p.locator('[data-arcname="0"]').fill('اسم مخصص للتجربة');
  await p.locator('#arcNote').fill('ملاحظة محفوظة للتجربة');
  await p.locator('#arcCase').selectOption({index:1}); await onClick(p,'arcsave','#app');
  await waitFor(p,'#app button[data-act="arcdl"]');
  await has(p,'#app','اسم مخصص للتجربة.txt'); await has(p,'#app','ملاحظة محفوظة للتجربة');
  assert.equal(await dl(p,'arcdl'),'محتوى محفوظ للاختبار');
  await onClick(p,'cases','#nav'); await onClick(p,'open','#app'); await has(p,'#app','اسم مخصص للتجربة.txt');
  await shot(p,'archive-note');
  await t.test('archive note travels with the linked document to the case', async () => await has(p,'#app','ملاحظة محفوظة للتجربة'));
  await onClick(p,'settings','#nav'); const raw = await dl(p,'backup'); const b = JSON.parse(raw);
  assert.deepEqual(b.counts,{clients:2,cases:1,files:1,archive:1});
  const rec = k => b.records.find(r => r.s === k);
  const c = rec('cases').d;
  assert.equal(c.day,tomorrow); assert.equal(c.judgment,yesterday); assert.equal(c.eventType,'نطق بالحكم'); assert.equal(c.checked,true);
  assert.equal(rec('archive').d.note,'ملاحظة محفوظة للتجربة'); assert.equal(rec('archive').d.caseId,c.id);
  assert.equal(Buffer.from(rec('files').b.b64,'base64').toString(),doc);
  assert.equal(Buffer.from(rec('archive').b.b64,'base64').toString(),'محتوى محفوظ للاختبار');
  const restored = await using(t); await onClick(restored,'settings','#nav');
  restored.on('dialog', d => d.accept());
  await restored.locator('#app button[data-act="import"]').evaluate(btn => btn.click());
  await upload(restored,'#importFile','backup.json',raw);
  await restored.locator('#msg').filter({hasText: /تم الاسترجاع/}).waitFor();
  await onClick(restored,'cases','#nav'); await onClick(restored,'open','#app');
  await has(restored,'#app','اسم مخصص للتجربة.txt'); assert.equal(await dl(restored,'arcdl'),'محتوى محفوظ للاختبار');
});

test('matching a new document to an existing case keeps all saved parties and manually typed contact/appointment details', async t => {
  const p = await using(t); await fillCase(p,{f_court:'محكمة الشارقة التجريبية'}); await commit(p);
  await onClick(p,'cases','#nav'); await onClick(p,'new','#app');
  await p.locator('#phone').fill('+971 50 000 0002');
  await p.locator('#eventType').selectOption('جلسة');
  await p.locator('#f_next').fill(tomorrow);
  await upload(p,'#upload','ملف-إضافي.txt',`رقم القضية: ${caseFields.f_ref}\nاسم الموكل: ${caseFields.f_client}\nالمحكمة: محكمة الشارقة التجريبية`);
  await waitFor(p,'#reads details');
  await commit(p);
  assert.equal(await p.evaluate(()=>cases.length),1,'matching must not create a second case');
  await t.test('existing secondary clients are not dropped', async () => await has(p,'#app', 'موكل تجربة ثان'));
  await t.test('existing secondary opponents are not dropped', async () => await has(p,'#app', 'خصم تجربة ثان'));
  await onClick(p,'edit','#app');
  await t.test('manual phone survives matching', async () => assert.equal(await p.locator('#phone').inputValue(),'+971 50 000 0002'));
  await t.test('manual event type survives matching', async () => assert.equal(await p.locator('#eventType').inputValue(),'جلسة'));
  await t.test('manual follow-up date survives matching', async () => assert.equal(await p.locator('#f_next').inputValue(),tomorrow));
});

test('secondary client contact flows to their own case CSV and draft, never the primary contact', async t => {
  const p = await using(t); await fillCase(p);
  await upload(p,'#upload','attached.txt','fictional content'); await waitFor(p,'#reads details'); await commit(p);
  await p.locator('#app button[data-act="person"]').filter({hasText:'موكل تجربة ثان'}).click();
  const answers = ['+971 50 000 0003','secondary@example.test'];
  const respond = d => d.accept(answers.shift()); p.on('dialog',respond);
  await onClick(p,'contact','#app');
  await p.locator('#app section > p').filter({hasText:'secondary@example.test'}).waitFor();
  p.off('dialog',respond);
  const csv = await dl(p,'personsheet');
  await t.test('client CSV uses their own phone and email', () => { assert.ok(csv.includes('secondary@example.test')); assert.ok(csv.includes('+971 50 000 0003')); assert.ok(!csv.includes(caseFields.email)); });
  await t.test('archive count includes case documents already in the archive view', async () => await has(p,'#app button[data-act="arcclient"]','(1)'));
  await onClick(p,'psessions','#app'); await onClick(p,'caseletter','#app');
  await shot(p,'client-draft');
  await t.test('client-scoped draft prefills only the selected client', async () => assert.equal(await p.locator('#to').inputValue(),'secondary@example.test'));
  if (await p.locator('#letterClient').count()) {
    await p.locator('#letterClient').selectOption({label:caseFields.f_client});
    assert.equal(await p.locator('#to').inputValue(),caseFields.email);
  }
});

test('archive rename and moving between general and case folders retain metadata and bytes', async t => {
  const p = await using(t); await fillCase(p); await commit(p);
  await p.locator('#app button[data-act="person"]').filter({hasText:caseFields.f_client}).click();
  await onClick(p,'arcclient','#app'); await waitFor(p,'#arcUpload');
  await upload(p,'#arcUpload','loose.txt','demo archive bytes');
  await p.locator('#arcNote').fill('وصف مستند تجريبي');
  await onClick(p,'arcsave','#app'); await waitFor(p,'#app button[data-act="arcren"]');
  await has(p,'#app','ملفات عامة');
  const answers = ['renamed.txt','1']; const respond = d => d.accept(answers.shift()); p.on('dialog',respond);
  await onClick(p,'arcren','#app'); await p.locator('#app .record').filter({hasText:'renamed.txt'}).waitFor();
  await onClick(p,'arcmove','#app'); await p.locator('#app h3').filter({hasText:caseFields.f_ref}).waitFor();
  p.off('dialog',respond); await has(p,'#app','وصف مستند تجريبي');
  await onClick(p,'cases','#nav'); await onClick(p,'open','#app');
  await has(p,'#app','renamed.txt'); assert.equal(await dl(p,'arcdl'),'demo archive bytes');
});

test('settings shows the synthetic account identity and updates its email against a fake server only', async t => {
  const p = await using(t); const ctx = p.context(); let email = 'before@example.test';
  await ctx.addInitScript(() => {
    sessionStorage.setItem('jalsa-role','main'); sessionStorage.setItem('jalsa-tok','demo-token');
  });
  await ctx.route('**/rest/v1/rpc/*', async route => {
    const action = new URL(route.request().url()).pathname.split('/').at(-1);
    let data;
    if(action==='office_status') data = {claimed:true};
    else if(action==='office_admin_list') data = {pending:[],accounts:[{username:'demo-only',role:'main',email,devices:[]}],usage:0};
    else if(action==='office_set_email') { email=route.request().postDataJSON().p_email; data={state:'ok'}; }
    else return route.abort();
    await route.fulfill({json:data});
  });
  await p.reload(); await waitFor(p,'#app h1');
  await onClick(p,'settings','#nav'); await p.locator('#cloudBox').filter({hasText:'before@example.test'}).waitFor();
  p.once('dialog',d => d.accept('updated@example.test'));
  await onClick(p,'setemail','#app'); await p.locator('#cloudBox').filter({hasText:'updated@example.test'}).waitFor();
  assert.equal(email,'updated@example.test');
  assert.equal(await p.locator('#pwOld').getAttribute('type'),'password');
  assert.equal(await p.locator('#pwNew').getAttribute('type'),'password');
});

test('a stale follow-up does not mask a genuinely upcoming hearing', async t => {
  const p = await using(t); await fillCase(p,{f_next:yesterday}); await commit(p);
  await onClick(p,'sessions','#nav');
  await p.locator('#app h2').filter({hasText:'الجلسات القادمة'}).waitFor();
  await shot(p,'upcoming-and-overdue');
  await t.test('the explicit overdue follow-up remains in the overdue section',async()=>await has(p,'#app section:nth-child(3)',yesterday));
  await t.test('the actual hearing still appears as the one upcoming hearing',async()=>await has(p,'#app section:nth-child(2)',tomorrow));
  await t.test('each calendar button exports the date on its own row',async()=>{
    assert.match(await dl(p,'cal','#app section:nth-child(2)'),/DTSTART;VALUE=DATE:20261221/);
    assert.match(await dl(p,'cal','#app section:nth-child(3)'),/DTSTART;VALUE=DATE:20261219/);
  });
});

test('backup merge does not overwrite a case edited since the backup', async t => {
  const p = await using(t); await fillCase(p); await commit(p);
  await onClick(p,'settings','#nav'); const backup = await dl(p,'backup');
  await onClick(p,'cases','#nav'); await onClick(p,'open','#app'); await onClick(p,'edit','#app');
  const latest = 'قرار أحدث بعد النسخة'; await p.locator('#f_decision').fill(latest); await commit(p);
  await onClick(p,'settings','#nav');
  const answers = [false,true]; const respond = d => answers.shift()?d.accept():d.dismiss(); p.on('dialog',respond);
  await p.locator('#app button[data-act="import"]').evaluate(btn => btn.click());
  await upload(p,'#importFile','backup.json',backup);
  await p.locator('#msg').filter({hasText:/تم الاسترجاع/}).waitFor(); p.off('dialog',respond);
  await onClick(p,'cases','#nav'); await onClick(p,'open','#app');
  await has(p,'#app .fields',latest);
});


test('client merge pauses for distinct contacts and retains only the choices explicitly picked', async t => {
  const p = await using(t); await fillCase(p); await commit(p);
  await p.locator('#app button[data-act="person"]').filter({hasText:'موكل تجربة ثان'}).click();
  const answers = ['+971 50 000 0003','secondary@example.test']; const respond = d => d.accept(answers.shift()); p.on('dialog',respond);
  await onClick(p,'contact','#app'); await p.locator('#app section > p').filter({hasText:'secondary@example.test'}).waitFor(); p.off('dialog',respond);
  await onClick(p,'people','#nav'); await onClick(p,'mergemode','#app');
  await p.locator('.msel').first().check(); await p.locator('.msel').last().check();
  await onClick(p,'mergepick','#app');
  await t.test('different phone/email values require a separate explicit choice', async () => {
    assert.equal(await p.locator('#mergePhone').count(),1); assert.equal(await p.locator('#mergeEmail').count(),1);
    assert.equal(await p.locator('#mergePhone').inputValue(),''); assert.equal(await p.locator('#mergeEmail').inputValue(),'');
    await onClick(p,'domerge','#app'); await p.locator('#msg').filter({hasText:/اختر/}).waitFor();
    assert.equal(await p.evaluate(()=>clients.length),2);
  });
  if (!(await p.locator('#mergePhone').count())) return;
  await p.locator('#mergePhone').selectOption('+971 50 000 0003');
  await p.locator('#mergeEmail').selectOption('demo@example.test');
  await shot(p,'merge-choices');
  p.once('dialog',d=>d.accept()); await onClick(p,'domerge','#app');
  await p.locator('#msg').filter({hasText:/تم الدمج/}).waitFor();
  await has(p,'#app section > p','+971 50 000 0003'); await has(p,'#app section > p','demo@example.test');
  assert.equal(await p.evaluate(()=>clients.length),1);
});

test('the same case number, type and court appear together in every case view, including without saved metadata', async t => {
  const p = await using(t);
  await p.evaluate(async () => {
    await runTx(['clients','cases','archive'],'readwrite',t=>{
      t.objectStore('clients').put({id:'demo-client',name:'موكّل تجريبي'});
      const base={clientId:'demo-client',files:[],history:[],status:'في انتظار الحكم',stamp:'2026-12-18T10:00Z'};
      for (const c of [
        {...base,id:'demo-complete',number:1,ref:'04/32123/2026',type:'تنفيذ',court:'مركز فض المنازعات الإيجارية في دبي',judgment:'2026-12-16'},
        {...base,id:'demo-other',number:2,ref:'76543/2026',type:'مدني',court:'محكمة دبي الابتدائية',next:'2026-12-21',eventType:'نطق بالحكم'},
        {...base,id:'demo-with-blank',number:3,ref:'45678/2026',type:'  ',court:'',day:'2026-12-20'},
      ]) t.objectStore('cases').put(c);
      t.objectStore('archive').put({id:'a-demo',caseId:'demo-complete',clientId:'demo-client',name:'تجربة.txt',origName:'تجربة.txt',size:4,added:'2026-12-19',blob:new Blob(['demo'])});
    });
  });
  const ref='04/32123/2026', court='مركز فض المنازعات الإيجارية في دبي';
  async function identity(scope, number=ref, type='تنفيذ', courtName=court) {
    const block = p.locator(scope).filter({hasText:number}).first();
    await block.waitFor();
    assert.match(await block.innerText(),new RegExp(`نوع القضية:\\s*${type}`));
    assert.match(await block.innerText(),new RegExp(`المحكمة:\\s*${courtName}`));
  }
  await onClick(p,'sessions','#nav');
  const alerts='#app section:first-child';
  await identity(`${alerts} .case-identity`);
  await identity(`${alerts} .case-identity`,'76543/2026','مدني','محكمة دبي الابتدائية');
  await identity(`${alerts} .case-identity`,'45678/2026','غير مسجل','غير مسجل');
  await identity('#app section:nth-child(2) .case-identity','76543/2026','مدني','محكمة دبي الابتدائية');
  assert.equal(await p.locator(`${alerts} .case-ref`).filter({hasText:ref}).innerText(),ref);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),430);
  if(process.env.DEMO_SCREENSHOTS) await p.locator(alerts).screenshot({path:path.join(process.env.DEMO_SCREENSHOTS,'alerts-case-context-mobile.png')});
  await p.locator(`${alerts} [data-act=open]`).filter({hasText:ref}).click();
  await has(p,'#app h1',ref); await has(p,'#app .case-meta',court);
  await onClick(p,'edit','#app'); await has(p,'#app h1',ref); await has(p,'#app .case-meta',court);
  p.once('dialog',d=>d.accept()); await onClick(p,'cases','#nav');
  await p.locator('#search').fill(ref); await identity('#list .case-identity');
  await onClick(p,'people','#nav'); await onClick(p,'person'); await identity('#app .case-identity');
  await onClick(p,'arcclient'); await has(p,'#app h3',ref); await has(p,'#app .case-meta',court);
  await upload(p,'#arcUpload','وثيقة-تجريبية.txt','demo');
  assert.match(await p.locator('#arcCase option').filter({hasText:ref}).textContent(), /04\/32123\/2026 · نوع القضية: تنفيذ · المحكمة: مركز فض المنازعات الإيجارية في دبي/);
  await onClick(p,'sessions','#nav');
  await p.locator(`${alerts} .record`).filter({hasText:ref}).locator('[data-act=caseletter]').click();
  await identity('#app .case-identity');
});

test('criminal types display as جزائي without changing legacy records; explicit roles guide document import', async t => {
  const p = await using(t);
  const before = { id: 'legacy-demo', number: 1, ref: '01234/2026', clientId: 'demo-party', type: 'جنائي', stage: '', caseClassVersion: 1, files: [], history: [{date:'2026-12-19',type:'جنائي'}], decision:'ملاحظة قديمة', status:'في انتظار الحكم', stamp:'2026-12-19T00:00:00Z' };
  await p.evaluate(async c => runTx(['clients','cases'],'readwrite',tx=>{
    tx.objectStore('clients').put({id:c.clientId,name:'موكّل تجريبي'});
    tx.objectStore('cases').put(c);
  }),before);
  await p.reload(); await waitFor(p, '#app h1');
  assert.deepEqual(await p.evaluate(() => readAll('cases')), [before]);
  await onClick(p, 'cases', '#nav'); await has(p, '#list .case-meta', 'جزائي');
  assert.doesNotMatch(await dl(p,'sheet'), /جنائي/);
  await onClick(p, 'open', '#list'); await has(p, '#app section:last-child', 'جزائي');
  await onClick(p, 'edit', '#app');
  assert.equal(await p.locator('#f_type').inputValue(), 'جزائي');
  assert.equal(await p.locator('#f_type option').filter({hasText:'جنائي'}).count(),0);
  const roles = await p.locator('#role option').allTextContents();
  assert.deepEqual(roles.slice(-3), ['متهم','الشاكي','المشكو في حقه']);
  await p.locator('#f_action').fill('متابعة تجريبية'); await commit(p);
  assert.equal(await p.evaluate(async () => (await readAll('cases'))[0].type), before.type);
  await onClick(p,'new','#nav');
  await p.locator('#role').selectOption('complainedAgainst');
  await upload(p, '#upload', 'complaint.txt', 'رقم الشكوى: 87654/2026\nنوع القضية: جنائى\nالمشكو في حقه: شخص تجريبي\nالشاكي: طرف تجريبي\nالمتهم: شخص مختلف');
  await p.locator('#msg').filter({hasText:'تمت قراءة المستند'}).waitFor();
  assert.equal(await p.locator('#f_type').inputValue(), 'جزائي');
  assert.equal(await p.locator('#f_client').inputValue(), 'شخص تجريبي');
  assert.equal(await p.locator('#f_opponent').inputValue(), 'طرف تجريبي');
});

test('login displays the full-resolution office logo on desktop and mobile', async t => {
  for (const [size, width, height, logoWidth] of [['desktop', 1440, 800, 168], ['mobile', 390, 844, 144], ['short', 320, 480, 112]]) {
    await t.test(size, async () => {
      const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
      try {
        await ctx.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin === origin) return route.continue();
          if (url.pathname.endsWith('/rpc/office_status')) return route.fulfill({ json: { claimed: true } });
          return route.abort();
        });
        const p = await ctx.newPage();
        await p.goto(origin);
        const logo = p.locator('#gate .gate-logo');
        await logo.evaluate(img => img.decode());
        const bounds = await logo.boundingBox();
        assert.equal(await logo.getAttribute('src'), './icon-512.png');
        assert.deepEqual(await logo.evaluate(img => [img.naturalWidth, img.naturalHeight]), [512, 512]);
        assert.equal(bounds.width, logoWidth);
        assert.equal(bounds.height, logoWidth);
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height < height, 'no clipping at the top');
        assert.ok(await p.locator('#gu').isVisible());
        assert.ok(await p.locator('#gp').isVisible());
        await p.getByRole('button', {name: 'دخول', exact: true}).scrollIntoViewIfNeeded();
        if (size !== 'short') await shot(p, 'login-' + size);
      } finally {
        await ctx.close();
      }
    });
  }
});
