import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CooldownUse, EncounterCooldownTimeline, ReportMeta } from '@raid/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api.js';
import { EncounterView } from '../src/components/EncounterView.js';

// The jsdom VM exposes Response but omits the Web Streams constructor.
const { ReadableStream } = await vi.importActual<Pick<typeof globalThis, 'ReadableStream'>>('node:stream/web');

// Synthetic, deliberately small stream. Pull 1 is the longest and has the boss reference.
const ref = { encounterID: 3183, difficulty: 5 };
const report: ReportMeta = {
  code: 'STREAMTEST00', title: 'Raid', startTime: 100, endTime: 500_000, playersDeferred: true,
  actors: [], abilities: [],
  encounters: [{ ...ref, name: 'Boss', kind: 'raid', pulls: [11, 12, 13, 14].map((id, i) => ({
    ...ref, id, name: 'Boss', startTime: i * 140_000, endTime: i * 140_000 + (i === 0 ? 120_000 : 60_000),
    kill: false, fightPercentage: 20, friendlyPlayers: [7, 8],
  })) }],
};

function timeline(partial: boolean, offset = 30_000): EncounterCooldownTimeline {
  return {
    encounterID: ref.encounterID, encounterName: 'Boss', bossRowSource: 'curated',
    pulls: report.encounters[0]!.pulls.map(({ id, endTime, startTime }, i) => {
      const cast: CooldownUse = {
        pullId: id, actorId: 7, abilityId: 22812, abilityName: 'Barkskin', offsetMs: offset,
        category: 'defensive_personal', lane: 'defensive',
      };
      const ready = !partial || i >= 2;
      return {
        pullId: id, pullNumber: i + 1, label: 'Pull ' + (i + 1), kill: false, fightPercentage: 20,
        durationMs: endTime - startTime, phases: [],
        bossUses: ready ? [{ ...cast, actorId: 22, abilityId: 999, abilityName: 'Mechanic' }] : [],
        players: [7, 8].map((actorId) => ({
          actorId, name: actorId === 7 ? 'Áster' : 'Birch', class: 'Druid', role: 'tank' as const,
          uses: ready ? [{ ...cast, actorId }] : [],
        })),
      };
    }),
  };
}

const preview = { type: 'preview', timeline: { ...timeline(true), readyPullIds: [13, 14] } };
const full = { type: 'complete', timeline: timeline(false) };
const line = (frame: unknown) => JSON.stringify(frame) + '\n';

