import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/index.js';
import { wclRequest } from '../../src/wcl/client.js';
import { MPLUS_CLASSES_QUERY, MPLUS_SEASON_QUERY } from '../../src/wcl/queries.js';
import classes from '../fixtures/wcl/classes.json';
import season from '../fixtures/wcl/season-zones.json';

vi.mock('../../src/wcl/client.js', () => ({ wclRequest: vi.fn() }));

const MPLUS_ROUTES = [
  '/api/mplus/season',
  '/api/mplus/rankings?dungeon=10658&class=DemonHunter&spec=Havoc',
  '/api/mplus/compare?dungeon=10658&class=DemonHunter&spec=Havoc',
  '/api/mplus/compare?dungeon=10658&class=DemonHunter&spec=Havoc&n=25',
  '/api/mplus/own-run?code=abc',
  '/api/mplus/own-run/players?code=abc&fightID=1',
  '/api/mplus/pinned-run?code=abc&fightID=1&actorId=1',
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(wclRequest).mockReset();
});

describe('M+ feature gate', () => {
  it('rejects every disabled route without spending WCL quota', async () => {
    vi.stubEnv('VITEST', undefined);
    for (const route of MPLUS_ROUTES) {
      const res = await app.request(route);
      expect(res.status, route).toBe(404);
      expect(await res.json(), route).toEqual({ error: 'not found' });
    }
    expect(wclRequest).not.toHaveBeenCalled();
  });

  it('leaves the raid and health routes alone', async () => {
    vi.stubEnv('VITEST', undefined);
    expect((await app.request('/health')).status).toBe(200);
    expect((await app.request('/api/abilities')).status).toBe(200);
  });

  it('serves the discovered season when enabled under Vitest', async () => {
    vi.mocked(wclRequest).mockImplementation(async (query) => {
      if (query === MPLUS_SEASON_QUERY) return { worldData: season };
      if (query === MPLUS_CLASSES_QUERY) return { gameData: classes };
      throw new Error('Unexpected season query');
    });
    const res = await app.request('/api/mplus/season');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      zoneId: 47,
      difficultyId: 10,
      dungeons: expect.arrayContaining([{ encounterID: 10658, name: 'Pit of Saron' }]),
      classes: expect.arrayContaining([expect.objectContaining({ slug: 'DeathKnight' })]),
    });
  });
});
