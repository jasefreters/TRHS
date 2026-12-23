// Runs both sites in demo mode (a pretend database in the browser; nothing reaches Supabase) and works through a day.
// Run: node --test tests/*.test.js   (needs Node 22 and Playwright with Chromium; under a minute)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const ROOT = 'file://' + path.join(__dirname, '..');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });

async function open(ctx, file, query = '') {
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${ROOT}/${file}?demo=1${query}`);
  return page;
}
async function newDay() {
  const ctx = await browser.newContext();
  await ctx.route(/^https?:/, (r) => r.abort());
  const t = await open(ctx, 'teacher.html', '&time=9:00');
  await t.fill('[data-login] [name=email]', 'demo@example.com');
  await t.fill('[data-login] [name=password]', 'demo');
  await t.click('[data-login] button.primary, [data-login] button[type=submit]');
  await t.waitForSelector('[data-go-new]');
  return { ctx, t };
}
// A student on Day 1 of the normal rotation, made through the site's own functions
const addStudent = (t, times) => t.evaluate(async (tm) => {
  const st = await RP.api.createStudent(7);
  const id = await RP.api.startVisit(st.id, RP.buildDay(1, 'A').concat(RP.buildDay(2, 'B')), tm ? { times: tm } : {});
  return { id, code: st.code };
}, times);

test('the dashboard pages open without errors', async () => {
  const { ctx, t } = await newDay();
  await addStudent(t);
  for (const name of await t.$$eval('#nav [data-nav]', (b) => b.map((x) => x.dataset.nav))) {
    await t.click(`#nav [data-nav="${name}"]`);
    await t.waitForTimeout(150);
  }
  assert.deepStrictEqual(t.errors, []);
  await ctx.close();
});

test('a student opens their plan with their code, and a wrong code opens nothing', async () => {
  const { ctx, t } = await newDay();
  const { code } = await addStudent(t);
  const ok = await t.evaluate((c) => RP.api.studentLoad(c), code);
  assert.strictEqual(ok.sessions.length, 20);
  assert.strictEqual(await t.evaluate(() => RP.api.studentLoad('ZZZZ-ZZZZ')), null);
  const s = await open(ctx, 'index.html', '&time=9:00');
  await s.fill('input', code);
  await s.keyboard.press('Enter');
  await s.waitForFunction(() => !/Enter your code/i.test(document.body.innerText.slice(0, 400)) || document.querySelector('[data-session]'), null, { timeout: 5000 });
  assert.deepStrictEqual(s.errors, []);
  await ctx.close();
});

test('every independent module and RIOT lesson has questions, and each right answer exists', async () => {
  const { ctx, t } = await newDay();
  const bad = await t.evaluate(() => {
    const out = [];
    for (const [id, m] of Object.entries(RP.MODULES)) {
      const lists = m.levels ? Object.values(m.levels).map((l) => l.items || []) : [m.items || []];
      if (!lists.some((l) => l.length) && id !== 'suspension-booklet') out.push(id + ': no items');
      lists.flat().forEach((it, n) => {
        const at = id + ' item ' + (n + 1);
        if (it.type === 'mc' && !(it.answer >= 0 && it.answer < it.choices.length)) out.push(at + ': right answer is not a choice');
        if (it.type === 'sort' && it.cards.some((c) => !(typeof c.bucket === 'number' ? it.buckets[c.bucket] : it.buckets.some((b) => (b.id || b) === c.bucket)))) out.push(at + ': card has no group');
        if (it.type === 'story') for (const [k, node] of Object.entries(it.nodes)) for (const c of node.choices || []) { const to = c.to || c.next || c.go; if (to && !it.nodes[to]) out.push(at + `: "${k}" leads nowhere`); }
      });
    }
    return out;
  });
  assert.deepStrictEqual(bad, []);
  await ctx.close();
});

const rowOf = (t, title) => t.evaluate((x) => { const tr = [...document.querySelectorAll('.runsheet tbody tr')].find((r) => r.innerText.includes(x)); return tr && tr.querySelector('td').innerText; }, title);

test('the run sheet puts each session in the row for its time, and saves staffing', async () => {
  const { ctx, t } = await newDay();
  await addStudent(t);
  await t.click('#nav [data-nav="runsheet"]');
  await t.waitForSelector('.runsheet');
  assert.match(await rowOf(t, 'Morning session'), /^P1/);
  assert.match(await rowOf(t, '2:03 Afternoon debrief'), /^P5/);
  assert.strictEqual(await t.locator('.runsheet tbody tr').count(), 7); // five periods and two breaks
  assert.strictEqual(await t.locator('[data-staff]').count(), 10); // two staff boxes a period
  await t.fill('[data-staff="2"]', 'Staff A');
  await t.waitForTimeout(700);
  assert.strictEqual(await t.evaluate(() => { const d = new Date(); const iso = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); return RP.api.getStaffing(iso).then((s) => s[2]); }), 'Staff A');
  await ctx.close();
});

