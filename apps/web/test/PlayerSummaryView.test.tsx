import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PlayerLoadoutSummary, ReportMeta } from '@raid/core';
import raid from '../../server/test/fixtures/raid/damage-cache.json';
import { PlayerSummaryView } from '../src/components/PlayerSummaryView.js';

afterEach(() => vi.unstubAllGlobals());

it('requests the loadout projection and shows the player even without a gear snapshot', async () => {
  const { code, report: { title, startTime, endTime, masterData } } = raid;
  const report: ReportMeta = { code, title, startTime, endTime, ...masterData, encounters: [] };
  const { id, name, type } = raid.playerDetails.healers[0]!;
  const player: PlayerLoadoutSummary = { actorId: id, name, class: type, spec: 'Holy', role: 'healer' };
  const fetch = vi.fn(async (_url: string) => Response.json(player));
  vi.stubGlobal('fetch', fetch);

  render(<PlayerSummaryView report={report} actorId={id} onSelectPlayer={vi.fn()} onBack={vi.fn()} />);

  expect(await screen.findByText('Healer · Holy Priest')).toBeTruthy();
  expect(screen.queryByText('Loadout')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(fetch.mock.calls[0]![0], 'http://localhost');
  expect(url.pathname + url.search).toBe(`/api/reports/${code}/players/${id}/summary?loadout=1`);
});
