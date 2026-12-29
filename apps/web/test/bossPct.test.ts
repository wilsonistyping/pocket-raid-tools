// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { bossPctColor } from '../src/wow.js';

describe('pull color follows fight progress', () => {
  // Fight % and color as shown on WCL for reports bva2QFxtyrNpDcnB and 8jhm6QpX2LNxA7dR.
  it.each([
    [85.67, 'gray'],
    [79.22, 'gray'],
    [72.82, 'green'],
    [71.15, 'green'],
    [51.29, 'green'],
    [16.24, 'purple'],
    [10.86, 'purple'],
    [9.25, 'amber'],
    [1.86, 'amber'],
    [0.35, 'pink'],
  ])('%s has the %s color', (pct, bucket) => {
    expect(bossPctColor(pct, false)).toBe(`var(--pct-${bucket})`);
  });

  it('preserves kill and unavailable-HP colors', () => {
    expect(bossPctColor(80, true)).toBe('var(--green)');
    expect(bossPctColor(0, false)).toBe('var(--green)');
    expect(bossPctColor(null, false)).toBe('var(--green)');
  });
});
