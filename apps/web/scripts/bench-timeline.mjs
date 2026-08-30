/**
 * Interaction-latency benchmark for the shared `Timeline` (docs/SPEC-MPLUS-COMPARE.md §8, §11).
 *
 * Verification tooling, not feature code. It exists because §11 forbids assuming a fix: every
 * hypothesis has to be measured against the SAME paint-complete protocol that produced the recorded
 * baseline, or the numbers are not comparable.
 *
 * Protocol (§8, reproduced exactly):
 * - Latency = click -> the change is ACTUALLY PAINTED, not an early cosmetic paint. Segment focus
 *   waits for `--tl-zoom` to change AND a following frame; lane waits for the rendered `.tl-cast`
 *   count to change AND a following frame. rAF-quantized, so the protocol itself can add ~2 frames.
 * - 25 samples per interaction per run, production build, served same-origin by the Node server,
 *   viewport 1280x900 at deviceScaleFactor 1.
 *
 * Also records DOM node counts and Chrome's cumulative style/layout timers, because §11 asks
 * specifically for style/recalc + layout + paint cost rather than React commit time alone.
 *
 * Usage:
 *   node apps/web/scripts/bench-timeline.mjs --label=baseline --n=25
 *   node apps/web/scripts/bench-timeline.mjs --label=baseline --surface=raid --report=<code>
 *
 * Requires the server running with a production `apps/web/dist` that has the M+ gate open.
 */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';

const require = createRequire(
  'C:/Users/wilso/AppData/Local/npm-cache/_npx/361ceb562f3b3235/node_modules/playwright/index.js',
);
const { chromium } = require('playwright');

const CHROME =
  'C:/Users/wilso/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe';

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};

const BASE = arg('base', 'http://localhost:8787');
const LABEL = arg('label', 'run');
const SURFACE = arg('surface', 'compare'); // compare | raid
const N = Number(arg('n', '25'));
const SAMPLES = Number(arg('samples', '25'));
const DUNGEON = arg('dungeon', '112521'); // Ruby Life Pools
const CLASS = arg('class', 'DeathKnight');
const SPEC = arg('spec', 'Blood');
const REPORT = arg('report', 'QxhvCpGFWrPL64Rg');
const ENCOUNTER = arg('encounter', '3429'); // The Coiled Altar: 4 pulls, the densest raid board
const OUT = arg('out', 'data/bench');

/** p-th percentile, nearest-rank on the sorted sample, matching how the §8 figures were produced. */
function pct(sorted, p) {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[i];
}

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  return {
    n: s.length,
    p50: +pct(s, 50).toFixed(1),
    p95: +pct(s, 95).toFixed(1),
    max: +s[s.length - 1].toFixed(1),
    over100: s.filter((x) => x > 100).length,
  };
}

/**
 * Everything below runs IN THE PAGE. It is one string because the whole point is that the clock
 * starts and stops inside the same frame loop as the interaction; measuring from Node would add
 * CDP round-trips to every sample.
 */
const IN_PAGE = {
  /** rAF-poll until `cond()` is true, then one more frame, so the change is painted, not merely committed. */
  helpers: () => {
    window.__bench = {
      raf: () => new Promise((r) => requestAnimationFrame(() => r())),
      async until(cond, timeoutMs = 5000) {
        const t0 = performance.now();
        while (!cond()) {
          if (performance.now() - t0 > timeoutMs) throw new Error('bench: condition never became true');
          await window.__bench.raf();
        }
      },
      counts() {
        return {
          dom: document.getElementsByTagName('*').length,
          cast: document.querySelectorAll('.tl-cast').length,
          grid: document.querySelectorAll('.tl-grid').length,
          row: document.querySelectorAll('.tl-row').length,
        };
      },
      zoom() {
        const el = document.querySelector('.timeline');
        return el ? getComputedStyle(el).getPropertyValue('--tl-zoom').trim() : '';
      },
    };
  },
};

/**
 * One timed click, then an OPTIONAL untimed click to restore the starting state.
 *
 * The reset matters. A toggle measured by alternating on/off averages two different workloads:
 * focusing a segment takes `.tl-grid` from ~425 to ~3,350 while releasing it does the reverse, and
 * a mixed sample reports neither. Each direction is measured on its own and reported on its own.
 */
async function measure(page, { name, clickSel, clickIndex, readState, samples, resetIndex }) {
  const out = [];
  for (let i = 0; i < samples; i++) {
    const ms = await page.evaluate(
      async ({ clickSel, clickIndex, readState }) => {
        const b = window.__bench;
        const state = () => new Function(`return (${readState})()`)();
        const el = document.querySelectorAll(clickSel)[clickIndex];
        if (!el) throw new Error(`bench: no element at ${clickSel}[${clickIndex}]`);
        const before = state();
        const t0 = performance.now();
        el.click();
        await b.until(() => state() !== before);
        await b.raf();
        return performance.now() - t0;
      },
      { clickSel, clickIndex: clickIndex(i), readState },
    );
    out.push(ms);
    if (resetIndex != null) {
      // Untimed: put the page back so the next sample measures the same direction again.
      await page.evaluate(
        async ({ clickSel, resetIndex, readState }) => {
          const b = window.__bench;
          const state = () => new Function(`return (${readState})()`)();
          const before = state();
          document.querySelectorAll(clickSel)[resetIndex]?.click();
          await b.until(() => state() !== before);
          await b.raf();
        },
        { clickSel, resetIndex: resetIndex(i), readState },
      );
    }
  }
  return { name, samples: out.map((x) => +x.toFixed(1)), ...stats(out) };
}

