import { describe, expect, it } from 'vitest';
import { pct2sf } from '../src/format.js';
import { bossPctColor } from '../src/wow.js';

describe('boss HP display and color agree', () => {
  it.each([
    [10.75, '10', 'purple'], // Report KxCWmzjbZFc2Y8wT, fight 23 (pull 18).
    [11, '11', 'blue'],
    [71.15, '71', 'green'], // Report bva2QFxtyrNpDcnB, pull 5: green on WCL.
    [75.99, '75', 'green'],
    [76, '76', 'gray'],
    [79.22, '79', 'gray'], // Report bva2QFxtyrNpDcnB, pull 20: gray on WCL.
    [50.99, '50', 'blue'],
    [51, '51', 'green'],
    [10, '10', 'purple'],
    [9.98, '9.9', 'purple'],
    [5.09, '5', 'amber'],
    [5.1, '5.1', 'purple'],
    [2.09, '2', 'pink'],
    [2.1, '2.1', 'amber'],
    [0.629, '0.62', 'pink'],
    [0.29, '0.29', 'pink'],
  ])('%s displays as %s with the %s color', (raw, label, bucket) => {
    expect(pct2sf(raw)).toBe(label);
    expect(Number(label)).toBeLessThanOrEqual(raw);
    expect(bossPctColor(raw, false)).toBe(`var(--pct-${bucket})`);
  });

  it('preserves kill and unavailable-HP colors', () => {
    expect(bossPctColor(80, true)).toBe('var(--green)');
    expect(bossPctColor(0, false)).toBe('var(--green)');
    expect(bossPctColor(null, false)).toBe('var(--green)');
  });
});
