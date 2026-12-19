/**
 * Loaded raid analysis in production Chromium. Run against the server serving apps/web/dist.
 *   node apps/web/scripts/bench-raid-analysis.mjs --label=run1
 *   node apps/web/scripts/bench-raid-analysis.mjs --report=N7cnYhW649gw8x2T --encounter=3492 --difficulty=5 --viewport=phone
 *   node apps/web/scripts/bench-raid-analysis.mjs --base=http://localhost:5173 --smoke
 *
 * Like bench-raid, time DOM click through the rendered content change plus a following frame.
 * Includes frame scheduling, excludes input dispatch, initial requests and opening phone sheets.
 * Each direction has its own distribution. The interleaved control measures the frame floor.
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
async function measure(page, result, name, selector, before, after, apply, restore = apply) {
  assert(before > 0 && before !== after && after >= 0, name + ' needs a change in content');
  const onRequest = (req) => {
    if (/\/encounters\/\d+\/(?:deaths|damage-taken)/.test(req.url())) {
      result.errors.push('Unexpected fetch during ' + name + ': ' + req.url());
    }
  };
  page.on('request', onRequest);
  const data = await page.evaluate(async ({ samples, selector, before, after, apply, restore }) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const count = () => document.querySelectorAll(selector).length;
    async function time(button, expected) {
      const el = button && document.querySelector(button);
      if (button && (!el?.checkVisibility() || el.disabled)) throw new Error('Unavailable ' + button);
      const start = performance.now();
      if (el) el.click();
      else document.body.toggleAttribute('data-bench-control');
      await frame();
      while (count() !== expected) {
        if (performance.now() - start > 5000) {
          throw new Error(button + ' expected ' + expected + ' ' + selector + ', got ' + count());
        }
        await frame();
      }
      await frame();
      const elapsed = performance.now() - start;
      if (count() !== expected) throw new Error('Unstable result for ' + button);
      return +elapsed.toFixed(1);
    }
    const control = [], forward = [], reverse = [];
    if (count() !== before) throw new Error('Expected ' + before + ' ' + selector + ', got ' + count());
    for (let i = 0; i <= samples; i++) {
      const floor = await time(null, before);
      const on = await time(apply, after);
      const off = await time(restore, before);
      if (i > 0) { // First pair warms both directions.
        control.push(floor);
        forward.push(on);
        reverse.push(off);
      }
    }
    document.body.removeAttribute('data-bench-control');
    return { control, forward, reverse };
  }, { samples, selector, before, after, apply, restore });
  page.off('request', onRequest);
  result.interactions.push(
    stats(name + ' control', data.control),
    stats(name + ' ' + before + '→' + after, data.forward),
    stats(name + ' ' + after + '→' + before, data.reverse),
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
    return response.json();
  }
  await page.goto(`${opts.base}/${report}/encounter/${encounter}/${difficulty}`, { waitUntil: 'domcontentloaded' });
  result.dev = await page.locator('script[src*="@vite/client"]').count() > 0;
  assert(opts.smoke || !result.dev, 'Use the production build or --smoke');
  await page.locator('.timeline').waitFor({ timeout: 180_000 });
  const { deaths } = await load(/^Deaths$/, 'deaths');
  if (phone) await page.locator('.rail-chip').click();
  await page.locator('.roster-all').click();
  await page.locator('.death-row').first().waitFor();
  if (phone) await page.locator('.filter-open').click();
  const firstDeaths = new Set(deaths.map((d) => d.pullId)).size;
  result.deaths = { total: deaths.length, rows: await page.locator('.death-row').count(), firstDeaths };
  result.icons.deaths = await checkIcons(page);
  await measure(page, result, 'death rows', '.death-row', result.deaths.rows, firstDeaths,
    '[aria-label="Increase cutoff"]', '[aria-label="Decrease cutoff"]');
  if (phone) await page.keyboard.press('Escape');

  const { pulls } = await load(/^Damage( taken)?$/i, 'damage-taken');
  await page.locator('.tl-dmg').first().waitFor();
  if (phone) await page.locator('.filter-open').click();
  const marks = pulls[0].players.flatMap((p) => p.marks);
  const hits = new Map();
  for (const mark of marks) hits.set(mark.abilityId, (hits.get(mark.abilityId) ?? 0) + 1);
  const [ability, removed] = [...hits].sort((a, b) => b[1] - a[1])[0];
  const mechanic = `.dmg-toggle[data-ability-id="${ability}"]`;
  await page.locator(mechanic).scrollIntoViewIfNeeded();
  result.damage = { pulls: pulls.length, marks: marks.length, ability, removed };
  result.icons.damage = await checkIcons(page);
  await measure(page, result, 'damage marks', '.tl-dmg', marks.length, marks.length - removed, mechanic);
  if (phone) await page.keyboard.press('Escape');

  const player = '.dmg-modeseg button:last-child';
  const pull = '.dmg-modeseg button:first-child';
  await page.locator(player).click();
  assert.equal(await page.locator('.tl-row .pull-num').count(), pulls.length);
  const name = await page.locator('.dmg-playerhead span:last-child').last().textContent();
  const playerMarks = pulls.flatMap((p) => p.players.find((a) => a.name === name)?.marks ?? []).length;
  result.damage.playerMarks = playerMarks;
  result.icons.player = await checkIcons(page);
  await measure(page, result, 'player/pull marks', '.tl-dmg', playerMarks, marks.length, pull, player);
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
      page.on('requestfailed', (r) => errors.push(r.failure().errorText + ' ' + r.url()));
      try {
        await run(page, result);
      } catch (error) {
        errors.push(error.stack);
      } finally {
        await page.close();
      }
      const file = join(opts.out, `${opts.label}-${report}-${encounter}-${opts.difficulty}-${device}${opts.smoke ? '-smoke' : ''}.json`);
      writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
      const broken = Object.values(result.icons).flatMap((i) => i.broken).length;
      console.log(file, { errors: errors.length, broken, deaths: result.deaths, damage: result.damage });
      console.table(result.interactions.map(({ ms, ...summary }) => summary));
      if (errors.length || broken) {
        console.error(errors.slice(0, 5));
        process.exitCode = 1;
      }
    }
  }
} finally {
  await browser.close();
}