/** Chrome's cumulative style/layout/script timers, differenced across one measurement pass. */
function chromeDelta(before, after) {
  const d = (k) => +((after[k] - before[k]) * 1000).toFixed(1);
  return {
    recalcStyleMs: d('RecalcStyleDuration'),
    layoutMs: d('LayoutDuration'),
    scriptMs: d('ScriptDuration'),
    taskMs: d('TaskDuration'),
  };
}

/** Run one interaction and attach its Chrome timer deltas. */
async function timed(page, perfNow, spec) {
  const before = await perfNow();
  const res = await measure(page, spec);
  res.chrome = chromeDelta(before, await perfNow());
  return res;
}

const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
});
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
const perfNow = async () => {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
};

const url =
  SURFACE === 'compare'
    ? `${BASE}/compare?dungeon=${DUNGEON}&class=${CLASS}&spec=${SPEC}&metric=dps&n=${N}`
    : `${BASE}/report/${REPORT}/encounter/${ENCOUNTER}`;

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.addInitScript(IN_PAGE.helpers);
await page.evaluate(IN_PAGE.helpers);

// The board fetches upstream; wait for real rows rather than a fixed sleep.
await page.waitForFunction(() => document.querySelectorAll('.tl-cast').length > 50, null, {
  timeout: 180_000,
});
await page.waitForTimeout(1500);

const counts = await page.evaluate(() => window.__bench.counts());
const result = { label: LABEL, surface: SURFACE, n: N, url, counts, interactions: [], errors };

const CASTS = '() => document.querySelectorAll(".tl-cast").length';
const ZOOM = '() => getComputedStyle(document.querySelector(".timeline")).getPropertyValue("--tl-zoom")';

// ---- Lane filter. Both directions reconcile the full cast set, so they are one symmetric pass. ----
const laneCount = await page.locator('.compare-lanes button').count();
if (laneCount >= 2) {
  result.interactions.push(
    await timed(page, perfNow, {
      name: 'lane',
      clickSel: '.compare-lanes button',
      clickIndex: (i) => (i % 2 === 0 ? 1 : 0), // lane, All, lane, All…
      readState: CASTS,
      samples: SAMPLES,
    }),
  );
}

// ---- Segment focus: expand a run's pull list, then toggle one segment on and off. ----
// Compare focuses from `.compare-focus-seg` (a run's own pull), not from an axis band: the board's
// rows are different runs, so there is no shared axis to click.
const runToggle = page.locator('.compare-focus-run-toggle').first();
if (await runToggle.count()) {
  await runToggle.click();
  await page.waitForTimeout(300);
}
const segSel = SURFACE === 'compare' ? '.compare-focus-seg' : '.tl-band-axis';
const bandCount = await page.locator(segSel).count();
if (bandCount >= 1) {
  // focus-on is the expensive direction (gridlines explode); focus-off is the cheap one. Measure
  // both, because the recorded §8 figure does not say which it sampled and they differ by ~3x.
  result.interactions.push(
    await timed(page, perfNow, {
      name: 'focus-on',
      clickSel: segSel,
      clickIndex: () => 1,
      resetIndex: () => 1, // click the same segment again to release, untimed
      readState: ZOOM,
      samples: SAMPLES,
    }),
  );
  // Enter the focused state once, then measure only releases, re-entering untimed each round.
  result.countsFocused = await page.evaluate(async (sel) => {
    document.querySelectorAll(sel)[1]?.click();
    await window.__bench.raf();
    await window.__bench.raf();
    return window.__bench.counts();
  }, segSel);
  result.interactions.push(
    await timed(page, perfNow, {
      name: 'focus-off',
      clickSel: segSel,
      clickIndex: () => 1,
      resetIndex: () => 1,
      readState: ZOOM,
      samples: SAMPLES,
    }),
  );
}

mkdirSync(OUT, { recursive: true });
const file = `${OUT}/${LABEL}-${SURFACE}-n${N}.json`;
writeFileSync(file, JSON.stringify(result, null, 2));

console.log(`\n== ${LABEL} · ${SURFACE} n=${N} ==`);
console.log(`DOM ${counts.dom}  .tl-cast ${counts.cast}  .tl-grid ${counts.grid}  rows ${counts.row}`);
if (result.countsFocused) {
  console.log(
    `focused: DOM ${result.countsFocused.dom}  .tl-cast ${result.countsFocused.cast}  .tl-grid ${result.countsFocused.grid}`,
  );
}
for (const i of result.interactions) {
  console.log(
    `${i.name.padEnd(6)} p50 ${String(i.p50).padStart(6)}  p95 ${String(i.p95).padStart(6)}  max ${String(i.max).padStart(6)}  over100 ${i.over100}/${i.n}` +
      (i.chrome ? `   [style ${i.chrome.recalcStyleMs}ms layout ${i.chrome.layoutMs}ms script ${i.chrome.scriptMs}ms]` : ''),
  );
}
if (errors.length) console.log('console errors:', errors.slice(0, 5));
console.log(`-> ${file}`);

await browser.close();
