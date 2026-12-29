/**
 * Interaction-latency benchmark for the RAID timeline, the surface the app actually ships.
 *
 * Same paint-complete protocol as `bench-timeline.mjs` (click -> the change is painted, not merely
 * committed) and the same 17ms control arm, so the two are directly comparable. It exists because
 * every earlier figure was taken on the Keystone Compare board, which is shelved: a workload we do
 * not ship is not evidence about one we do.
 *
 * Interactions, both of which unmount and remount markers the way a filter does:
 *  - `lane`    toggle a whole category off and on from the kit strip (the bulk filter)
 *  - `ability` toggle a single ability off and on (the narrow filter)
 *  - `control` toggle an attribute matching no rule, to expose the protocol's own floor
 *
 * Verification tooling, not feature code.
 *   node apps/web/scripts/bench-raid.mjs --report=<code> --encounter=<id> --section=byPull
 */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';

const require = createRequire(
  'C:/Users/wilso/AppData/Local/npm-cache/_npx/361ceb562f3b3235/node_modules/playwright/index.js',
);
const { chromium } = require('playwright');

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const BASE = arg('base', 'http://localhost:8787');
const REPORT = arg('report', 'QxhvCpGFWrPL64Rg');
const ENCOUNTER = arg('encounter', '3429');
const SECTION = arg('section', 'byPull'); // byPull = every player on one board, the widest raid view
const SAMPLES = Number(arg('samples', '25'));
const LABEL = arg('label', 'raid');
const OUT = arg('out', 'data/bench');

const stats = (times) => {
  const s = [...times].sort((a, b) => a - b);
  const q = (p) => +s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(1);
  return { n: s.length, p50: q(50), p95: q(95), max: +s[s.length - 1].toFixed(1), over100: s.filter((x) => x > 100).length };
};

const browser = await chromium.launch({
  executablePath:
    'C:/Users/wilso/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(`${BASE}/${REPORT}/encounter/${ENCOUNTER}`, { waitUntil: 'domcontentloaded' });
// A streamed preview can already have casts. Wait for the complete roster before selecting a pull.
await page.waitForFunction(() => {
  const error = document.querySelector('.banner.error');
  if (error) throw new Error(error.firstChild?.textContent ?? 'Timeline failed to load');
  return !document.querySelector('.tl-progress') && document.querySelectorAll('.tl-cast').length > 10;
}, null, { timeout: 180_000 });

// byPull puts every player on one board: the most rows and the most markers a raid page ever shows.
if (SECTION === 'byPull') {
  await page.locator('.ctx-tabs').getByRole('button', { name: 'Pull', exact: true }).click();
  await page.locator('.bypull-head').waitFor();
}
// Keep image loading and the initial paint outside the timed samples.
await page.waitForFunction(() => document.querySelector('.tl-cast')
  && [...document.querySelectorAll('.tl-cast-art')].every((img) => img.complete));
await page.evaluate(async () => {
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
});

const counts = await page.evaluate(() => ({
  dom: document.getElementsByTagName('*').length,
  cast: document.querySelectorAll('.tl-cast').length,
  row: document.querySelectorAll('.tl-row').length,
  laneHeads: document.querySelectorAll('.ph-inline-head, .ph-classgroup-label').length,
  abilities: document.querySelectorAll('.ph-ability').length,
}));

/** One timed click plus an untimed click back, so every sample measures the same direction. */
async function measure(name, sel, index) {
  const times = await page.evaluate(
    async ({ sel, index, samples }) => {
      const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
      const state = () => document.querySelectorAll('.tl-cast').length;
      const out = [];
      for (let i = 0; i < samples; i++) {
        const el = document.querySelectorAll(sel)[index];
        if (!el) throw new Error(`no element at ${sel}[${index}]`);
        let before = state();
        const t0 = performance.now();
        el.click();
        const t0deadline = performance.now() + 5000;
        while (state() === before) {
          if (performance.now() > t0deadline) throw new Error('no change');
          await raf();
        }
        await raf();
        out.push(performance.now() - t0);
        // Untimed restore.
        before = state();
        document.querySelectorAll(sel)[index]?.click();
        const t1deadline = performance.now() + 5000;
        while (state() === before) {
          if (performance.now() > t1deadline) break;
          await raf();
        }
        await raf();
      }
      return out;
    },
    { sel, index, samples: SAMPLES },
  );
  return { name, ...stats(times) };
}

const control = await page.evaluate(async ({ samples }) => {
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const root = document.querySelector('.timeline');
  const out = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    if (i % 2 === 0) root.setAttribute('data-bench-nothing', '');
    else root.removeAttribute('data-bench-nothing');
    void root.offsetHeight;
    await raf();
    out.push(performance.now() - t0);
  }
  root.removeAttribute('data-bench-nothing');
  return out;
}, { samples: SAMPLES });

const interactions = [{ name: 'control', ...stats(control) }];
if (counts.laneHeads > 0) interactions.push(await measure('lane', '.ph-inline-head, .ph-classgroup-label', 0));
if (counts.abilities > 0) interactions.push(await measure('ability', '.ph-ability', 0));

mkdirSync(OUT, { recursive: true });
const file = `${OUT}/${LABEL}-${SECTION}-${ENCOUNTER}.json`;
writeFileSync(file, JSON.stringify({ label: LABEL, section: SECTION, counts, interactions, errors }, null, 2));

console.log(`\n== ${LABEL} · ${SECTION} · encounter ${ENCOUNTER} ==`);
console.log(`DOM ${counts.dom}  .tl-cast ${counts.cast}  rows ${counts.row}  laneHeads ${counts.laneHeads}  abilityIcons ${counts.abilities}`);
for (const i of interactions) {
  console.log(`${i.name.padEnd(8)} p50 ${String(i.p50).padStart(6)}  p95 ${String(i.p95).padStart(6)}  max ${String(i.max).padStart(6)}  over100 ${i.over100}/${i.n}`);
}
if (errors.length) console.log('console errors:', errors.slice(0, 5));
console.log(`-> ${file}`);
await browser.close();