function fixture() {
  const encoder = new TextEncoder();
  let channel!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { channel = controller; } });
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith('/api/abilities')) return Response.json([]);
    if (url.includes('fresh=1')) return Response.json(timeline(false, 15_000));
    return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
  });
  vi.stubGlobal('fetch', fetch);
  return {
    fetch, channel,
    send: (text: string) => channel.enqueue(encoder.encode(text)),
    finish() { channel.enqueue(encoder.encode(line(full))); channel.close(); },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('cooldown transport', () => {
  it('reads a split player name and multiple frames in one chunk', async () => {
    const { channel } = fixture();
    const onPreview = vi.fn();
    const result = api.encounterCooldowns(report.code, ref, { onPreview });
    const data = new TextEncoder().encode(line(preview) + line(full));
    const mid = data.indexOf(0xc3) + 1;
    expect(mid).toBeGreaterThan(1);
    channel.enqueue(data.slice(0, mid));
    channel.enqueue(data.slice(mid));
    channel.close();
    expect(await result).toEqual(full.timeline);
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(preview.timeline);
  });

  it.each([
    ['a truncated stream', line(preview)],
    ['a broken frame', line(preview) + '{"type":"complete"'],
    ['an unrelated timeline', line(preview) + line({ type: 'complete', timeline: { ...full.timeline, pulls: [] } })],
    ['a repeated preview', line(preview) + line(preview)],
    ['a partial response labeled complete', line(preview) + line({ ...preview, type: 'complete' })],
  ])('rejects %s', async (_, text) => {
    const { send, channel } = fixture();
    const result = api.encounterCooldowns(report.code, ref, { onPreview: vi.fn() });
    send(text);
    channel.close();
    await expect(result).rejects.toThrow(/Refresh/);
  });
});

describe('early raid pulls', () => {
  it('keeps the player, filters and full time scale without calling an unloaded row empty', async () => {
    const { send, finish, fetch } = fixture();
    render(<EncounterView encounter={ref} report={report} onSelectEncounter={vi.fn()} />);
    await act(async () => send(line(preview)));
    await screen.findByRole('status', { name: '2 of 4 pulls loaded' });
    const row = (id: string) => document.querySelector('[data-timeline-row="' + id + '"]')!;
    const mark = '.tl-cast[data-ability-id="22812"]';
    expect(row('11').getAttribute('aria-busy')).toBe('true');
    expect(row('11').textContent).not.toContain('no tracked casts');
    expect(row('boss').querySelector('.tl-cast')).toBeNull();
    expect(row('14').textContent).toContain('#4');
    expect(row('14').querySelector<HTMLElement>(mark)?.style.left).toBe('25%');
    fireEvent.click(screen.getByTitle(/Birch ·/));
    const toggle = () => fireEvent.click(document.querySelector('.ph-ability[data-ability-id="22812"]')!);
    toggle();
    expect(document.querySelector(mark)).toBeNull();
    await act(async () => finish());
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(row('boss').querySelector('.tl-cast')).toBeTruthy();
    expect(document.querySelector('.roster-row.is-active')?.textContent).toContain('Birch');
    expect(document.querySelector(mark)).toBeNull();
    toggle();
    expect(document.querySelectorAll(mark)).toHaveLength(4);
    expect(row('14').querySelector<HTMLElement>(mark)?.style.left).toBe('25%');
    expect(fetch.mock.calls.filter(([url]) => url.includes('/cooldowns'))).toHaveLength(1);
  });

  it('keeps a pull link selected across both frames', async () => {
    const { send, finish, fetch } = fixture();
    render(<EncounterView encounter={ref} report={report} initialSection="byPull" initialPullId={13} onSelectEncounter={vi.fn()} />);
    await act(async () => send(line(preview)));
    await screen.findByRole('status', { name: '2 of 4 pulls loaded' });
    expect(fetch.mock.calls.find(([url]) => url.includes('/cooldowns'))?.[0]).toContain('stream=1&pullId=13');
    expect(document.querySelector('.pull-row.is-active')?.textContent).toContain('#3');
    expect(document.querySelectorAll('.tl-cast')).toHaveLength(3);
    await act(async () => finish());
    expect(document.querySelector('.pull-row.is-active')?.textContent).toContain('#3');
  });

  it('keeps a useful preview on failure and recovers through a full JSON refresh', async () => {
    const { send, channel, fetch } = fixture();
    render(<EncounterView encounter={ref} report={report} onSelectEncounter={vi.fn()} />);
    await act(async () => send(line(preview)));
    await screen.findByRole('status', { name: '2 of 4 pulls loaded' });
    send(line({ type: 'error', error: 'Couldn’t load the remaining pulls. Refresh to retry.' }));
    channel.close();
    await screen.findByText(/Couldn’t load the remaining pulls/);
    expect(document.querySelectorAll('.tl-cast')).toHaveLength(2);
    fireEvent.click(screen.getByTitle(/Re-fetch this encounter/));
    await waitFor(() => expect(document.querySelector('.tl-progress')).toBeNull());
    expect(document.querySelectorAll('.tl-cast')).toHaveLength(5);
    expect(document.querySelector('.banner.error')).toBeNull();
    expect(fetch.mock.calls.find(([url]) => url.includes('fresh=1'))?.[0]).not.toContain('stream=1');
  });

  it('ignores a superseded stream even if its fetch implementation ignores abort', async () => {
    const { send, finish, fetch } = fixture();
    render(<EncounterView encounter={ref} report={report} onSelectEncounter={vi.fn()} />);
    await act(async () => send(line(preview)));
    await screen.findByRole('status', { name: '2 of 4 pulls loaded' });
    fireEvent.click(screen.getByTitle(/Re-fetch this encounter/));
    await waitFor(() => expect(document.querySelector('.tl-progress')).toBeNull());
    expect(fetch.mock.calls.find(([url]) => url.includes('stream=1'))?.[1]?.signal?.aborted).toBe(true);
    await act(async () => finish());
    expect(document.querySelector<HTMLElement>('.tl-cast')?.style.left).toBe('12.5%');
  });
});
