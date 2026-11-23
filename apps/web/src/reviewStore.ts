import { useEffect, useRef, useState } from 'react';
import type { ReviewToolKey, ReviewWindow } from '@raid/core';

/*
 * One cache of review windows for the whole Review section, keyed by tool, pull and incident, so a
 * tool or pull revisited costs nothing and the bump view can borrow a cached waves window's model.
 */

export type FetchReviewWindow = (
  pullId: number,
  tool: ReviewToolKey,
  opts: { fresh?: boolean; n?: number },
) => Promise<ReviewWindow>;

export interface WindowRequest {
  pullId: number;
  tool: ReviewToolKey;
  n?: number;
}

interface Entry {
  win?: ReviewWindow;
  error?: string;
}

export interface WindowStore {
  entries: Map<string, Entry>;
  inflight: Set<string>;
  /** The refresh generation the entries belong to. */
  seq: number;
  /** Keys asked for fresh: the first load of each after a refresh. */
  freshKeys: Set<string>;
}

export const newWindowStore = (): WindowStore => ({ entries: new Map(), inflight: new Set(), seq: 0, freshKeys: new Set() });

const keyOf = (r: WindowRequest) => `${r.tool}:${r.pullId}:${r.n ?? ''}`;

/** Pause before the one automatic retry of a failed window fetch. */
export const REVIEW_RETRY_MS = 1500;

/** Any cached window of a tool (e.g. a waves window, for its wave model). */
export function cachedWindow(store: WindowStore, tool: ReviewToolKey): ReviewWindow | undefined {
  for (const [k, e] of store.entries) if (k.startsWith(`${tool}:`) && e.win) return e.win;
  return undefined;
}

/**
 * The window for `req` (null asks for nothing). A refresh (`refreshSeq` bump) drops the cache and
 * refetches the current request fresh. A failed fetch retries once on its own before its error shows.
 */
export function useReviewWindow(
  store: WindowStore,
  fetchWindow: FetchReviewWindow,
  req: WindowRequest | null,
  refreshSeq: number,
): { win: ReviewWindow | null; loading: boolean; error: string | null } {
  const [, rerender] = useState(0);
  const key = req ? keyOf(req) : null;
  const reqRef = useRef(req);
  reqRef.current = req;

  if (store.seq !== refreshSeq) {
    store.seq = refreshSeq;
    store.entries.clear();
    store.freshKeys.clear();
    if (key) store.freshKeys.add(key);
  }

  useEffect(() => {
    const r = reqRef.current;
    if (!key || !r || store.entries.has(key) || store.inflight.has(key)) return;
    const fresh = store.freshKeys.delete(key);
    const seq = store.seq;
    store.inflight.add(key);
    rerender((n) => n + 1);
    const once = () => fetchWindow(r.pullId, r.tool, { fresh, ...(r.n != null ? { n: r.n } : {}) });
    once()
      .catch(async () => {
        await new Promise((res) => setTimeout(res, REVIEW_RETRY_MS));
        return once();
      })
      .then(
        (win) => seq === store.seq && store.entries.set(key, { win }),
        (e: unknown) => seq === store.seq && store.entries.set(key, { error: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => {
        store.inflight.delete(key);
        rerender((n) => n + 1);
      });
  }, [key, refreshSeq, store, fetchWindow]);

  const entry = key ? store.entries.get(key) : undefined;
  return { win: entry?.win ?? null, loading: key != null && store.inflight.has(key), error: entry?.error ?? null };
}
