/**
 * `next`, with every part that equals `prev` replaced by the object already in use. `next` is edited in
 * place, so it must be a fresh answer nobody has drawn yet. Lists are compared position by position.
 *
 * Each poll of a live report parses the whole night again. React keeps old handlers on rows that stay on
 * screen, and through them old answers. Sharing the unchanged pulls makes an old answer cost next to nothing.
 */
export function reuse<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (typeof prev !== 'object' || typeof next !== 'object' || !prev || !next) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next;
    let same = prev.length === next.length;
    for (let i = 0; i < next.length && i < prev.length; i++) {
      const value = reuse(prev[i], next[i]);
      if (value !== next[i]) next[i] = value;
      if (!Object.is(value, prev[i])) same = false;
    }
    return same ? (prev as T) : next;
  }
  if (!isPlain(prev) || !isPlain(next)) return next;
  const old = prev as Record<string, unknown>;
  const now = next as Record<string, unknown>;
  let same = true;
  for (const key in now) {
    const before = old[key];
    const after = now[key];
    // Most fields are numbers and text, so settle those without another call.
    if (before === after && (before !== undefined || key in old)) continue;
    const value = reuse(before, after);
    if (value !== after) now[key] = value;
    if (!Object.is(value, before) || !(key in old)) same = false;
  }
  if (same) for (const key in old) if (!(key in now)) return next;
  return same ? (prev as T) : next;
}

const isPlain = (value: object) => Object.getPrototypeOf(value) === Object.prototype;
