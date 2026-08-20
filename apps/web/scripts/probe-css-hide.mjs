/**
 * §11 hypothesis 2, measured in isolation: what does the BROWSER charge to hide ~3,400 cast markers
 * with CSS, with React removed from the picture entirely?
 *
 * The spec is explicit that CSS hiding "may not beat reconciliation, and layout/paint could
 * dominate", so this is the go/no-go probe before refactoring a shared component. It marks a
 * realistic share of `.tl-cast` nodes, then toggles one attribute on the timeline root and times
 * style + layout + a painted frame.
 *
 * Verification tooling, not feature code.
 *   node apps/web/scripts/probe-css-hide.mjs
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
/** Share of markers a real lane filter removes; measured at ~78% on the Blood DK board. */
const HIDE_SHARE = Number(arg('share', '0.78'));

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
  async ({ samples, hideShare }) => {
    const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
    const root = document.querySelector('.timeline');
    const casts = [...document.querySelectorAll('.tl-cast')];

    // One rule, one attribute: the shape a CSS lane filter would actually take.
    const style = document.createElement('style');
    style.textContent = '.timeline[data-bench-hide] .tl-cast.bench-off { display: none; }';
    document.head.appendChild(style);
    // Deterministic spread rather than a contiguous block, so hidden nodes are interleaved with
    // visible ones exactly as a lane filter leaves them.
    const step = Math.max(2, Math.round(1 / (1 - hideShare)));
    let marked = 0;
    casts.forEach((el, i) => {
      if (i % step !== 0) {
        el.classList.add('bench-off');
        marked++;
      }
    });

    const times = [];
    for (let i = 0; i < samples; i++) {
      const on = i % 2 === 0;
      const t0 = performance.now();
      if (on) root.setAttribute('data-bench-hide', '');
      else root.removeAttribute('data-bench-hide');
      void root.offsetHeight; // force style recalc + layout inside the measured window
      await raf(); // and one painted frame, matching the §8 paint-complete protocol
      times.push(performance.now() - t0);
    }
    root.removeAttribute('data-bench-hide');
    return { total: casts.length, hidden: marked, times };
  },
  { samples: SAMPLES, hideShare: HIDE_SHARE },
);

const s = [...out.times].sort((a, b) => a - b);
const p = (q) => +s[Math.min(s.length - 1, Math.ceil((q / 100) * s.length) - 1)].toFixed(1);
console.log(`\n== css-hide probe · n=${N} ==`);
console.log(`${out.hidden} of ${out.total} .tl-cast hidden by one attribute toggle`);
console.log(`p50 ${p(50)}ms  p95 ${p(95)}ms  max ${+s[s.length - 1].toFixed(1)}ms  over100 ${s.filter((x) => x > 100).length}/${s.length}`);

await browser.close();
