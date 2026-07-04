/**
 * M4.0 talents — map a player's WCL `combatantInfo.talentTree` selections ({ id: entryId, rank,
 * nodeID }) onto a trait-tree dataset (Raidbots talents.json shape) to produce renderable trees.
 *
 * Pure and dataset-driven: names/icons/spell ids/positions all come from the versioned community
 * dataset, never model memory (CLAUDE.md sourcing rule). The server fetches/caches the dataset;
 * this module only joins.
 */

import type { PlayerTalents, TalentNodeView, TalentTreeView } from './types.js';

/** One selected talent as WCL reports it (raw combatantinfo `talentTree` entry). */
export interface WclTalentSelection {
  /** Trait ENTRY id (picks the side of a choice node). */
  id: number;
  rank: number;
  nodeID: number;
}

// ---- Raidbots talents.json shapes (the subset we read) ---------------------

export interface RaidbotsEntry {
  id: number;
  name?: string;
  spellId?: number;
  icon?: string;
  maxRanks?: number;
  /** 'active' | 'passive' | 'subtree' — drives the node shape (square/circle). */
  type?: string;
  /** Hero-subtree selection entries carry these instead of a spell. */
  traitSubTreeId?: number;
  nodes?: number[];
  /** Hero subtree entries: the game atlas name of the tree's circular badge art. */
  atlasMemberName?: string;
}

export interface RaidbotsNode {
  id: number;
  name?: string;
  type?: string; // 'single' | 'choice' | 'subtree'
  posX: number;
  posY: number;
  maxRanks?: number;
  /** Granted automatically with its (sub)tree — no point spent, still "on". */
  freeNode?: boolean;
  entryNode?: boolean;
  subTreeId?: number;
  next?: number[];
  entries?: RaidbotsEntry[];
}

export interface RaidbotsSpec {
  className?: string;
  specName?: string;
  specId: number;
  classNodes?: RaidbotsNode[];
  specNodes?: RaidbotsNode[];
  heroNodes?: RaidbotsNode[];
  subTreeNodes?: RaidbotsNode[];
  /** The game's canonical node iteration order — what the import/export string serializes over. */
  fullNodeOrder?: number[];
}

/** Dataset grid step: node positions are laid out on 600-unit cells. */
const CELL_UNITS = 600;

/**
 * A renderable node has something to show. The datasets carry occasional hidden junk nodes (e.g.
 * Evoker spec node 93196: empty name, nameless entry, no edges, parked at an extreme position)
 * which would both draw a "?" and corrupt the tree's origin normalization — drop them.
 */
function isRealNode(n: RaidbotsNode): boolean {
  return !!n.entries?.some((e) => e.name || e.spellId);
}

function toView(
  nodes: RaidbotsNode[],
  selsByNode: Map<number, WclTalentSelection[]>,
  opts: { freeGranted: boolean },
): TalentTreeView {
  const minX = Math.min(...nodes.map((n) => n.posX));
  const minY = Math.min(...nodes.map((n) => n.posY));
  const views: TalentNodeView[] = nodes.map((n) => {
    // Tiered (apex) nodes arrive from WCL as one selection PER TIER ENTRY (e.g. ranks 1+2+1 on
    // one node) — the node's points are the sum. Every other node type has a single selection.
    const sels = selsByNode.get(n.id);
    const sel = sels?.[0];
    // A selected choice node shows the chosen entry; a tiered node shows its first (apex) entry,
    // not whichever tier happened to be reported last; otherwise the first entry stands in.
    const entry =
      (n.type !== 'tiered' && sel && n.entries?.find((e) => e.id === sel.id)) || n.entries?.[0];
    const maxRanks = n.maxRanks ?? entry?.maxRanks ?? 1;
    const picked = sels?.reduce((sum, s) => sum + s.rank, 0) ?? 0;
    const rank = picked > 0 ? Math.min(picked, maxRanks) : opts.freeGranted && n.freeNode ? maxRanks : 0;
    return {
      nodeId: n.id,
      name: entry?.name ?? n.name ?? `Node ${n.id}`,
      icon: entry?.icon,
      spellId: entry?.spellId,
      rank,
      maxRanks,
      type: n.type ?? 'single',
      entryType: entry?.type,
      choices:
        n.type === 'choice'
          ? n.entries?.map((e) => ({ name: e.name ?? '', icon: e.icon, spellId: e.spellId }))
          : undefined,
      x: (n.posX - minX) / CELL_UNITS,
      y: (n.posY - minY) / CELL_UNITS,
      next: n.next ?? [],
    };
  });
  return {
    nodes: views,
    maxX: Math.max(...views.map((v) => v.x)),
    maxY: Math.max(...views.map((v) => v.y)),
  };
}

// ---- In-game import/export string ------------------------------------------
//
// Blizzard's loadout serialization (ClassTalentImportExport / ExportUtil): a bit stream packed
// LSB-first, 6 bits per base64 character. Header = serialization version (8 bits) + specID
// (16 bits) + a 128-bit tree hash (all-zero = "don't validate", which the game accepts). Body =
// one record per node of the tree in `fullNodeOrder`: selected bit; if selected, purchased bit
// (0 = free/granted); if purchased, partial-rank bit (+6-bit rank), choice bit (+2-bit entry
// index).

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// The game-side format version (LOADOUT_SERIALIZATION_VERSION). Bump here if in-game import
// starts rejecting generated strings after a major patch.
const SERIALIZATION_VERSION = 2;

class BitWriter {
  private cur = 0;
  private nbits = 0;
  private out = '';

  add(width: number, value: number): void {
    this.cur |= value << this.nbits;
    this.nbits += width;
    while (this.nbits >= 6) {
      this.out += B64_ALPHABET[this.cur & 63];
      this.cur >>>= 6;
      this.nbits -= 6;
    }
  }

