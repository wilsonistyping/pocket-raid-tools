import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeathReport } from '@raid/core';
import { DeathDrawer } from '../src/components/DeathDrawer.js';

afterEach(cleanup);

// Coalesced Venom, The Coiled Altar. Two hits share a timestamp. Names anonymized.
const venom = { abilityId: 1282408, abilityName: 'Coalesced Venom', sourceName: "Zul'jan", sourceId: 316 };
const death: DeathReport = {
  key: '39:138:407511', pullId: 39, pullNumber: 3, actorId: 138, name: 'Priest', class: 'Priest',
  spec: 'Discipline', offsetMs: 407511, phase: 'P3', damageBreakdown: [], detailed: true,
  killingBlow: { ...venom, offsetMs: 407511, amount: 21359, absorbed: 339, overkill: 12297 },
  recentDamage: [
    { ...venom, offsetMs: 406944, msBeforeDeath: 567, amount: 0, absorbed: 33046 },
    { ...venom, offsetMs: 407311, msBeforeDeath: 200, amount: 13346, absorbed: 20076 },
    { ...venom, offsetMs: 407361, msBeforeDeath: 150, amount: 34101, absorbed: 344 },
    { ...venom, offsetMs: 407361, msBeforeDeath: 150, amount: 33541, absorbed: 338 },
    { ...venom, offsetMs: 407511, msBeforeDeath: 0, amount: 21359, absorbed: 339, overkill: 12297 },
  ],
  defenses: [
    { abilityId: 1022, name: 'Blessing of Protection', kind: 'external', state: 'active', fromActorName: 'Paladin' },
  ],
  signals: [
    { code: 'defensive_active', severity: 'info', label: 'Blessing of Protection was active' },
    { code: 'readiness_unknown', severity: 'info', label: 'Defensive readiness unknown' },
  ],
  preventability: 'unknown',
};
const props = { death, loading: false, error: null, onClose: vi.fn() };

