import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

// Packages are bundled into the server. If one can't be, add --external:<name> to the build script.
const root = fileURLToPath(new URL('..', import.meta.url));
// env.ts finds the repo root from the bundle's folder, so this copy sits beside the real one.
const bundle = 'dist/built-server-test.js';
const temp = mkdtempSync(join(tmpdir(), 'prt-built-'));
const wcl = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/token'
    ? { access_token: 'test', expires_in: 3600 }
    : { errors: [{ message: 'You do not have permission to view this report.' }] }));
});
let server: ChildProcess | undefined;

beforeAll(() => {
  execSync(`pnpm run build --outfile=${bundle}`, { cwd: root, stdio: 'pipe' });
}, 30_000);

afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill();
    await once(server, 'exit');
  }
  wcl.close();
  for (const path of [temp, join(root, bundle), join(root, `${bundle}.map`)]) {
    rmSync(path, { recursive: true, force: true });
  }
});

it('leaves no CommonJS require or path that would throw once its code runs', () => {
  const found = readFileSync(join(root, bundle), 'utf8').match(/Dynamic require of|__dirname|__filename/g);
  expect(found).toBeNull();
});

it('boots and answers a Warcraft Logs error', async () => {
  await once(wcl.listen(0, '127.0.0.1'), 'listening');
  const upstream = `http://127.0.0.1:${(wcl.address() as AddressInfo).port}`;
  const { VITEST: _, ...env } = process.env;
  const child = server = spawn(process.execPath, ['--enable-source-maps', bundle], {
    cwd: root,
    env: {
      ...env,
      NODE_ENV: 'production',
      PORT: '0',
      PRT_ACCESS_KEY: '',
      CACHE_DB_PATH: join(temp, 'cache.sqlite'),
      WCL_CLIENT_ID: 'test',
      WCL_CLIENT_SECRET: 'test',
      WCL_OAUTH_TOKEN_URL: `${upstream}/token`,
      WCL_GRAPHQL_URL: `${upstream}/graphql`,
    },
  });
  const port = await new Promise<string>((resolve, reject) => {
    let log = '';
    const read = (chunk: Buffer) => {
      log += chunk;
      const match = /listening on http:\/\/localhost:(\d+)/.exec(log);
      if (match) resolve(match[1]!);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('close', () => reject(new Error(`The built server stopped:\n${log}`)));
  });
  expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  const report = await fetch(`http://127.0.0.1:${port}/api/reports/aaaaaaaaaaaaaaaa`);
  expect(report.status).toBe(403);
}, 20_000);
