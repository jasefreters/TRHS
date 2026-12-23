// Runs both sites in demo mode (a pretend database in the browser; nothing reaches Supabase) and works through a day.
// Run: node --test tests/*.test.js   (needs Node 22 and Playwright with Chromium; under a minute)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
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
  assert.match(await rowOf(t, 'Morning session'), /8:20/);
  assert.match(await rowOf(t, 'Afternoon debrief'), /2:03/);
  await t.fill('[data-staff="2"]', 'Staff A');
  await t.waitForTimeout(700);
  assert.strictEqual(await t.evaluate(() => { const d = new Date(); const iso = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); return RP.api.getStaffing(iso).then((s) => s[2]); }), 'Staff A');
  await ctx.close();
});

// Known bug, waiting for the run sheet decision (one staff box or two per period): a session whose time was moved
// stays in the row of its old time. Take `todo` off when the run sheet is rebuilt.
test('a session moved to 11:59 is in the 11:59 row', { todo: 'run sheet rebuild' }, async () => {
  const { ctx, t } = await newDay();
  const times = await t.evaluate(() => ({ 1: RP.TIMETABLE.map((x) => (x.slot === 8 ? { ...x, start: '11:59', end: '12:30' } : x.slot === 7 ? { ...x, start: '12:30', end: '13:02' } : x)).sort((a, b) => a.start.localeCompare(b.start)) }));
  await addStudent(t, times);
  const title = await t.evaluate(async () => { const v = (await RP.api.listActive())[0]; return RP.sessionTitle(v.sessions.find((s) => s.day === 1 && s.slot === 8)); });
  await t.click('#nav [data-nav="runsheet"]');
  await t.waitForSelector('.runsheet');
  const rows = await t.evaluate((x) => [...document.querySelectorAll('.runsheet tbody tr')].filter((r) => r.innerText.includes(x)).map((r) => r.querySelector('td').innerText), '11:59 ' + title);
  await ctx.close();
  assert.match(rows[0] || '', /^11:59/);
});