describe('Death detail', () => {
  it('opens a skull before the list arrives and recovers when the first detail request fails', () => {
    const onRetry = vi.fn();
    const onClose = vi.fn();
    const pending = { ...props, death: null, onClose, onRetry };
    const { rerender } = render(<DeathDrawer {...pending} loading />);
    const frame = screen.getByRole('dialog');
    expect(document.activeElement).toBe(frame);
    expect(screen.getByRole('status')).toBeTruthy();
    rerender(<DeathDrawer {...pending} error="Could not reach the server at localhost. Is it running (pnpm dev:server)?" />);
    expect(screen.getByText('Can’t reach the server. Check your connection.')).toBeTruthy();
    expect(screen.queryByText(/pnpm/)).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    rerender(<DeathDrawer {...props} />);
    expect(screen.getByRole('dialog')).toBe(frame);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByText('Coalesced Venom').length).toBeGreaterThan(0);
  });

  it('replaces embedded hits with the full sequence, keeping simultaneous hits and full absorbs readable', () => {
    const summary = { ...death, detailed: false, recentDamage: death.recentDamage.slice(-1) };
    const { rerender } = render(<DeathDrawer {...props} death={summary} loading />);
    expect(screen.getByRole('status')).toBeTruthy();
    rerender(<DeathDrawer {...props} />);
    const table = within(screen.getByRole('table', { name: 'Recent hits' }));
    expect(table.getAllByRole('row')).toHaveLength(6);
    expect(table.getAllByText('0.150s')).toHaveLength(2);
    expect(table.getByRole('row', { name: /0.150s.*Zul'jan.*34,101.*344 absorbed/ })).toBeTruthy();
    expect(table.getByRole('row', { name: /0.150s.*Zul'jan.*33,541.*338 absorbed/ })).toBeTruthy();
    expect(table.getByRole('row', { name: /0.567s.*Zul'jan.*0 33,046 absorbed/ })).toBeTruthy();
    expect(screen.getByText('339')).toBeTruthy();
    expect(screen.getByText('12,297')).toBeTruthy();
    expect(screen.getByText('Active at impact')).toBeTruthy();
    expect(screen.getByText('External from Paladin')).toBeTruthy();
    expect(screen.getByText('Defensive readiness unknown')).toBeTruthy();
    expect(screen.queryByText(/was active/)).toBeNull();
  });

  it('marks the matching lethal hit even if another hit from the same ability follows', () => {
    const later = { ...venom, offsetMs: 407515, msBeforeDeath: 0, amount: 800 };
    const recentDamage = [
      { ...death.recentDamage.at(-1)!, msBeforeDeath: 4 },
      later,
    ];
    render(<DeathDrawer {...props} death={{ ...death, offsetMs: 407515, recentDamage }} />);
    expect(screen.getByRole('row', { name: /Killing blow, 4 ms before death.*21,359/ })).toBeTruthy();
    expect(screen.queryByRole('row', { name: /Killing blow.*800/ })).toBeNull();
  });

  it('marks only the resolved source instance and damage evidence among simultaneous equal hits', () => {
    const hit = { ...death.recentDamage.at(-1)!, sourceInstance: 2, unmitigated: 34000 };
    const recentDamage = [
      { ...hit, sourceInstance: 1 },
      { ...hit, absorbed: 42 },
      { ...hit, unmitigated: 34001 },
      { ...hit, sourceInstance: undefined },
      hit,
    ];
    render(<DeathDrawer {...props} death={{ ...death, killingBlow: hit, recentDamage }} />);
    const rows = screen.getAllByRole('row');
    expect(screen.getByRole('row', { name: /Killing blow.*339 absorbed/ })).toBe(rows.at(-1));
  });

  it('matches a lone embedded hit when only the death marker identifies the source', () => {
    const hit = { ...death.recentDamage.at(-1)!, sourceId: undefined };
    const killingBlow = { ...death.killingBlow!, sourceInstance: 2 };
    render(<DeathDrawer {...props} death={{ ...death, killingBlow, recentDamage: [hit] }} />);
    expect(screen.getByRole('row', { name: /Killing blow.*339 absorbed/ })).toBeTruthy();
  });

  it('shows when a spell was cast and what supports each possible option', () => {
    const evidence: DeathReport = {
      ...death,
      defenses: [
        { abilityId: 22842, name: 'Frenzied Regeneration', kind: 'personal', state: 'cast', sinceLastUseMs: 4055 },
        { abilityId: 1966, name: 'Feint', kind: 'personal', state: 'possible', sinceLastUseMs: 27981, cooldownMs: 15000 },
        { abilityId: 48792, name: 'Icebound Fortitude', kind: 'personal', state: 'possible', observedPull: 4 },
      ],
      signals: [{ code: 'possible_defensive', severity: 'info', label: 'Feint may have been ready' }],
    };
    render(<DeathDrawer {...props} death={evidence} />);
    expect(screen.getByText('Casts before impact')).toBeTruthy();
    expect(screen.getByText('4.055s')).toBeTruthy();
    expect(screen.getByText('Possibly ready')).toBeTruthy();
    expect(screen.getByText(/27.981s earlier.*15s/)).toBeTruthy();
    expect(screen.getByText(/pull 4 with the same talents/)).toBeTruthy();
    expect(screen.queryByText(/available|may have been ready|No-fault/i)).toBeNull();
  });

  it('leaves the cause and readiness unknown when the only record is a death marker', () => {
    const onCompare = vi.fn();
    const partial = { ...death, killingBlow: undefined, recentDamage: [], defenses: [] };
    render(<DeathDrawer {...props} death={partial} onCompare={onCompare} />);
    expect(screen.getByText('Unknown killing blow')).toBeTruthy();
    expect(screen.getByText('No recent damage recorded.')).toBeTruthy();
    expect(screen.getByText('Defensive readiness unknown')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Compare damage' })).toBeNull();
  });

  it('restricts no-fault explanations to the curated note', () => {
    const wipe: DeathReport = {
      ...death, preventability: 'no_fault',
      killingBlow: { abilityId: 1286276, abilityName: 'Terminate' },
      signals: [...death.signals.slice(0, 1),
        { code: 'no_fault', severity: 'info', label: 'No-fault', detail: 'Terminate follows a raid-wide wipe.' }],
    };
    render(<DeathDrawer {...props} death={wipe} />);
    expect(screen.getByText('No-fault')).toBeTruthy();
    expect(screen.getByText(/follows a raid-wide wipe/)).toBeTruthy();
    expect(screen.queryByText(/was active/)).toBeNull();
  });

  it('closes a missing death without offering retry or showing stale evidence', () => {
    const onClose = vi.fn();
    const error = `Death ${death.key} not found in encounter 3429`;
    render(<DeathDrawer {...props} error={error} onClose={onClose} onRetry={vi.fn()} />);
    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText('This death isn’t in the log.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText('Killing blow')).toBeNull();
    fireEvent.click(alert.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the summary and retry usable after a detail failure without inventing missing evidence', () => {
    const onRetry = vi.fn();
    const summary = { ...death, detailed: false, killingBlow: venom, defenses: [], recentDamage: [] };
    render(<DeathDrawer {...props} death={summary} error="Failed" onRetry={onRetry} />);
    expect(within(screen.getByRole('alert')).getByText('Couldn’t load full details.')).toBeTruthy();
    expect(screen.getByText('Coalesced Venom')).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(3);
    expect(screen.queryByText(/No recent damage|readiness unknown/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('navigates by death key across pulls and compares the selected death', () => {
    const onRelated = vi.fn();
    const onCompare = vi.fn();
    const previous = { ...death, key: '37:138:40115', pullId: 37, pullNumber: 1, offsetMs: 40115 };
    const related = [previous, { ...death, detailed: false }];
    render(<DeathDrawer {...props} related={related} onRelated={onRelated} onCompare={onCompare} />);
    fireEvent.click(screen.getByRole('button', { name: /Next death/ }));
    expect(onRelated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Previous death/ }));
    expect(onRelated).toHaveBeenCalledWith(previous);
    fireEvent.click(screen.getByRole('button', { name: 'Compare damage' }));
    expect(onCompare).toHaveBeenCalledWith(death);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledOnce();
  });
});
