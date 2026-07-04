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
  byNode: Map<number, WclTalentSelection>,
  opts: { freeGranted: boolean },
): TalentTreeView {
  const minX = Math.min(...nodes.map((n) => n.posX));
  const minY = Math.min(...nodes.map((n) => n.posY));
  const views: TalentNodeView[] = nodes.map((n) => {
    const sel = byNode.get(n.id);
    // A selected choice node shows the chosen entry; otherwise the node's first entry stands in.
    const entry = (sel && n.entries?.find((e) => e.id === sel.id)) ?? n.entries?.[0];
    const maxRanks = n.maxRanks ?? entry?.maxRanks ?? 1;
    const rank = sel?.rank ?? (opts.freeGranted && n.freeNode ? maxRanks : 0);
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
    classTree: toView(classNodes, byNode, { freeGranted: true }),
    specTree: toView(specNodes, byNode, { freeGranted: true }),
    // Hero free nodes are granted by picking the subtree, which the player demonstrably did.
    heroTree: chosenHero.length ? toView(chosenHero, byNode, { freeGranted: true }) : undefined,
    heroTreeName: heroEntry?.name,
    backgroundAtlas,
    heroAtlas: heroEntry?.atlasMemberName,
  };
}
