import { expect, it } from 'vitest';
import { reuse } from '../src/reuse.js';

const pull = (id: number, uses = [{ at: id }]) => ({ id, percent: null as number | null, uses });

it('keeps the pulls already in use when one is added', () => {
  const prev = { pulls: [pull(1), pull(2)] };
  const next = reuse(prev, { pulls: [pull(1), pull(2), pull(3)] });
  expect(next).toEqual({ pulls: [pull(1), pull(2), pull(3)] });
  expect(next.pulls[0]).toBe(prev.pulls[0]);
  expect(next.pulls[1]).toBe(prev.pulls[1]);
  expect(prev.pulls).toHaveLength(2);
});

it('takes a corrected pull and keeps its unchanged parts', () => {
  const prev = { pulls: [pull(1), pull(2)] };
  const next = reuse(prev, { pulls: [{ ...pull(1), percent: 12 }, pull(2)] });
  expect(next.pulls[0]).toEqual({ ...pull(1), percent: 12 });
  expect(next.pulls[0]!.uses).toBe(prev.pulls[0]!.uses);
  expect(next.pulls[1]).toBe(prev.pulls[1]);
  expect(prev.pulls[0]!.percent).toBeNull();
});

it('returns the object in use when nothing changed', () => {
  const prev = { pulls: [pull(1)] };
  expect(reuse(prev, { pulls: [pull(1)] })).toBe(prev);
});

it.each([
  ['a removed entry', [1, 2], [1]],
  ['a removed field', { a: 1, b: 2 }, { a: 1 }],
  ['a field that became undefined', { a: 1, b: 2 }, { a: 1, b: undefined }],
  ['a renamed field', { a: undefined }, { b: undefined }],
  ['a list that became an object', [], {}],
  ['a Set, which it cannot compare', new Set([1]), new Set([2])],
  ['a first answer', undefined, { a: 1 }],
  ['a cleared answer', { a: 1 }, null],
])('returns the new value for %s', (_, prev, next) => {
  const expected = structuredClone(next);
  const result = reuse(prev, next);
  expect(result).toBe(next);
  expect(result).toStrictEqual(expected);
});
