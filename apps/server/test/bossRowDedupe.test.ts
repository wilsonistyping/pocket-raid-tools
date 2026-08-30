import { describe, it, expect } from 'vitest';
import { normalizeBossCasts, type WclEvent } from '@raid/core';

const PULL_START = 1_000_000;

/** One enemy cast event, offset in seconds from the pull start for readability. */
const cast = (abilityGameID: number, atSec: number, sourceID = 100): WclEvent =>
  ({
    type: 'cast',
    timestamp: PULL_START + atSec * 1000,
    sourceID,
    abilityGameID,
  }) as WclEvent;

/** Whitelist of the sibling ids the live logs actually carry, all resolving to one name. */
const NAMES: Record<number, string> = {
  1277101: 'Ravage',
  1277002: 'Ravage',
  1296021: 'Blink Nova',
  1296025: 'Blink Nova',
  1284103: 'Possession Barrage',
};

const opts = {
  pullId: 1,
  pullStart: PULL_START,
  resolve: (id: number) =>
    NAMES[id] ? { spellId: id, name: NAMES[id]!, icon: 'icon' } : undefined,
};

describe('boss row sibling dedupe', () => {
  it('draws one mark when both sibling ids fire on the same cast', () => {
    // Sszorak's Ravage, verbatim from QxhvCpGFWrPL64Rg: the two ids share every timestamp.
    const events = [
      cast(1277101, 9.3),
      cast(1277002, 9.3),
      cast(1277101, 21.9),
      cast(1277002, 21.9),
    ];
    const out = normalizeBossCasts(events, { ...opts, siblingDedupeMs: 1000 });
    expect(out.map((u) => u.offsetMs)).toEqual([9300, 21900]);
  });

  it('keeps sibling ids that are a real recast apart', () => {
    // The Lost Explorers' Blink Nova ids are 7s apart, which is why the window stays at 1s.
    const events = [cast(1296025, 10.0), cast(1296021, 17.0)];
    const out = normalizeBossCasts(events, { ...opts, siblingDedupeMs: 1000 });
    expect(out).toHaveLength(2);
  });

  it('collapses across sources, since one mechanic can come from several adds at once', () => {
    const events = [cast(1277101, 30, 100), cast(1277002, 30.2, 101)];
    const out = normalizeBossCasts(events, { ...opts, siblingDedupeMs: 1000 });
    expect(out).toHaveLength(1);
  });

  it('leaves the row untouched when no window is given', () => {
    const events = [cast(1277101, 9.3), cast(1277002, 9.3)];
    expect(normalizeBossCasts(events, opts)).toHaveLength(2);
  });

  it('never collapses two different mechanics that land together', () => {
    const events = [cast(1277101, 40), cast(1284103, 40)];
    const out = normalizeBossCasts(events, { ...opts, siblingDedupeMs: 1000 });
    expect(out.map((u) => u.abilityName).sort()).toEqual(['Possession Barrage', 'Ravage']);
  });
});