// Sessions 7 and 8 swap times, as when a day is changed on the daily schedule
const swapped = (t) => t.evaluate(() => ({ 1: RP.TIMETABLE.map((x) => (x.slot === 8 ? { ...x, start: '11:59', end: '12:30' } : x.slot === 7 ? { ...x, start: '12:30', end: '13:02' } : x)).sort((a, b) => a.start.localeCompare(b.start)) }));

test('moved sessions are listed in time order, and a long one stretches down', async () => {
  const { ctx, t } = await newDay();
  await addStudent(t, await swapped(t));
  // A second student whose session 3 runs from 9:23 through B1 to 11:27
  await addStudent(t, await t.evaluate(() => ({ 1: RP.TIMETABLE.filter((x) => x.brk !== 'B1' && x.slot !== 4 && x.slot !== 5).map((x) => (x.slot === 3 ? { ...x, end: '11:27' } : x)) })));
  const titles = await t.evaluate(async () => { const v = (await RP.api.listActive()).find((x) => x.times[1].some((r) => r.slot === 5)); return [8, 7].map((n) => RP.sessionTitle(v.sessions.find((s) => s.day === 1 && s.slot === n))); });
  await t.click('#nav [data-nav="runsheet"]');
  await t.waitForSelector('.runsheet');
  const r = await t.evaluate(() => {
    const p4 = [...document.querySelectorAll('.runsheet tbody tr')].find((x) => x.innerText.startsWith('P4'));
    const tall = [...document.querySelectorAll('.runsheet td[rowspan]')].map((x) => [x.rowSpan, x.innerText.trim()]);
    return { p4: [...p4.cells].map((c) => c.innerText), tall };
  });
  const cell = r.p4.find((x) => x.includes('11:59 ' + titles[0]) && x.includes('12:30 ' + titles[1]));
  assert.ok(cell, JSON.stringify(r.p4));
  assert.ok(cell.indexOf('11:59') < cell.indexOf('12:30'));
  assert.strictEqual(r.tall.length, 1);
  assert.strictEqual(r.tall[0][0], 2);
  assert.match(r.tall[0][1], /^9:23–11:27/);
  assert.deepStrictEqual(t.errors, []);
  await ctx.close();
});

test('clash warnings go by the clock, not the session number', async () => {
  const { ctx, t } = await newDay();
  const a = await addStudent(t), b = await addStudent(t, await swapped(t));
  const lead = (id, slot) => t.evaluate(async ([v, n]) => { const x = (await RP.api.getVisit(v)).sessions.find((s) => s.day === 1 && s.slot === n); await RP.api.updateSession(x.id, { kind: 'one_to_one', activity: RP.INDIVIDUAL_SESSIONS[0].id, title: RP.INDIVIDUAL_SESSIONS[0].title }); }, [id, slot]);
  const warnings = async () => { await t.click('#nav [data-nav="runsheet"]'); await t.waitForSelector('.runsheet'); await t.click('#nav [data-nav="board"]'); await t.waitForSelector('[data-card]'); return t.locator('.warn', { hasText: 'Clashes with' }).count(); };
  await lead(a.id, 7); await lead(b.id, 7); // same number, different times
  assert.strictEqual(await warnings(), 0);
  await lead(b.id, 8); // 11:59 for both
  assert.ok(await warnings() >= 2);
  assert.deepStrictEqual(t.errors, []);
  await ctx.close();
});

test('staff can open the full Year 7 booklet from Session guides, and the student site has no link to it', async () => {
  const { ctx, t } = await newDay();
  await t.click('#nav [data-nav="guides"]');
  const href = await t.getAttribute('a:has-text("Year 7 booklet with Drama answers")', 'href');
  const file = fs.readFileSync(path.join(__dirname, '..', decodeURIComponent(href)));
  assert.strictEqual(file.subarray(0, 5).toString(), '%PDF-');
  for (const f of ['index.html', 'js/student.js', 'js/player.js', 'js/modules/suspension-booklet.js']) {
    assert.ok(!fs.readFileSync(path.join(__dirname, '..', f), 'utf8').includes(href), f);
  }
  await ctx.close();
});

test('the login and code pages fit a phone', async () => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 640 } });
  await ctx.route(/^https?:/, (r) => r.abort());
  for (const f of ['index.html', 'teacher.html']) {
    const p = await open(ctx, f);
    await p.waitForSelector('.entry-card');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), f);
    if (f === 'index.html') { await p.fill('.code-input', 'WWWW-WWWW'); assert.ok(await p.$eval('.code-input', (i) => i.scrollWidth <= i.clientWidth), 'the whole code shows'); }
  }
  await ctx.close();
});
