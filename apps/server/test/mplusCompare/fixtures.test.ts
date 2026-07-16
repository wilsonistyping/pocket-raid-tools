import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Locks the invariants that `test/fixtures/wcl/README.md` documents as "preserved on purpose".
 *
 * These fixtures are evidence for `docs/SPEC-MPLUS-COMPARE.md`. Several spec contracts are only
 * safe because the captures have a particular shape (no `rank` on named rows, `hidden` rows,
 * bracket-aware ordering, mismatched spec id spaces...). If a regeneration silently drops one of
 * those shapes, the tests that depend on it would still pass while testing nothing. So the
 * fixtures themselves are asserted first.
 */
const dir = fileURLToPath(new URL('../fixtures/wcl/', import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(`${dir}${name}.json`, 'utf8')) as T;

interface RankRow {
  name: string;
  amount: number;
  bracketData: number;
  hidden?: boolean;
  rank?: number;
  guild?: unknown;
  server?: { name: string; region: string } | null;
  report: { code: string; fightID: number };
  startTime: number;
  duration: number;
}

describe('rankings fixture', () => {
  const fx = load<{ page: number; hasMorePages: boolean; count: number; rankings: RankRow[] }>(
    'rankings-havoc-pitofsaron',
  );
  const named = fx.rankings.filter((r) => !r.hidden);
  const hidden = fx.rankings.filter((r) => r.hidden);

  it('count is the page length, never a leaderboard total', () => {
    // WCL exposes no total; boards report a scan window instead (spec §3).
    expect(fx.count).toBe(fx.rankings.length);
    expect(fx.hasMorePages).toBe(true);
  });

  it('no NAMED row carries a rank: rank must be computed positionally', () => {
    // The probe injects a positional `rank` into its analysis objects; an earlier generator copied
    // it onto named rows, defeating this exact test (spec §10, review 4).
    expect(named.length).toBeGreaterThan(0);
    for (const r of named) expect(r.rank).toBeUndefined();
  });

  it('hidden rows are detectable by the flag, carry an unfetchable a: code, and have no server', () => {
    expect(hidden.length).toBeGreaterThanOrEqual(2);
    for (const r of hidden) {
      expect(r.hidden).toBe(true);
      expect(r.report.code.startsWith('a:')).toBe(true);
      expect(r.server == null).toBe(true);
    }
  });

  it('ordering is bracket-aware, not DPS-ordered', () => {
    // The proof: somewhere a HIGHER bracket ranks above a LOWER bracket that had MORE throughput.
    const pair = fx.rankings.find((r, i) => {
      const next = fx.rankings[i + 1];
      return next && r.bracketData > next.bracketData && r.amount < next.amount;
    });
    expect(pair, 'fixture must retain a higher-key/lower-dps-above-lower-key/higher-dps pair').toBeDefined();
  });

  it('one character appears at several brackets: separate attempts, never deduped', () => {
    const byChar = new Map<string, RankRow[]>();
    for (const r of named) {
      const k = `${r.name}-${r.server?.name}-${r.server?.region}`;
      byChar.set(k, [...(byChar.get(k) ?? []), r]);
    }
    const repeat = [...byChar.values()].find((v) => v.length >= 3);
    expect(repeat, 'fixture must retain a 3-attempt character').toBeDefined();
    // Distinct brackets => distinct attempts. The dedupe key is (code, fightID, character), so
    // these must survive as separate rows.
    const brackets = new Set(repeat!.map((r) => r.bracketData));
    expect(brackets.size).toBe(repeat!.length);
    expect(new Set(repeat!.map((r) => r.report.code)).size).toBe(repeat!.length);
  });

  it('retains a Unicode name and nullable guilds', () => {
    // Unicode names are why events scope by numeric sourceID, never a source.name filter.
    expect(fx.rankings.some((r) => /[^\x20-\x7E]/.test(r.name))).toBe(true);
    expect(fx.rankings.some((r) => r.guild == null)).toBe(true);
  });

  it('every row carries the fields the parser reads', () => {
    for (const r of fx.rankings) {
      expect(typeof r.amount).toBe('number');
      expect(typeof r.bracketData).toBe('number');
      expect(typeof r.startTime).toBe('number');
      expect(typeof r.duration).toBe('number');
      expect(typeof r.report.fightID).toBe('number');
    }
  });
});

describe('season + picker fixtures', () => {
  it('exactly one unfrozen zone carries the keystone difficulty', () => {
    const { zones } = load<{
      zones: Array<{ id: number; name: string; frozen: boolean; difficulties?: Array<{ id: number; name: string }> }>;
    }>('season-zones');
    const keystone = zones.filter((z) => (z.difficulties ?? []).some((d) => d.id === 10));
    const unfrozen = keystone.filter((z) => !z.frozen);
    expect(unfrozen).toHaveLength(1);
    expect(keystone.length).toBeGreaterThan(unfrozen.length); // frozen ones must exist to be rejected
    expect(zones.length).toBeGreaterThan(keystone.length); // non-keystone ones must exist to be rejected
  });

  it('the keystone difficulty is named "Dungeon", so name matching would fail', () => {
    const { zones } = load<{ zones: Array<{ frozen: boolean; difficulties?: Array<{ id: number; name: string }> }> }>(
      'season-zones',
    );
    const season = zones.find((z) => !z.frozen && (z.difficulties ?? []).some((d) => d.id === 10))!;
    expect(season.difficulties).toHaveLength(1);
    expect(season.difficulties![0].name).toBe('Dungeon');
    expect(/keystone|mythic/i.test(season.difficulties![0].name)).toBe(false);
  });

  it('classes carry no role, and specs are per-class-local ids', () => {
    const { classes } = load<{
      classes: Array<{ id: number; name: string; slug: string; specs: Array<{ id: number; name: string }> }>;
    }>('classes');
    expect(classes).toHaveLength(13);
    const dh = classes.find((c) => c.slug === 'DemonHunter')!;
    expect(dh.specs.map((s) => s.name)).toContain('Devourer');
    // No role field => role-aware metric defaulting stays deferred (spec §3).
    for (const s of dh.specs) expect('role' in s).toBe(false);
    // Per-class-local ids: Havoc is 1 here, but 577 in CombatantInfo. Never compare them.
    expect(dh.specs.find((s) => s.name === 'Havoc')!.id).toBe(1);
  });
});

describe('spec id spaces do not match', () => {
  it('CombatantInfo specID is canonical while the picker id is class-local', () => {
    const ci = load<Array<{ sourceID: number; specID: number; talentTree: unknown[] }>>('combatantinfo-fight');
    const { classes } = load<{ classes: Array<{ slug: string; specs: Array<{ id: number; name: string }> }> }>('classes');
    const pickerHavoc = classes.find((c) => c.slug === 'DemonHunter')!.specs.find((s) => s.name === 'Havoc')!.id;
    expect(ci.some((r) => r.specID === 577)).toBe(true); // canonical Havoc
    expect(pickerHavoc).toBe(1);
    expect(pickerHavoc).not.toBe(577); // the whole reason Compare matches spec by NAME
  });
});

describe('playerDetails fixture (fight-scoped spec names + the hero-spec bug shape)', () => {
  const pd = load<{
    data: {
      playerDetails: Record<
        string,
        Array<{
          name: string;
          id: number;
          server?: string;
          region?: string;
          icon: string;
          specs: Array<{ spec: string; count: number }>;
          combatantInfo: { talents: unknown[]; talentTree: unknown[] };
        }>
      >;
    };
  }>('playerDetails-combatantInfo');
  const players = Object.values(pd.data.playerDetails).flat();

  it('keeps every player, including the ranked spec under test', () => {
    // An earlier generator sliced 1 per bucket and dropped the Havoc DH entirely.
    expect(players).toHaveLength(5);
    expect(players.some((p) => p.specs[0]?.spec === 'Havoc')).toBe(true);
  });

  it('carries server and region, without which the ambiguity fallback cannot be tested', () => {
    for (const p of players) {
      expect(p.server).toBeTruthy();
      expect(p.region).toBeTruthy();
    }
  });

  it('yields fight-scoped spec NAMES and a Class-Spec icon token', () => {
    const havoc = players.find((p) => p.specs[0]?.spec === 'Havoc')!;
    expect(havoc.specs[0].spec).toBe('Havoc'); // compares directly to picker spec.name
    expect(havoc.icon).toBe('DemonHunter-Havoc'); // class part = space-less WCL token
  });

  it('reproduces the hero-spec bug: talents empty, data in talentTree', () => {
    for (const p of players) {
      expect(p.combatantInfo.talents).toEqual([]); // detectHeroSpec reads THIS -> always undefined
      expect(p.combatantInfo.talentTree.length).toBeGreaterThan(0); // the data actually lives here
    }
  });
});

describe('death fixtures (the sourceID/targetID trap)', () => {
  interface Death { sourceID: number; targetID: number; killerID?: number; type: string }
  const unscoped = load<Death[]>('deaths-fight-unscoped');
  const scoped = load<Death[]>('deaths-fight-scoped');
  const ctx = load<{ victimActorId: number; deathsInFight: number; victimDeaths: number }>('_context');

  it('the payload victim is targetID, and sourceID is -1', () => {
    for (const d of unscoped) {
      expect(d.type).toBe('death');
      expect(d.sourceID).toBe(-1); // NOT the victim, despite the name
      expect(typeof d.targetID).toBe('number');
    }
  });

  it('the sourceID ARGUMENT is effective: it scopes to the dying actor', () => {
    // Raw row count is what proves it; a local filter would hide an ignored arg.
    expect(unscoped).toHaveLength(ctx.deathsInFight);
    expect(scoped).toHaveLength(ctx.victimDeaths);
    expect(scoped.length).toBeLessThan(unscoped.length);
    for (const d of scoped) expect(d.targetID).toBe(ctx.victimActorId);
  });
});

describe('report-query fixtures', () => {
  interface Rep {
    masterData: { actors: Array<{ id: number; name: string; type: string; subType: string }> };
    fights: Array<{ id: number; difficulty: number | null; friendlyPlayers: number[] | null; dungeonPulls?: unknown[] }>;
  }

  it('a report holds several keystone runs, which is why encounter-scoped fetching is wrong per row', () => {
    const rep = load<Rep>('report-query');
    const keystone = rep.fights.filter((f) => f.difficulty === 10);
    expect(keystone.length).toBeGreaterThanOrEqual(2);
    expect(keystone[0].dungeonPulls?.length).toBeGreaterThan(0);
    expect(keystone[0].friendlyPlayers?.length).toBe(5);
  });

  it('actor resolution is unambiguous on the real capture, and ambiguous on the synthetic one', () => {
    const real = load<Rep>('report-query');
    const fight = real.fights.find((f) => f.difficulty === 10)!;
    const friendly = new Set(fight.friendlyPlayers ?? []);
    const players = real.masterData.actors.filter((a) => a.type === 'Player' && friendly.has(a.id));
    const byName = new Map<string, number>();
    for (const p of players) byName.set(p.name, (byName.get(p.name) ?? 0) + 1);
    for (const n of byName.values()) expect(n).toBe(1); // unique => no playerDetails needed

    const amb = load<Rep & { _synthetic: string }>('report-query-ambiguous-actor');
    expect(amb._synthetic).toMatch(/HAND-BUILT/);
    const af = new Set(amb.fights[0].friendlyPlayers ?? []);
    const ap = amb.masterData.actors.filter((a) => a.type === 'Player' && af.has(a.id));
    const dupName = ap.find((p, i) => ap.some((q, j) => i !== j && q.name === p.name && q.subType === p.subType));
    expect(dupName, 'synthetic fixture must contain a name+class collision').toBeDefined();
    // masterData carries no server field: exactly why the playerDetails fallback exists.
    expect('server' in (ap[0] as Record<string, unknown>)).toBe(false);
  });
});
