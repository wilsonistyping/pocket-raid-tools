// @vitest-environment node

import { describe, it, expect } from 'vitest';
import {
  parseCompareRoute,
  compareRoutePath,
  isComparePath,
  parseReportRef,
  makePin,
  parsePin,
  parseAppPath,
  routePath,
  type CompareRoute,
} from '../src/format.js';

/** The compare route is the single source of truth (App owns it), so its parse/serialize must
 *  round-trip every field it advertises — n and pin included. */
describe('compare route round-trip', () => {
  const cases: CompareRoute[] = [
    {},
    { dungeon: 10658 },
    { dungeon: 10658, className: 'DemonHunter', specName: 'Havoc', metric: 'dps' },
    { dungeon: 10658, className: 'DemonHunter', specName: 'Havoc', metric: 'hps', n: 25 },
    { dungeon: 10658, className: 'DemonHunter', specName: 'Havoc', metric: 'dps', n: 5, pin: 'AbC:14:4' },
    { pin: 'CODE:1:2' },
  ];

  it('serialize -> parse is identity for every advertised field', () => {
    for (const r of cases) {
      const path = compareRoutePath(r);
      expect(isComparePath(path.split('?')[0]!)).toBe(true);
      const back = parseCompareRoute(path.includes('?') ? path.slice(path.indexOf('?')) : '');
      // Compare only the fields that were set; parse returns undefined for the rest.
      expect(back).toEqual(Object.fromEntries(Object.entries(r).filter(([, v]) => v != null)));
    }
  });

  it('honors n and pin from a deep link rather than dropping them', () => {
    const r = parseCompareRoute('?dungeon=10658&class=DemonHunter&spec=Havoc&metric=dps&n=25&pin=X:1:2');
    expect(r.n).toBe(25);
    expect(r.pin).toBe('X:1:2');
  });

  it('rejects a malformed n and metric rather than passing junk through', () => {
    const r = parseCompareRoute('?dungeon=10658&n=abc&metric=score');
    expect(r.n).toBeUndefined();
    expect(r.metric).toBeUndefined();
    expect(r.dungeon).toBe(10658);
  });

  it('rejects an out-of-range or fractional n at the boundary', () => {
    const nOf = (v: string) => parseCompareRoute(`?n=${v}`).n;
    expect(nOf('0')).toBeUndefined(); // below min
    expect(nOf('1')).toBe(1); // min ok
    expect(nOf('25')).toBe(25); // max ok
    expect(nOf('26')).toBeUndefined(); // above max
    expect(nOf('2.5')).toBeUndefined(); // fractional (the `\d+` guard already rejects the dot)
  });

  it('isComparePath matches only the compare namespace', () => {
    expect(isComparePath('/compare')).toBe(true);
    expect(isComparePath('/compare/')).toBe(true);
    expect(isComparePath('/AbCdEfGhIj')).toBe(false); // a report code
    expect(isComparePath('/')).toBe(false);
  });
});

/** The own-run flow's entry parsing: a pasted URL/code (with an optional `#fight=` preselection) and
 *  the `pin=` token codec. Both must degrade safely, never throw, on junk input. */
