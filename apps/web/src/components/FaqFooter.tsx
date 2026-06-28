import { useState, type ReactNode } from 'react';
import type { Preventability } from '@raid/core';
import { PREVENTABILITY_META } from './DeathDrawer.js';

/** Same label order the Deaths filter uses (best → worst → no-fault → unscorable). */
const PREV_ORDER: Preventability[] = ['likely', 'partly', 'unlikely', 'no_fault', 'unknown'];

/** Plain-language gloss per label (the longer form of each `PREVENTABILITY_META` hint). */
const PREV_EXPLAIN: Record<Preventability, string> = {
  likely: 'A personal defensive or immunity was off cooldown and unused on a survivable hit.',
  partly: 'Shared call: a one-shot you held a tool for, a chip death with no dominant hit, or no external received.',
  unlikely: "Unlikely to survive this. Personals already used or on cooldown, not chip damage, or externals wouldn't have helped.",
  no_fault: 'A curated, encounter-specific wipe mechanic (someone else failing a mechanic and killing the raid). Who it kills first is luck, not a personal mistake, so it is exempted rather than blamed on the victim.',
  unknown: 'No personal defensives tracked for this class yet, so no verdict is asserted.',
};

interface FaqEntry {
  id: string;
  question: string;
  answer: ReactNode;
}

/**
 * The FAQ knowledge base. This footer is intentionally general-purpose: add a `{ id, question,
 * answer }` entry here and it renders as a new accordion item; nothing else needs to change.
 */
const FAQ_ENTRIES: FaqEntry[] = [
  {
    id: 'preventability',
    question: 'How is death preventability classified?',
    answer: (
      <>
        <p className="faq-lead">
          Each death is scored from the killing blow and its overkill (the WCL Deaths table), the player's casts, and a{' '}
          <strong>versioned ability taxonomy</strong> (each defensive's category and cooldown).
          Availability is read only from that taxonomy; where coverage is thin the verdict is{' '}
          <em>Unknown</em>.
        </p>

        <dl className="faq-prev">
          {PREV_ORDER.map((p) => (
            <div key={p} className="faq-prev-row">
              <dt className={`faq-prev-label ${PREVENTABILITY_META[p].cls}`}>
                {PREVENTABILITY_META[p].label}
              </dt>
              <dd className="faq-prev-text">{PREV_EXPLAIN[p]}</dd>
            </div>
          ))}
        </dl>

        <p className="faq-note">
          Each verdict is justified per death under <strong>Why</strong>. Coverage depends on the
          taxonomy; extend it via <strong>Abilities</strong>.
        </p>
      </>
    ),
  },
];

/**
 * Global app footer: a collapsible, general-purpose FAQ. Default-collapsed to a slim bar; opening
 * it reveals the entries as an accordion (the first expanded by default). Chrome stays grayscale
 * and square (DESIGN.md); preventability labels render with their real `prev-*` shade so the
 * legend matches the Deaths list/drawer.
 */
export function FaqFooter() {
  const [open, setOpen] = useState(false);
  // First entry expanded by default so a single-entry FAQ reads as one panel, not a nested click.
  const [openIds, setOpenIds] = useState<Set<string>>(
    () => new Set(FAQ_ENTRIES.length ? [FAQ_ENTRIES[0]!.id] : []),
  );

  function toggleEntry(id: string) {
    setOpenIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  return (
    <footer className="app-footer">
      <button
        type="button"
        className="faq-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="faq-caret" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        <span className="faq-eyebrow">FAQ</span>
      </button>

      {open && (
        <div className="faq-body">
          <dl className="faq-list">
            {FAQ_ENTRIES.map((entry) => {
              const expanded = openIds.has(entry.id);
              return (
                <div key={entry.id} className={`faq-item${expanded ? ' is-open' : ''}`}>
                  <dt>
                    <button
                      type="button"
                      className="faq-q"
                      aria-expanded={expanded}
                      onClick={() => toggleEntry(entry.id)}
                    >
                      <span className="faq-caret" aria-hidden>
                        {expanded ? '▾' : '▸'}
                      </span>
                      {entry.question}
                    </button>
                  </dt>
                  {expanded && <dd className="faq-a">{entry.answer}</dd>}
                </div>
              );
            })}
          </dl>
        </div>
      )}
    </footer>
  );
}
