/**
 * Loaded raid analysis in production Chromium. Run against the server serving apps/web/dist.
 *   node apps/web/scripts/bench-raid-analysis.mjs --label=run1
 *   node apps/web/scripts/bench-raid-analysis.mjs --report=N7cnYhW649gw8x2T --encounter=3492 --difficulty=5 --viewport=phone
 *   node apps/web/scripts/bench-raid-analysis.mjs --base=http://localhost:5173 --smoke
 *
 * Like bench-raid, time DOM click through the rendered content change plus a following frame.
 * Includes frame scheduling, excludes input dispatch, initial requests and opening phone sheets.
 * Each direction has its own distribution. The interleaved control measures the frame floor.
 * Full runs require p95 below 100 ms. Smoke checks exercise the same content on 30+ pulls.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:8787' },
    label: { type: 'string', default: 'analysis' },
    out: { type: 'string', default: 'data/bench' },
    report: { type: 'string' }, encounter: { type: 'string' }, difficulty: { type: 'string', default: '5' },
    viewport: { type: 'string' }, samples: { type: 'string', default: '25' }, smoke: { type: 'boolean' },
  },
});
const reports = [['N7cnYhW649gw8x2T', '3492'], ['tHWrbwRdF68JxNLG', '3183']];
const viewports = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } };
const samples = opts.smoke ? 2 : Number(opts.samples);
assert(opts.smoke || (Number.isInteger(samples) && samples >= 25), 'Use at least 25 samples per direction');
assert(!opts.viewport || Object.hasOwn(viewports, opts.viewport), 'Choose desktop or phone');
assert(!!opts.report === !!opts.encounter, 'Specify both --report and --encounter');

// Prefer local Playwright, then an npx installation with a matching Chromium on this machine.
async function launch() {
  const require = createRequire(import.meta.url);
  const cache = process.env.npm_config_cache ?? (process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA, 'npm-cache') : join(homedir(), '.npm'));
  const npx = join(cache, '_npx');
  const candidates = (existsSync(npx) ? readdirSync(npx) : [])
    .map((dir) => join(npx, dir, 'node_modules', 'playwright'))
    .filter((dir) => existsSync(join(dir, 'package.json')))
    .sort((a, b) => require(join(b, 'package.json')).version.localeCompare(
      require(join(a, 'package.json')).version, 'en', { numeric: true }));
  let cause;
  for (const pkg of ['playwright', ...candidates]) {
    try {
      return await require(pkg).chromium.launch();
    } catch (error) {
      cause = error;
    }
  }
  throw new Error('No usable browser. Run npx playwright install chromium.', { cause });
}

function stats(name, times) {
  const sorted = [...times].sort((a, b) => a - b);
  const rank = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  return {
    name, n: times.length, min: sorted[0], p50: rank(.5), p95: rank(.95), max: sorted.at(-1),
    atLeast100: times.filter((t) => t >= 100).length, ms: times,
  };
}

// Keep both clocks in the renderer. A paint opportunity must separate observing the expected
// rows/marks and stopping the timer. A selected tab or a disappearing loading banner isn't enough.
async function measure(page, result, name, from, to, apply, restore = apply) {
  const [selector, before, start = before] = from;
  const [nextSelector, after, end = after] = to;
  assert(before > 0 && after >= 0 && (before !== after || selector !== nextSelector),
    name + ' needs a change in content');
  const onRequest = (req) => {
    if (/\/encounters\/\d+\/(?:deaths|damage-taken)/.test(req.url())) {
      result.errors.push('Unexpected fetch during ' + name + ': ' + req.url());
    }
  };
  page.on('request', onRequest);
  const data = await page.evaluate(async ({ samples, from, to, apply, restore }) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const count = (selector) => document.querySelectorAll(selector).length;
    async function time(button, [selector, expected], [previous]) {
      const el = button && document.querySelector(button);
      if (button && (!el?.checkVisibility() || el.disabled)) throw new Error('Unavailable ' + button);
      // A full page of deaths and a full page of repeats have the same length.
      const ready = () => count(selector) === expected && (previous === selector || !document.querySelector(previous));
      const start = performance.now();
      if (el) el.click();
      else document.body.toggleAttribute('data-bench-control');
      await frame();
      while (!ready()) {
        if (performance.now() - start > 5000) {
          throw new Error(button + ' expected ' + expected + ' ' + selector + ', got ' + count(selector));
        }
        await frame();
      }
      await frame();
      const elapsed = performance.now() - start;
      if (!ready()) throw new Error('Unstable result for ' + button);
      return +elapsed.toFixed(1);
    }
    const control = [], forward = [], reverse = [];
    if (count(from[0]) !== from[1]) throw new Error('Expected ' + from[1] + ' ' + from[0] + ', got ' + count(from[0]));
    for (let i = 0; i <= samples; i++) {
      const floor = await time(null, from, to);
      const on = await time(apply, to, from);
      const off = await time(restore, from, to);
      if (i > 0) { // First pair warms both directions.
        control.push(floor);
        forward.push(on);
        reverse.push(off);
      }
    }
    document.body.removeAttribute('data-bench-control');
    return { control, forward, reverse };
  }, { samples, from, to, apply, restore }).finally(() => page.off('request', onRequest));
  result.interactions.push(
    stats(name + ' control', data.control),
    stats(name + ' ' + start + '→' + end, data.forward),
    stats(name + ' ' + end + '→' + start, data.reverse),
  );
}

async function checkIcons(page) {
  return page.evaluate(async () => {
    const images = Array.from(document.images);
    // Include offscreen lazy art in the checks and warm the image cache outside the samples.
    for (const image of images) if (!image.complete) image.loading = 'eager';
    await Promise.allSettled(images.map((i) => i.decode()));
    return {
      loaded: images.filter((i) => i.naturalWidth).length,
      pending: images.filter((i) => !i.complete).length,
      broken: images.filter((i) => i.complete && !i.naturalWidth).map((i) => i.src),
      fallbacks: document.querySelectorAll('.spell-icon--fallback, .tl-cast-fallback').length,
    };
  });
}

async function benchmarkDeaths(page, result, { deaths, totalDeaths }) {
  if (totalDeaths != null) assert.equal(deaths.length, totalDeaths, 'Incomplete death list');
  if (result.phone) await page.locator('.rail-chip').click();
  await page.locator('.roster-all').click();
  await page.locator('.death-row').first().waitFor();
  const groups = new Map();
  for (const d of deaths) {
    if (!d.killingBlow) continue;
    const key = d.actorId + ':' + d.killingBlow.abilityId;
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(d.pullId);
  }
  const repeats = [...groups.values()].filter((pulls) => pulls.size > 1).length;
  const firstDeaths = new Set(deaths.map((d) => d.pullId)).size;
  const pageSize = 50;
  const rows = Math.min(pageSize, deaths.length);
  const list = '.deaths-toolbar .seg button:first-child';
  const repeat = '.deaths-toolbar .seg button:last-child';
  assert.equal(await page.locator(list).textContent(), 'Deaths ' + deaths.length);
  assert.equal(await page.locator(repeat).textContent(), 'Repeats ' + repeats);
  assert(repeats > 0, 'No repeated killing blows across pulls');
  result.deaths = { total: deaths.length, rows, firstDeaths, repeats };
  if (result.phone) await page.locator('.filter-open').click();
  result.icons.deaths = await checkIcons(page);
  // With 50+ first deaths the page stays full. Count only rows with a first-death order then.
  const row = firstDeaths >= pageSize ? '.death-row .dr-order strong' : '.death-row';
  assert.equal(await page.locator('.death-row').count(), rows);
  await measure(page, result, 'death rows', [row, await page.locator(row).count()], [row, Math.min(pageSize, firstDeaths)],
    '[aria-label="Increase cutoff"]', '[aria-label="Decrease cutoff"]');
  if (result.phone) await page.keyboard.press('Escape');

  await page.locator(repeat).click();
  result.icons.repeats = await checkIcons(page);
  await page.locator(list).click();
  await measure(page, result, 'death repeats', ['.death-row', rows, 'list'],
    ['.repeat-row', Math.min(pageSize, repeats), 'repeats'], repeat, list);
}

// Pull mode and Player mode build different rows. Toggle the busiest loaded mechanic
// on each board, since the hits on a single pull need not dominate across pulls.
async function benchmarkMechanic(page, result, name, marks) {
  assert(marks.length > 0, 'No loaded ' + name);
  const hits = new Map();
  for (const mark of marks) hits.set(mark.abilityId, (hits.get(mark.abilityId) ?? 0) + 1);
  const [ability, removed] = [...hits].sort((a, b) => b[1] - a[1])[0];
  const mechanic = `.dmg-toggle[data-ability-id="${ability}"]`;
  await page.locator(mechanic).scrollIntoViewIfNeeded();
  await measure(page, result, name, ['.tl-dmg', marks.length], ['.tl-dmg', marks.length - removed], mechanic);
  if (result.phone) await page.keyboard.press('Escape');
  return { ability, removed };
}

async function benchmarkAlignment(page, result, attended) {
  const row = '.tl-row .pull-num';
  const verifyPulls = async (expected) => assert.deepEqual(
    (await page.locator(row).allTextContents()).sort(), expected.map((p) => '#' + p.pullNumber).sort(),
    'Wrong pulls in Player mode',
  );
  await verifyPulls(attended);
  // Pick the first transition that narrows the board. Its first occurrence is enough even for
  // cycling encounters. Confirm the reached pulls and aligned phase lines before timing.
  const visits = (p) => p.phases.filter((ph) => ph.offsetMs > 0 && ph.offsetMs <= p.durationMs);
  for (const { id, name } of attended.flatMap(visits)) {
    const reached = attended.filter((p) => visits(p).some((ph) => ph.id === id));
    if (reached.length === attended.length) continue;
    const buttons = '.align-seg button';
    const labels = await page.locator(buttons).allTextContents();
    const index = labels.findIndex((label) => label === name || label === name + (id === 1 ? ' #2' : ' #1'));
    assert(index > 0, 'Missing phase ' + name);
    const phase = buttons + ':nth-child(' + (index + 1) + ')';
    const reset = buttons + ':first-child';
    await page.locator(phase).click();
    await verifyPulls(reached);
    const aligned = await page.locator(row).evaluateAll((numbers) => {
      const left = document.querySelector('.tl-phase-axis')?.style.left;
      return !!left && numbers.every((n) =>
        [...n.closest('.tl-row').querySelectorAll('.tl-phase')].some((ph) => ph.style.left === left));
    });
    assert(aligned, 'Phase markers do not line up with the axis');
    await page.locator(reset).click();
    result.damage.phase = { id, name, reached: reached.length };
    await measure(page, result, 'phase pulls', [row, attended.length], [row, reached.length], phase, reset);
    await verifyPulls(attended);
    break;
  }
}

async function run(page, result) {
  const { report, encounter, difficulty, phone } = result;
  const nav = page.locator('.ctx-tabs, .bottomnav');
  async function load(tab, endpoint) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => {
        const url = new URL(r.url());
        return url.pathname === `/api/reports/${report}/encounters/${encounter}/${endpoint}`
          && url.searchParams.get('difficulty') === difficulty;
      }, { timeout: 180_000 }),
      nav.getByRole('button', { name: tab }).click(),
    ]);
    assert(response.ok(), endpoint + ' HTTP ' + response.status());
    const data = await response.json();
    assert.equal(String(data.encounterID), encounter);
    return data;
  }
  await page.goto(`${opts.base}/${report}/encounter/${encounter}/${difficulty}`, { waitUntil: 'domcontentloaded' });
  result.dev = await page.locator('script[src*="@vite/client"]').count() > 0;
  assert(opts.smoke || !result.dev, 'Use the production build or --smoke');
  await page.locator('.timeline').waitFor({ timeout: 180_000 });
  await benchmarkDeaths(page, result, await load(/^Deaths$/, 'deaths'));

  const { pulls, mechanics } = await load(/^Damage( taken)?$/i, 'damage-taken');
  assert(pulls.length >= 30, 'Need at least 30 pulls');
  assert.equal(new Set(pulls.map((p) => p.pullId)).size, pulls.length, 'Duplicate pull IDs');
  await page.locator('.tl-dmg').first().waitFor();
  if (phone) await page.locator('.filter-open').click();
  const picker = await page.locator('.dmg-toggle').evaluateAll((buttons) =>
    buttons.map((b) => ({ id: Number(b.dataset.abilityId), selected: b.ariaPressed === 'true' })));
  const defaults = mechanics.filter((m) => m.marquee);
  assert.deepEqual(picker.map((b) => b.id), mechanics.map((m) => m.abilityId));
  assert.deepEqual(picker.filter((b) => b.selected).map((b) => b.id),
    (defaults.length ? defaults : mechanics.slice(0, 1)).map((m) => m.abilityId));
  const pullId = Number(await page.locator('.dmg-pullhead').getAttribute('data-pull-id'));
  const selected = pulls.find((p) => p.pullId === pullId);
  assert(selected, 'Selected pull missing from damage timeline');
  const marks = selected.players.flatMap((p) => p.marks);
  result.damage = { pulls: pulls.length, pullId, mechanics: picker.length, marks: marks.length };
  result.icons.damage = await checkIcons(page);
  Object.assign(result.damage, await benchmarkMechanic(page, result, 'damage marks', marks));

  const player = '.dmg-modeseg button:last-child';
  const pull = '.dmg-modeseg button:first-child';
  await page.locator(player).click();
  const actorId = Number(await page.locator('.dmg-playerhead').getAttribute('data-actor-id'));
  const attended = pulls.filter((p) => p.players.some((a) => a.actorId === actorId));
  const playerMarks = attended.flatMap((p) => p.players.find((a) => a.actorId === actorId).marks);
  Object.assign(result.damage, { actorId, attended: attended.length, playerMarks: playerMarks.length });
  assert(attended.length >= 30, `Player ${actorId} attended only ${attended.length} pulls, need at least 30`);
  assert.equal(await page.locator('.tl-row .pull-num').count(), attended.length);
  result.icons.player = await checkIcons(page);
  await measure(page, result, 'player/pull marks', ['.tl-dmg', playerMarks.length], ['.tl-dmg', marks.length], pull, player);
  if (phone) await page.locator('.filter-open').click();
  result.damage.playerFilter = await benchmarkMechanic(page, result, 'player damage marks', playerMarks);
  await benchmarkAlignment(page, result, attended);
}

mkdirSync(opts.out, { recursive: true });
const browser = await launch();
try {
  for (const [report, encounter] of opts.report ? [[opts.report, opts.encounter]] : reports) {
    for (const [device, viewport] of Object.entries(viewports)) {
      if (opts.viewport && opts.viewport !== device) continue;
      const phone = device === 'phone';
      const page = await browser.newPage({ viewport, isMobile: phone, hasTouch: phone, deviceScaleFactor: 1 });
      const result = {
        report, encounter, difficulty: opts.difficulty, phone, viewport, browser: browser.version(),
        base: opts.base, smoke: !!opts.smoke, interactions: [], icons: {}, errors: [],
      };
      const errors = result.errors;
      page.on('pageerror', (err) => errors.push(String(err)));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('response', (r) => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
      const failed = (r) => errors.push(r.failure().errorText + ' ' + r.url());
      page.on('requestfailed', failed);
      try {
        await run(page, result);
        await page.waitForLoadState('networkidle');
      } catch (error) {
        errors.push(error.stack);
      } finally {
        // Chromium can cancel pending requests when the benchmark itself closes the tab.
        page.off('requestfailed', failed);
        await page.close();
      }
      const overBudget = opts.smoke ? [] : result.interactions.filter((i) => i.p95 >= 100);
      result.overBudget = overBudget.map(({ name, p95 }) => ({ name, p95 }));
      for (const [view, icons] of Object.entries(result.icons)) {
        if (icons.pending) errors.push(view + ' pending icons: ' + icons.pending);
      }
      const file = join(opts.out, `${opts.label}-${report}-${encounter}-${opts.difficulty}-${device}${opts.smoke ? '-smoke' : ''}.json`);
      writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
      const broken = Object.values(result.icons).flatMap((i) => i.broken).length;
      console.log(file, { errors: errors.length, broken, deaths: result.deaths, damage: result.damage });
      console.table(result.interactions.map(({ ms, ...summary }) => summary));
      if (errors.length || broken || overBudget.length) {
        if (errors.length) console.error(errors.slice(0, 5));
        if (overBudget.length) console.error('Expected p95 <100 ms', result.overBudget);
        process.exitCode = 1;
      }
    }
  }
} finally {
  await browser.close();
}