describe('own-run reference + pin codec', () => {
  it('parseReportRef keeps the code and preserves a numeric #fight preselection', () => {
    expect(parseReportRef('https://www.warcraftlogs.com/reports/7vhndJXHDPxrqYLV#fight=3')).toEqual({
      code: '7vhndJXHDPxrqYLV',
      fightID: 3,
    });
    // Bare code, no fragment -> no preselection.
    expect(parseReportRef('7vhndJXHDPxrqYLV')).toEqual({ code: '7vhndJXHDPxrqYLV' });
    // #fight=last (and other junk) is not a positive integer -> code only, never a NaN fightID.
    expect(parseReportRef('https://www.warcraftlogs.com/reports/ABCdef1234#fight=last')).toEqual({
      code: 'ABCdef1234',
    });
    // A ?fight= query form on a full URL is honored too (the code is extracted from /reports/).
    expect(parseReportRef('https://www.warcraftlogs.com/reports/ABCdef1234?fight=12')).toEqual({
      code: 'ABCdef1234',
      fightID: 12,
    });
  });

  it('does NOT change parseReportCode behavior (parseReportRef is additive)', () => {
    // parseReportRef reuses parseReportCode for the code, so the code is identical with/without a fight.
    expect(parseReportRef('https://www.warcraftlogs.com/reports/ZZ9#fight=5').code).toBe('ZZ9');
  });

  it('rejects a non-integer / hostile #fight value rather than preselecting a numeric prefix', () => {
    const f = (frag: string) => parseReportRef(`https://www.warcraftlogs.com/reports/ABCdef1234${frag}`).fightID;
    expect(f('#fight=3junk')).toBeUndefined(); // trailing junk -> NOT fight 3
    expect(f('?fight=3.5')).toBeUndefined(); // decimal -> NOT fight 3
    expect(f('#fight=1e2')).toBeUndefined(); // exponent
    expect(f('#fight=last')).toBeUndefined(); // WCL's "last" keyword
    expect(f('#fight=-3')).toBeUndefined(); // negative (the `-` is not [#?&]fight=digit)
    expect(f('#fight=99999999999999999999')).toBeUndefined(); // overflow -> not a safe integer
    expect(f('#fight=3&type=damage-done')).toBe(3); // delimited by & -> still preselects 3
    expect(f('#fight=14')).toBe(14); // clean
  });

  it('makePin / parsePin round-trip a valid selection', () => {
    const ref = { code: 'AbC12', fightID: 14, actorId: 4 };
    expect(makePin(ref)).toBe('AbC12:14:4');
    expect(parsePin('AbC12:14:4')).toEqual(ref);
  });

  it('parsePin returns null for a malformed token (stale/hand-edited URL must not crash OR pay)', () => {
    expect(parsePin('AbC12:14')).toBeNull(); // too few parts
    expect(parsePin('AbC12:14:4:extra')).toBeNull(); // too many
    expect(parsePin('AbC12:0:4')).toBeNull(); // non-positive fight
    expect(parsePin('AbC12:14:-1')).toBeNull(); // negative actor (the `-` fails the digit test)
    expect(parsePin('AbC12:x:4')).toBeNull(); // non-numeric
    expect(parsePin(':14:4')).toBeNull(); // empty code
    // Number()-would-accept-these hostile forms must ALL be rejected (else they pay for validation):
    expect(parsePin('ABC:14.0:4')).toBeNull(); // decimal fight
    expect(parsePin('ABC:1e2:4')).toBeNull(); // exponent fight
    expect(parsePin('ABC:14: 4')).toBeNull(); // whitespace in actor
    expect(parsePin('BAD CODE:14:4')).toBeNull(); // whitespace in code
    expect(parsePin(' :14:4')).toBeNull(); // whitespace-only code
    expect(parsePin('AB.C:14:4')).toBeNull(); // punctuation in code
    expect(parsePin('ABC:0x14:4')).toBeNull(); // hex fight
    expect(parsePin('ABC:99999999999999999999:4')).toBeNull(); // overflow fight (not a safe integer)
    expect(parsePin('ABC:14:99999999999999999999')).toBeNull(); // overflow ACTOR (symmetric to fight)
    // The clean form still round-trips.
    expect(parsePin('AbC12:14:4')).toEqual({ code: 'AbC12', fightID: 14, actorId: 4 });
  });
});

/** WCL shares one encounterID across difficulties, so an encounter link must name the difficulty. */
describe('encounter route difficulty', () => {
  const code = 'hM1HVF4qdAZcjaBk';

  it('round-trips the difficulty with every encounter sub-route', () => {
    for (const r of [
      { code, view: 'encounter' as const, encounterID: 3429, difficulty: 5 },
      { code, view: 'encounter' as const, encounterID: 3429, difficulty: 4, pullId: 3 },
      { code, view: 'encounter' as const, encounterID: 3429, difficulty: 1, actorId: 12 },
    ]) {
      expect(parseAppPath(routePath(r))).toEqual({ actorId: undefined, pullId: undefined, ...r });
    }
    expect(routePath({ code, view: 'encounter', encounterID: 3429, difficulty: 5, pullId: 7 })).toBe(
      `/${code}/encounter/3429/mythic/pull/7`,
    );
  });

  it('still parses links from before the difficulty segment', () => {
    expect(parseAppPath(`/${code}/encounter/3429/pull/7`)).toEqual({
      code, view: 'encounter', encounterID: 3429, difficulty: undefined, actorId: undefined, pullId: 7,
    });
  });
});

describe('mmssTenths', () => {
  it('rounds to the tenth before splitting minutes', async () => {
    const { mmssTenths } = await import('../src/format.js');
    expect(mmssTenths(115_640)).toBe('1:55.6');
    expect(mmssTenths(5_000)).toBe('0:05.0');
    expect(mmssTenths(59_960)).toBe('1:00.0');
    expect(mmssTenths(0)).toBe('0:00.0');
  });
});
