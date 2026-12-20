import { describe, expect, it } from 'vitest';
import { normalizeDamageTaken } from '@raid/core';
import captures from './fixtures/raid/sustained-hits.json';

// One victim and source per capture from Coiled Altar, Ula'tek and Midnight Falls.
// WCL damage events retain amounts and target HP, with death markers in pull time.
function replay(name: keyof typeof captures) {
  const { events, pullId, pullStart, deaths } = captures[name];
  return normalizeDamageTaken(events, {
    pullId, pullStart, deaths, isPlayer: () => true, resolve: () => undefined,
  });
}

describe('sustained damage windows', () => {
  it('groups rapid Coalesced Venom hits including full absorbs and pauses', () => {
    expect(replay('venom')).toMatchObject([{
      offsetMs: 308566, durationMs: 8690, hitCount: 16,
      amount: 97953, absorbed: 19070, unmitigatedAmount: 133288,
    }]);
  });

  it('groups only the long Dreadful Presence train between the pause and the lethal hit', () => {
    const marks = replay('presence');
    expect(marks.map((m) => m.hitCount)).toEqual([1, 1, 1, 1, 13, 1]);
    expect(marks.slice(4)).toMatchObject([
      { offsetMs: 150223, durationMs: 23992, amount: 844227, absorbed: 55134 },
      { offsetMs: 176242, amount: 46486, overkill: 16323, deathOffsetMs: 176251 },
    ]);
  });

  it('keeps a close second impact separate in a slow train', () => {
    expect(replay('double')).toMatchObject([
      { offsetMs: 309863, durationMs: 5979, hitCount: 4, amount: 13245, absorbed: 14821 },
      { offsetMs: 316064, hitCount: 1, amount: 6651 },
    ]);
  });

  it('keeps both Mephitic Thrash impacts separate from their periodic damage', () => {
    expect(replay('thrash')).toMatchObject([
      { offsetMs: 49013, hitCount: 1, amount: 344846 },
      { offsetMs: 49014, hitCount: 1, amount: 287203 },
      { offsetMs: 51027, durationMs: 5986, hitCount: 4, amount: 412921 },
    ]);
  });

  it('starts a new Caustic Waves mark when a direct impact follows a tick by 665 ms', () => {
    expect(replay('waves')).toMatchObject([
      { offsetMs: 63107, durationMs: 1022, hitCount: 2, amount: 1019157, absorbed: 10294, unmitigatedAmount: 1387430 },
      { offsetMs: 64794, hitCount: 1, amount: 452415, absorbed: 4569, unmitigatedAmount: 873161 },
    ]);
  });

  it('groups ticks with the new impact even when that impact was fully absorbed', () => {
    expect(replay('absorbedWaves')).toMatchObject([
      { offsetMs: 119496, durationMs: 835, hitCount: 2, amount: 990571, absorbed: 285375 },
      { offsetMs: 120859, durationMs: 2462, hitCount: 4, amount: 402026, absorbed: 3421412 },
    ]);
  });

  it('preserves every impact in a short Glaives volley and the killing blow', () => {
    const marks = replay('glaives');
    expect(marks.map((m) => m.offsetMs)).toEqual([75726, 75787, 75927, 76131, 76438, 78134, 78212, 78322, 78495]);
    expect(marks.at(-1)).toMatchObject({ hitCount: 1, amount: 29169, deathOffsetMs: 78518 });
  });

  it('keeps the usual spacing rules for mixed cadences', () => {
    expect(replay('mixed').map((m) => m.hitCount)).toEqual([2, 3]);
  });
});
