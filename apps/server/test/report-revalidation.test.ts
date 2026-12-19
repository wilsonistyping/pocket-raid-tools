import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/wcl/client.js', () => ({
  wclRequest: vi.fn(),
}));

const { wclRequest } = await import('../src/wcl/client.js');
const { getReportMeta, REPORT_REVALIDATE_MS } = await import('../src/services/report.js');
const { PLAYER_DETAILS_QUERY, REPORT_QUERY } = await import('../src/wcl/queries.js');

const CODE = 'LIVEFIXTURE00';
// Deliberately ancient: revalidation must depend on cache age, not the cached report's endTime.
const HISTORICAL_PARTIAL = {
  code: CODE,
  title: 'Partial live upload',
  startTime: 1_000,
  endTime: 2_000,
  zone: null,
  guild: null,
  masterData: { actors: [], abilities: [] },
  fights: [],
};

const requestMock = vi.mocked(wclRequest);

beforeEach(() => {
  requestMock.mockReset();
  requestMock.mockImplementation(async (query: string) => {
    if (query === REPORT_QUERY) return { reportData: { report: HISTORICAL_PARTIAL } };
    if (query === PLAYER_DETAILS_QUERY) {
      return { reportData: { report: { playerDetails: { data: { playerDetails: {} } } } } };
    }
    throw new Error('unexpected query');
  });
});

describe('report metadata revalidation', () => {
  it('expires an old partial snapshot by cache age, even when its endTime is historical', async () => {
    await getReportMeta(CODE, { revalidate: true });

    expect(requestMock).toHaveBeenCalledWith(
      REPORT_QUERY,
      { code: CODE },
      { refresh: false, ttlMs: REPORT_REVALIDATE_MS, validate: expect.any(Function) },
    );
    // Scope stays cache-efficient; newly uploaded pulls change fightIDs and naturally miss it.
    expect(requestMock).toHaveBeenCalledWith(
      PLAYER_DETAILS_QUERY,
      { code: CODE, fightIDs: [] },
      { refresh: false },
    );
  });

  it('keeps bulk historical consumers on the immutable cache path', async () => {
    await getReportMeta(CODE, { hydratePlayerScope: false });

    expect(requestMock).toHaveBeenCalledWith(
      REPORT_QUERY,
      { code: CODE },
      { refresh: false },
    );
    expect(requestMock.mock.calls.some(([, , options]) => options && 'ttlMs' in options)).toBe(false);
  });
});
