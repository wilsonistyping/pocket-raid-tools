import { setTimeout as delay } from 'node:timers/promises';
import { env } from '../src/env.js';

const url = `http://127.0.0.1:${env.PORT}/health`;
const signal = AbortSignal.timeout(20_000);

async function waitForApi() {
  if (!Number.isInteger(env.PORT) || env.PORT < 1 || env.PORT > 65535) {
    throw new Error('Set the API port to a number from 1 to 65535.');
  }
  while (!signal.aborted) {
    let response: Response;
    try {
      response = await fetch(url, { signal, redirect: 'error' });
    } catch (error) {
      if (signal.aborted) break;
      const code = ((error as Error).cause as NodeJS.ErrnoException)?.code;
      if (code !== 'ECONNREFUSED' && code !== 'ECONNRESET') {
        throw new Error(`Could not reach ${url}. Check the API port.`);
      }
      await delay(100);
      continue;
    }
    const health = response.ok && await response.json().catch(() => null);
    if (signal.aborted) break;
    if (!health || typeof health !== 'object' || !('ok' in health) || health.ok !== true
      || !('wclCredentials' in health) || typeof health.wclCredentials !== 'boolean') {
      throw new Error(`Unexpected response from ${url} (HTTP ${response.status}). Check the API port.`);
    }
    return { ok: true, wclCredentials: health.wclCredentials };
  }
  throw new Error(`No response from ${url} within 20 seconds. Check the server log and port.`);
}

try {
  console.log(JSON.stringify(await waitForApi()));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
