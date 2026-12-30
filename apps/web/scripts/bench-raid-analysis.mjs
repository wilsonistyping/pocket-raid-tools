/**
 * Loaded raid analysis in production Chromium. Serve apps/web/dist and the API on the same origin.
 * Build with VITE_API_BASE empty when a local .env normally points to the development server.
 *   node apps/web/scripts/bench-raid-analysis.mjs --label=run1
 *   node apps/web/scripts/bench-raid-analysis.mjs --report=N7cnYhW649gw8x2T --encounter=3492 --difficulty=5 --viewport=phone
 *   node apps/web/scripts/bench-raid-analysis.mjs --base=http://localhost:5173 --smoke
 *
 * Like bench-raid, time DOM click through the rendered content change plus a following frame.
 * Includes frame scheduling, excludes input dispatch, initial requests and opening phone sheets.
 * Each direction has its own distribution. The interleaved control measures the frame floor.
 * Full runs require p95 below 100 ms. Smoke checks run concurrently for correctness only.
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
  assert.notDeepEqual([selector, before, from[3]], [nextSelector, after, to[3]], name + ' needs a change in content');
  const onRequest = (req) => {
    if (['fetch', 'xhr'].includes(req.resourceType())) {
      result.errors.push('Unexpected fetch during ' + name + ': ' + req.url());
    }
  };
  page.on('request', onRequest);
  const data = await page.evaluate(async ({ samples, from, to, apply, restore, phone }) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    async function time(button, [selector, expected, , { keys, text, header } = {}], [previous]) {
      // Picking a player or pull closes the phone rail. Let it reopen and paint before timing.
      if (phone && button && /^\.(roster-|pull-row)/.test(button)) {
        document.querySelector('.rail-chip').click();
        await frame();
        await frame();
      }
      const el = button && document.querySelector(button);
      if (button && (!el?.checkVisibility() || el.disabled)) throw new Error('Unavailable ' + button);
      const ready = () => {
        const matches = document.querySelectorAll(selector);
        return matches.length === expected && (previous === selector || !document.querySelector(previous))
          && (!header || document.querySelector(header))
          && (!text || matches[0].firstChild?.textContent === text)
          && (!keys || keys.every((key, i) => matches[i].dataset.deathKey === key));
      };
      const start = performance.now();
      if (el) el.click();
      else document.body.toggleAttribute('data-bench-control');
      await frame();
      while (!ready()) {
        if (performance.now() - start > 5000) {
          throw new Error(button + ' expected ' + expected + ' matching ' + selector + ', got ' + document.querySelectorAll(selector).length);
        }
        await frame();
      }
      await frame();
      const elapsed = performance.now() - start;
      if (!ready()) throw new Error('Unstable result for ' + button);
      return +elapsed.toFixed(1);
    }
    const control = [], forward = [], reverse = [];
    let icons;
    for (let i = 0; i <= samples; i++) {
      const floor = await time(null, from, to);
      const on = await time(apply, to, from);
      if (i === 0) icons = await window.checkBenchIcons();
      const off = await time(restore, from, to);
      if (i > 0) { // First pair warms both directions.
        control.push(floor);
        forward.push(on);
        reverse.push(off);
      }
    }
    document.body.removeAttribute('data-bench-control');
    return { control, forward, reverse, icons };
  }, { samples, from, to, apply, restore, phone: result.phone }).finally(() => page.off('request', onRequest));
  result.icons[name === 'death repeats' ? 'repeats' : name] = data.icons;
  result.interactions.push(
    stats(name + ' control', data.control),
    stats(name + ' ' + start + '→' + end, data.forward),
    stats(name + ' ' + end + '→' + start, data.reverse),
  );
}

function installIconCheck() {
  window.checkBenchIcons = async () => {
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
  };
}

const playerButton = (name) => `.roster-row[aria-label="${name}"]`;

async function benchmarkDeaths(page, result, { deaths, totalDeaths }, latestId) {
  if (totalDeaths != null) assert.equal(deaths.length, totalDeaths, 'Incomplete death list');
  if (result.phone) await page.locator('.rail-chip').click();
  const player = await page.locator('.roster-row.is-active .roster-name').textContent();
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
  deaths.sort((a, b) => b.pullNumber - a.pullNumber || a.offsetMs - b.offsetMs);
  const first = deaths.filter((d, i) => d.pullId !== deaths[i - 1]?.pullId);
  const latest = deaths.filter((d) => d.pullId === latestId);
  const noFault = deaths.filter((d) => d.preventability === 'no_fault');
  const personal = deaths.filter((d) => d.name === player);
  assert(personal.length, 'No deaths for the selected player');
  const pageSize = 50;
  const rows = Math.min(pageSize, deaths.length);
  const pageOf = (matches, label, empty = 'No deaths match these filters.') => {
    const keys = matches.slice(0, pageSize).map((d) => d.key);
    return keys.length ? ['.death-row', keys.length, label, { keys }] : ['.deaths-empty', 1, label, { text: empty }];
  };
  const all = pageOf(deaths);
  const list = '.deaths-toolbar .seg button:first-child';
  const repeat = '.deaths-toolbar .seg button:last-child';
  assert.equal(await page.locator(list).textContent(), 'Deaths ' + deaths.length);
  assert.equal(await page.locator(repeat).textContent(), 'Repeats ' + repeats);
  assert(repeats > 0, 'No repeated killing blows across pulls');
  result.deaths = { total: deaths.length, rows, firstDeaths: first.length, repeats,
    actorId: personal[0].actorId, personal: personal.length, latest: latest.length, noFault: noFault.length };
  result.icons.deaths = await page.evaluate(() => window.checkBenchIcons());
  await measure(page, result, 'death player', all, pageOf(personal), playerButton(player), '.roster-all');
  if (result.phone) await page.locator('.filter-open').click();
  await measure(page, result, 'death rows', all, pageOf(first),
    '[aria-label="Increase cutoff"]', '[aria-label="Decrease cutoff"]');
  await measure(page, result, 'death scope', pageOf(deaths, 'all'), pageOf(noFault, 'no-fault'),
    '.deaths-filters .seg button:nth-child(2)', '.deaths-filters .seg button:first-child');
  await page.locator('.deaths-filters .iconselect-trigger').click();
  const option = '.deaths-filters .iconselect-menu li:nth-child(2) button';
  const label = await page.locator(option + ' .iconselect-label').textContent();
  const blow = deaths.find(({ killingBlow: kb }) => kb && (label === kb.abilityName || label === kb.abilityName + ' #' + kb.abilityId));
  assert(blow, 'Missing killing blow ' + label);
  const ability = blow.killingBlow.abilityId;
  const killed = deaths.filter((d) => d.killingBlow?.abilityId === ability);
  Object.assign(result.deaths, { ability, killed: killed.length });
  await measure(page, result, 'killing blow', pageOf(deaths, 'all'), pageOf(killed, ability), option);
  await page.locator('.deaths-filters .iconselect-trigger').click();
  if (result.phone) await page.keyboard.press('Escape');

  await measure(page, result, 'latest pull', pageOf(deaths, 'all'), pageOf(latest, 'latest', 'No matching deaths on the latest pull.'),
    '.deaths-toolbar .seg button:nth-child(2)', list);
  assert(deaths.length > pageSize, 'Need multiple pages of deaths');
  await measure(page, result, 'death page', pageOf(deaths, 1), pageOf(deaths.slice(pageSize), 2),
    '.deaths-pages [aria-label="Next page"]', '.deaths-pages [aria-label="Previous page"]');
  await measure(page, result, 'death repeats', pageOf(deaths, 'list'),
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

async function benchmarkInspector(page, result, selected) {
  const mark = await page.locator('.tl-dmg').first().evaluate((button) => ({
    actorId: Number(button.closest('.tl-row').querySelector('.tl-label').dataset.jumpId),
    label: button.ariaLabel,
  }));
  const player = selected.players.find((p) => p.actorId === mark.actorId);
  const hit = player.marks[0];
  assert(mark.label.startsWith(hit.abilityName + ', ') && mark.label.includes(', ' + hit.amount + ' taken'));
  // Verify the local inspector before timing. The external tooltip may be blocked.
  await page.locator('.tl-dmg').first().evaluate((button) => button.click());
  const sheet = page.locator('.sheet--damage');
  const link = sheet.getByRole('link', { name: /Wowhead/ });
  await link.waitFor({ timeout: 5000 });
  assert.equal(await link.getAttribute('href'), `https://www.wowhead.com/spell=${hit.abilityId}`);
  assert.equal(await sheet.locator('.damage-identity strong').textContent(), hit.abilityName);
  const close = '.sheet--damage [aria-label="Close"]';
  await page.locator(close).click();
  const stats = '.sheet--damage .damage-stats dd:first-of-type';
  const text = hit.amount.toLocaleString('en-US');
  await measure(page, result, 'damage inspector', [stats, 0, 'closed'], [stats, 1, 'open', { text }], '.tl-dmg', close);
}

// Pick a busy alternative with a distinct number of marks, so the old board cannot pass.
async function benchmarkSelection(page, result, mode, current, others) {
  const alternate = others.filter((choice) => choice.count > 0 && choice.count !== current.count)
    .sort((a, b) => b.count - a.count)[0];
  assert(alternate, 'No distinct damage ' + mode);
  const button = (p) => mode === 'pull' ? `.pull-row[title="${p.label}"]` : playerButton(p.name);
  const board = (p) => {
    const attr = mode === 'pull' ? 'data-pull-id' : 'data-actor-id';
    return ['.tl-dmg', p.count, p.count, { header: `.dmg-${mode}head[${attr}="${p.id}"]` }];
  };
  await measure(page, result, 'damage ' + mode, board(current), board(alternate),
    button(alternate), button(current));
  return { id: alternate.id, marks: alternate.count };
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
    assert.equal(new URL(response.url()).origin, result.apiOrigin, 'Analysis and report APIs must use the same origin');
    assert(response.ok(), endpoint + ' HTTP ' + response.status());
    const data = await response.json();
    assert.equal(String(data.encounterID), encounter);
    return data;
  }
  await page.addInitScript(installIconCheck);
  const [meta] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === `/api/reports/${report}`, { timeout: 180_000 }),
    page.goto(`${opts.base}/${report}/encounter/${encounter}/${difficulty}`, { waitUntil: 'domcontentloaded' }),
  ]);
  result.apiOrigin = new URL(meta.url()).origin;
  result.bundle = await page.locator('script[type="module"][src]').last().getAttribute('src');
  assert(opts.smoke || result.apiOrigin === new URL(opts.base).origin,
    'Production verification needs a same-origin API. Build with VITE_API_BASE empty.');
  const group = (await meta.json()).encounters.find((g) =>
    String(g.encounterID) === encounter && String(g.difficulty) === difficulty);
  result.dev = await page.locator('script[src*="@vite/client"]').count() > 0;
  assert(opts.smoke || !result.dev, 'Use the production build or --smoke');
  await page.locator('.timeline').waitFor({ timeout: 180_000 });
  await benchmarkDeaths(page, result, await load(/^Deaths$/, 'deaths'), group.pulls.at(-1).id);

  const { mechanics } = await load(/^Damage( taken)?$/i, 'damage-taken');
  // Damage opens with only the pull on screen. By player reads the rest, so do that before timing.
  await page.locator('.tl-dmg').first().waitFor();
  const player = '.dmg-modeseg button:last-child';
  const pull = '.dmg-modeseg button:first-child';
  const [everyPull] = await Promise.all([
    page.waitForResponse((r) => r.ok() && /\/damage-taken\?.*abilities=/.test(r.url()) && !r.url().includes('forPull')),
    page.locator(player).click(),
  ]);
  const { pulls } = await everyPull.json();
  await page.getByText('Loading damage…').waitFor({ state: 'detached' });
  await page.locator(pull).click();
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
  result.icons.damage = await page.evaluate(() => window.checkBenchIcons());
  Object.assign(result.damage, await benchmarkMechanic(page, result, 'damage marks', marks));
  const pullChoices = pulls.map((p) => ({
    id: p.pullId, label: p.label, count: p.players.reduce((n, a) => n + a.marks.length, 0),
  }));
  result.damage.otherPull = await benchmarkSelection(page, result, 'pull',
    pullChoices.find((p) => p.id === pullId), pullChoices);
  await benchmarkInspector(page, result, selected);

  await page.locator(player).click();
  const actorId = Number(await page.locator('.dmg-playerhead').getAttribute('data-actor-id'));
  const attended = pulls.filter((p) => p.players.some((a) => a.actorId === actorId));
  const playerMarks = attended.flatMap((p) => p.players.find((a) => a.actorId === actorId).marks);
  Object.assign(result.damage, { actorId, attended: attended.length, playerMarks: playerMarks.length });
  assert(attended.length >= 30, `Player ${actorId} attended only ${attended.length} pulls, need at least 30`);
  assert.equal(await page.locator('.tl-row .pull-num').count(), attended.length);
  result.icons.player = await page.evaluate(() => window.checkBenchIcons());
  await measure(page, result, 'player/pull marks', ['.tl-dmg', playerMarks.length], ['.tl-dmg', marks.length], pull, player);
  const players = new Map();
  for (const p of pulls) for (const a of p.players) {
    if (!players.has(a.actorId)) players.set(a.actorId, { id: a.actorId, name: a.name, count: 0 });
    players.get(a.actorId).count += a.marks.length;
  }
  result.damage.otherPlayer = await benchmarkSelection(page, result, 'player',
    players.get(actorId), [...players.values()]);
  if (phone) await page.locator('.filter-open').click();
  result.damage.playerFilter = await benchmarkMechanic(page, result, 'player damage marks', playerMarks);
  await benchmarkAlignment(page, result, attended);
}

// Full samples need uncontended frames. Smoke mode has no latency gate and each page
// gets its own browser context, report state and output file.
async function eachCase(cases, check) {
  if (opts.smoke) return Promise.all(cases.map(check));
  for (const item of cases) await check(item);
}

mkdirSync(opts.out, { recursive: true });
const browser = await launch();
try {
  const selected = opts.report ? [[opts.report, opts.encounter]] : reports;
  await eachCase(selected, async ([report, encounter]) => {
    await eachCase(Object.entries(viewports), async ([device, viewport]) => {
      if (opts.viewport && opts.viewport !== device) return;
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
        if (icons.fallbacks) errors.push(view + ' fallback icons: ' + icons.fallbacks);
        if (icons.broken.length) errors.push(view + ' broken icons: ' + icons.broken.length);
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
    });
  });
} finally {
  await browser.close();
}
