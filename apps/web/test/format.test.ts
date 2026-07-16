import { describe, it, expect } from 'vitest';
import {
  parseCompareRoute,
  compareRoutePath,
  isComparePath,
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
