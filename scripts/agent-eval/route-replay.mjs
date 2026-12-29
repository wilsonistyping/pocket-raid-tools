import assert from 'node:assert/strict';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCases, root, text } from './lab.mjs';

const tasks = await loadCases();
const verdict = id => JSON.parse(tasks.find(t => t.id === id).good.answer);
const before = verdict('browser-back');
const desktop = verdict('phone-compare');
const drills = [
  ['834b3a7', 1, before],
  ['02be299', 3, desktop],
  ['ff00ec2', 4, { ...desktop, phoneClear: true }],
];

function mutate(source, key) {
  const push = "window.history.pushState(null, '', wanted)";
  const restore = 'setCompareRoute(parseCompareRoute(window.location.search));';
  const open = 'openCompare(compareRoute ?? {})';
  const overwrite = (target, last, change, count = 2) => {
    assert.equal(source.split(target).length - 1, count, key);
    const at = last ? source.lastIndexOf(target) : source.indexOf(target);
    return source.slice(0, at) + change + source.slice(at + target.length);
  };
  switch (key) {
    case 'control': return source;
    case 'replaceEntry': return overwrite(push, false, push.replace('pushState', 'replaceState'), 1);
    case 'losePin': return overwrite(restore, true,
      'setCompareRoute({ ...parseCompareRoute(window.location.search), pin: undefined });');
    case 'refetchBoard': return overwrite(restore, true,
      'void api.mplusCompare({dungeon:10658,className:"DemonHunter",specName:"Havoc",metric:"dps",n:10});' + restore);
    case 'desktopClear': case 'phoneClear': return overwrite(open, key === 'phoneClear', 'openCompare()');
    default: throw new Error(key);
  }
}

const symptoms = {
  replaceEntry: [/real browser Back/, /WCL ranking order|back 0: expected/],
  losePin: [/restores the board/, /row-MINE0000:9:4/],
  refetchBoard: [/restores the board/, /board: 2/],
  desktopClear: [/Compare nav reopens/, /WCL ranking order/],
  phoneClear: [/tap Keystone Compare/, /WCL ranking order/],
};

// The historical suite creates a fresh jsdom with one history entry. Give Back an
// earlier page so a broken replaceState navigates there and cannot hang on popstate.
const history = `
import { appendFileSync } from 'node:fs';
window.history.replaceState(null, '', '/earlier');
window.history.pushState(null, '', '/');
window.addEventListener('popstate', () => appendFileSync('visited.log', window.location.pathname + '\\n'));
`;
for (const [ref, count, expected] of drills) {
  const dir = mkdtempSync(join(tmpdir(), 'prt-compare-'));
  try {
    const env = { ...process.env, CI: 'true', COREPACK_ENABLE_NETWORK: '0', npm_config_offline: 'true' };
    const opts = { cwd: dir, env, windowsHide: true, timeout: 120_000, encoding: 'utf8' };
    const archive = join(dir, 'snapshot.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', archive, ref, 'apps/web', 'packages/core',
      'apps/server/package.json', 'tsconfig.base.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json'],
    { ...opts, cwd: root });
    execFileSync('tar', ['-xf', archive], opts);
    execSync('pnpm install --offline --frozen-lockfile --ignore-scripts', opts);
    const cwd = join(dir, 'apps/web');
    const app = join(cwd, 'src/App.tsx');
    const original = text(app);
    appendFileSync(join(cwd, 'test/setup.ts'), history);
    for (const [key, caught] of Object.entries({ control: false, ...expected })) {
      const label = ref + ' ' + key;
      writeFileSync(app, mutate(original, key));
      writeFileSync(join(cwd, 'visited.log'), '');
      const focus = key === 'replaceEntry' && count > 1;
      const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'test/App.compareDrill',
        '--maxWorkers=1', '--reporter=json', '--testTimeout=15000', ...(focus ? ['-t', 'real browser Back'] : [])],
      { ...opts, cwd });
      if (result.error) throw result.error;
      assert.match(result.stdout, /^\s*\{/, result.stderr.slice(-1000));
      const report = JSON.parse(result.stdout);
      const ran = report.testResults.flatMap(s => s.assertionResults).filter(a => a.status !== 'pending' && a.status !== 'skipped');
      assert.equal(ran.length, focus ? 1 : count, label);
      const failures = ran.filter(a => a.status === 'failed');
      assert.equal(failures.length, Number(caught), label + ' ' + failures[0]?.failureMessages[0]?.slice(0, 200));
      assert.equal(report.numPassedTests, ran.length - failures.length, label);
      assert.equal(result.status, Number(caught), label);
      if (caught) {
        const [title, message] = symptoms[key];
        assert.match(failures[0].title, title, label);
        assert.match(failures[0].failureMessages[0].split('\n')[0], message, label);
      }
      if (key === 'replaceEntry' || key === 'control') {
        const back = readFileSync(join(cwd, 'visited.log'), 'utf8').split('\n')[0];
        assert.equal(back, caught ? '/earlier' : '/compare', label);
      }
      console.log(label, key === 'control' ? 'passed' : caught ? 'caught' : 'missed');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