  finish(): string {
    if (this.nbits > 0) this.out += B64_ALPHABET[this.cur & 63];
    return this.out;
  }
}

function buildExportCode(
  spec: RaidbotsSpec,
  byNode: Map<number, WclTalentSelection>,
  chosenSubTreeId: number | undefined,
): string | undefined {
  const order = spec.fullNodeOrder;
  if (!order?.length) return undefined;
  const nodeById = new Map(
    [
      ...(spec.classNodes ?? []),
      ...(spec.specNodes ?? []),
      ...(spec.heroNodes ?? []),
      ...(spec.subTreeNodes ?? []),
    ].map((n) => [n.id, n]),
  );

  const w = new BitWriter();
  w.add(8, SERIALIZATION_VERSION);
  w.add(16, spec.specId);
  for (let i = 0; i < 16; i++) w.add(8, 0); // zero tree hash: import skips validation

  for (const id of order) {
    const node = nodeById.get(id);
    if (!node) {
      // Nodes of the class tree not visible to this spec: present in the game's order, never
      // selectable here — serialized as unselected.
      w.add(1, 0);
      continue;
    }

    const sel = byNode.get(id);
    // Free nodes are granted with their (sub)tree, never purchased — encoding them as purchased
    // would make the string invalid in-game even if WCL echoes them as selections.
    const granted =
      !!node.freeNode && (node.subTreeId == null || node.subTreeId === chosenSubTreeId);

    let purchased = false;
    let rank = 0;
    let entryIndex = -1;
    if (node.type === 'subtree') {
      // The hero-tree selection node: encode the chosen subtree as its choice entry.
      entryIndex = node.entries?.findIndex((e) => e.traitSubTreeId === chosenSubTreeId) ?? -1;
      purchased = entryIndex >= 0;
      rank = 1;
    } else if (sel && !granted) {
      purchased = true;
      rank = sel.rank;
      if (node.type === 'choice') {
        entryIndex = Math.max(0, node.entries?.findIndex((e) => e.id === sel.id) ?? 0);
      }
    }

    const selected = purchased || granted;
    w.add(1, selected ? 1 : 0);
    if (!selected) continue;
    w.add(1, purchased ? 1 : 0);
    if (!purchased) continue;
    const maxRanks = node.maxRanks ?? node.entries?.[0]?.maxRanks ?? 1;
    const partial = rank > 0 && rank < maxRanks;
    w.add(1, partial ? 1 : 0);
    if (partial) w.add(6, rank);
    w.add(1, entryIndex >= 0 ? 1 : 0);
    if (entryIndex >= 0) w.add(2, entryIndex);
  }
  return w.finish();
}

/**
 * Join a spec's dataset tree with the player's selections. Returns undefined when the join is
 * clearly wrong (almost nothing matches — e.g. a dataset from a different game version), so the
 * caller omits the band instead of rendering an empty tree.
 */
export function buildPlayerTalents(
  spec: RaidbotsSpec,
  selections: WclTalentSelection[],
): PlayerTalents | undefined {
  if (!selections.length) return undefined;
  const byNode = new Map(selections.map((s) => [s.nodeID, s]));
  // Tiered nodes report one selection per tier entry — keep them ALL for the tree render.
  const selsByNode = new Map<number, WclTalentSelection[]>();
  for (const s of selections) {
    const list = selsByNode.get(s.nodeID);
    if (list) list.push(s);
    else selsByNode.set(s.nodeID, [s]);
  }

  const classNodes = (spec.classNodes ?? []).filter(isRealNode);
  const specNodes = (spec.specNodes ?? []).filter(isRealNode);
  const heroNodes = (spec.heroNodes ?? []).filter(isRealNode);
  if (!classNodes.length || !specNodes.length) return undefined;

  // Sanity: the selections must actually live in this tree.
  const known = new Set([...classNodes, ...specNodes, ...heroNodes, ...(spec.subTreeNodes ?? [])].map((n) => n.id));
  const matched = selections.filter((s) => known.has(s.nodeID)).length;
  if (matched < selections.length / 2) return undefined;

  // The chosen hero subtree: the one whose nodes the player actually selected.
  const chosenSubTreeId = heroNodes.find((n) => n.subTreeId != null && byNode.has(n.id))?.subTreeId;
  const chosenHero = chosenSubTreeId != null ? heroNodes.filter((n) => n.subTreeId === chosenSubTreeId) : [];
  const heroEntry = spec.subTreeNodes
    ?.flatMap((n) => n.entries ?? [])
    .find((e) => e.traitSubTreeId === chosenSubTreeId);

  // Splash-art atlas names, derived from the dataset's own class/spec names (e.g.
  // "Beast Mastery Hunter" -> "talents-background-hunter-beastmastery").
  const slug = (s?: string) => s?.toLowerCase().replace(/[^a-z]/g, '') ?? '';
  const backgroundAtlas =
    spec.className && spec.specName
      ? `talents-background-${slug(spec.className)}-${slug(spec.specName)}`
      : undefined;

  return {
    classTree: toView(classNodes, selsByNode, { freeGranted: true }),
    specTree: toView(specNodes, selsByNode, { freeGranted: true }),
    // Hero free nodes are granted by picking the subtree, which the player demonstrably did.
    heroTree: chosenHero.length ? toView(chosenHero, selsByNode, { freeGranted: true }) : undefined,
    heroTreeName: heroEntry?.name,
    backgroundAtlas,
    heroAtlas: heroEntry?.atlasMemberName,
    exportCode: buildExportCode(spec, byNode, chosenSubTreeId),
  };
}
