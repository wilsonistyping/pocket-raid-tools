/**
 * §11 hypothesis 2, second variant: hide a lane by collapsing a WRAPPER per lane per row, instead
 * of matching every marker.
 *
 * Why this is not the same measurement as `probe-css-hide.mjs`: a `display: none` subtree is not
 * styled or laid out at all, so grouping turns "restyle 4,443 markers" into "restyle ~150 wrappers".
 * The spec's hypothesis 2 assumed per-marker matching and measured 84ms p95 of pure browser cost,
 * which is too close to the 100ms budget to be worth a refactor. This probe asks whether the
 * grouped shape clears it with headroom before anyone writes the real thing.
 *
 * Both variants are measured here, back to back on the same page, so the comparison is not across
 * two runs on a noisy machine.
 *
 * Verification tooling, not feature code.
 *   node apps/web/scripts/probe-lane-groups.mjs
 */
import { createRequire } from 'node:module';

const require = createRequire(
  'C:/Users/wilso/AppData/Local/npm-cache/_npx/361ceb562f3b3235/node_modules/playwright/index.js',
);
const { chromium } = require('playwright');

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const BASE = arg('base', 'http://localhost:8787');
const N = Number(arg('n', '25'));
const SAMPLES = Number(arg('samples', '25'));
/** Lanes a Blood DK board actually offers; the filter keeps one and hides the rest. */
const LANES = 5;

const browser = await chromium.launch({
  executablePath:
    'C:/Users/wilso/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe',
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

await page.goto(`${BASE}/compare?dungeon=112521&class=DeathKnight&spec=Blood&metric=dps&n=${N}`, {
  waitUntil: 'domcontentloaded',
});
await page.waitForFunction(() => document.querySelectorAll('.tl-cast').length > 50, null, {
  timeout: 180_000,
});
await page.waitForTimeout(1500);

const out = await page.evaluate(
  async ({ samples, lanes }) => {
    const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
    const root = document.querySelector('.timeline');
    const stats = (times) => {
      const s = [...times].sort((a, b) => a - b);
      const q = (p) => +s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(1);
      return { p50: q(50), p95: q(95), max: +s[s.length - 1].toFixed(1), over100: s.filter((x) => x > 100).length };
    };
    const toggle = async (on, attr) => {
      const t0 = performance.now();
      if (on) root.setAttribute(attr, '');
      else root.removeAttribute(attr);
      void root.offsetHeight; // style + layout inside the measured window
      await raf(); // one painted frame (§8 paint-complete)
      return performance.now() - t0;
    };

    const style = document.createElement('style');
    style.textContent =
      '.timeline[data-bench-marker] .tl-cast.bench-off { display: none; }' +
      '.timeline[data-bench-group] .tl-lane-group.bench-off { display: none; }';
    document.head.appendChild(style);

    // ---- Variant A: match every marker (the spec's hypothesis 2 as written). ----
    const casts = [...document.querySelectorAll('.tl-cast')];
    casts.forEach((el, i) => i % lanes !== 0 && el.classList.add('bench-off'));
    const markerTimes = [];
    for (let i = 0; i < samples; i++) markerTimes.push(await toggle(i % 2 === 0, 'data-bench-marker'));
    root.removeAttribute('data-bench-marker');

    // ---- Variant B: one wrapper per lane per row; hide the wrapper, skip the subtree. ----
    // Rebuild each track's markers under `lanes` wrappers, preserving order and position. The
    // wrapper is inset:0 so the children's percentage offsets still resolve against the track.
    let groups = 0;
    for (const track of document.querySelectorAll('.tl-row:not(.tl-axis) .tl-track')) {
      const marks = [...track.querySelectorAll(':scope > .tl-cast')];
      if (!marks.length) continue;
      const buckets = [];
      for (let l = 0; l < lanes; l++) {
        const g = document.createElement('div');
        g.className = 'tl-lane-group';
        g.style.cssText = 'position:absolute;inset:0;';
        if (l !== 0) g.classList.add('bench-off');
        buckets.push(g);
        groups++;
      }
      marks.forEach((m, i) => {
        m.classList.remove('bench-off');
        buckets[i % lanes].appendChild(m);
      });
      buckets.forEach((g) => track.appendChild(g));
    }
    await raf();
    const groupTimes = [];
    for (let i = 0; i < samples; i++) groupTimes.push(await toggle(i % 2 === 0, 'data-bench-group'));
    root.removeAttribute('data-bench-group');

    // ---- Control: an attribute that matches no rule. Whatever this costs is the protocol's own
    // floor (rAF quantization plus a forced layout), not the cost of hiding anything. ----
    const controlTimes = [];
    for (let i = 0; i < samples; i++) controlTimes.push(await toggle(i % 2 === 0, 'data-bench-nothing'));
    root.removeAttribute('data-bench-nothing');

    return {
      control: stats(controlTimes),
      casts: casts.length,
      hidden: casts.length - Math.ceil(casts.length / lanes),
      groups,
      marker: stats(markerTimes),
      group: stats(groupTimes),
    };
  },
  { samples: SAMPLES, lanes: LANES },
);

console.log(`\n== lane-hide shape · n=${N} ==`);
console.log(`${out.hidden} of ${out.casts} markers hidden, ${LANES} lanes`);
console.log(`A per-marker  (${out.casts} elements restyled)  p50 ${out.marker.p50}  p95 ${out.marker.p95}  max ${out.marker.max}  over100 ${out.marker.over100}/${SAMPLES}`);
console.log(`B per-group   (${out.groups} elements restyled)  p50 ${out.group.p50}  p95 ${out.group.p95}  max ${out.group.max}  over100 ${out.group.over100}/${SAMPLES}`);
console.log(`C control     (matches nothing)              p50 ${out.control.p50}  p95 ${out.control.p95}  max ${out.control.max}  over100 ${out.control.over100}/${SAMPLES}`);

await browser.close();
