import { useRef, useState } from 'react';
import type { PlayerTalents, TalentNodeView, TalentTreeView } from '@raid/core';
import { usePointerKind } from '../responsive.js';
import { atlasUrl } from '../wow.js';
import { spellLink, tapOpensTooltip } from '../wowhead.js';
import { Sheet } from './Sheet.js';
import { SpellIcon } from './SpellIcon.js';
import { SpellCard } from './SpellTooltip.js';
import type { SpellTooltipHandle } from './SpellTooltip.js';
import { ICON } from '../tokens.js';

/**
 * The M4.0 talent panes (class / hero / spec, mirroring the WCL reference order): every node of
 * the tree drawn at its dataset grid position with connecting edges, selected nodes in full
 * color, unselected dimmed to grayscale (color = data: what the player actually picked). Node
 * identity (name/icon/spell) comes from the dataset join server-side; hovering a node shows the
 * shared Wowhead spell tooltip.
 *
 * Node silhouettes mirror the in-game grammar — data, not decoration: circle = passive,
 * square = active ability, octagon = choice node. Unpicked choice nodes show both entry icons
 * split left/right (the in-game "expandable" render); picked ones show the chosen entry.
 *
 * Splash art mirrors the in-game panel: one wide `talents-background-<class>-<spec>` atlas image
 * whose LEFT half backs the class pane and RIGHT half the spec pane. The hero pane between them
 * carries a heavily blurred center slice of the same image under a glass wash, so the three
 * panes read as one continuous artwork. Art is artwork — data, not chrome — layered under a dark
 * wash so the icons stay legible; a 404 simply leaves the plain panel surface.
 *
 * The hero pane can collapse to just its choice nodes (the decisions that vary between players);
 * everything else in a hero tree is granted by picking the subtree.
 */

const CELL = 38; // px per dataset grid cell
const RING = 2; // shape border thickness (the tt-shape padding; keep in sync with .tt-shape)

/** The collapse toggle glyph, mirroring the in-game pane: open eye = reveal the full tree,
 *  slashed eye = hide the granted nodes (the icon shows the action, not the state). */
function EyeIcon({ off }: { off?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2.2" />
      {off && <line x1="2.5" y1="13.5" x2="13.5" y2="2.5" />}
    </svg>
  );
}

function nodeShape(n: TalentNodeView): 'octagon' | 'square' | 'circle' {
  if (n.type === 'choice') return 'octagon';
  return n.entryType === 'active' ? 'square' : 'circle';
}

function isChoice(n: TalentNodeView): boolean {
  return n.type === 'choice' && (n.choices?.length ?? 0) > 1;
}

/**
 * Choice-node context for the tooltip/inspect card: every selectable option with the picked one
 * marked, so a picked octagon still tells you what the alternative was (mobile + desktop).
 * `shownId` is the option whose Wowhead tooltip is open; the OTHER option becomes a button that
 * swaps to that ability via `onPick`. On phones both are links, each opening its own tooltip.
 */
function choiceHeader(
  n: TalentNodeView,
  onPick?: (spellId: number) => void,
  shownId?: number,
): React.ReactNode {
  if (!isChoice(n)) return undefined;
  return (
    <div className="tt-choice-head">
      {n.choices!.map((c, i) => {
        const picked = n.rank > 0 && c.spellId === n.spellId;
        const shown = shownId != null && c.spellId === shownId;
        const cls = `tt-choice-opt${picked ? ' is-picked' : ''}${shown ? ' is-shown' : ''}`;
        const body = (
          <>
            <SpellIcon slug={c.icon} size={ICON.sm} title={c.name} />
            <span className="tt-choice-opt-name">{c.name}</span>
            {picked && <span className="tt-choice-opt-mark">✓ Picked</span>}
          </>
        );
        if (c.spellId != null && tapOpensTooltip()) {
          return (
            <a key={i} className={cls} {...spellLink(c.spellId)} target="_blank" rel="noopener noreferrer">
              {body}
            </a>
          );
        }
        return onPick && !shown && c.spellId != null ? (
          <button
            key={i}
            type="button"
            className={cls}
            onClick={() => onPick(c.spellId!)}
          >
            {body}
          </button>
        ) : (
          <span key={i} className={cls}>
            {body}
          </span>
        );
      })}
    </div>
  );
}

/** The shaped icon + rank badge for one node (shared by the grid and the collapsed hero list). */
function NodeIcon({
  n,
  anchorProps,
  onInspect,
  onPin,
  style,
}: {
  n: TalentNodeView;
  anchorProps: SpellTooltipHandle['anchorProps'];
  /** Coarse pointers: tap-to-inspect (hover does not exist there); undefined on fine. */
  onInspect?: (n: TalentNodeView) => void;
  /** Fine pointers: click pins the hover tooltip open (choice header included); undefined on
   *  coarse. `spellId` overrides the shown entry — a choice-option swap from the header. */
  onPin?: (n: TalentNodeView, el: HTMLElement, spellId?: number) => void;
  style?: React.CSSProperties;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  // An unpicked choice node shows both options split; a picked one shows the chosen entry.
  const both = isChoice(n) && n.rank === 0;
  // On phones a tap on a lone talent goes straight to its tooltip: a sheet would have nothing in it.
  const link = onInspect && n.spellId != null && !isChoice(n) && tapOpensTooltip();
  const onClick =
    n.spellId == null || link
      ? undefined
      : onInspect
        ? () => onInspect(n)
        : onPin
          ? (e: React.MouseEvent) => onPin(n, e.currentTarget as HTMLElement)
          : undefined;
  // Hover-tooltip header: clicking the other choice option pins the tooltip on THAT ability,
  // anchored to this node (the pin path rebuilds its own header for further swaps).
  const header =
    n.spellId != null
      ? choiceHeader(
          n,
          onPin
            ? (sid) => {
                if (elRef.current) onPin(n, elRef.current, sid);
              }
            : undefined,
          n.spellId,
        )
      : undefined;
  return (
    <div
      ref={elRef}
      className={`tt-node tt-node--${nodeShape(n)}${n.rank > 0 ? ' is-picked' : ''}`}
      style={style}
      {...(n.spellId != null ? anchorProps(n.spellId, header) : {})}
      onClick={onClick}
    >
      <span className="tt-shape">
        <span className="tt-inner">
          {both ? (
            <span className="tt-choice" style={{ width: ICON.node, height: ICON.node }}>
              {n.choices!.slice(0, 2).map((c, i) => (
                <span key={i} className="tt-choice-half">
                  <SpellIcon slug={c.icon} size={ICON.node} title={c.name} />
                </span>
              ))}
            </span>
          ) : (
            <SpellIcon slug={n.icon} size={ICON.node} title={n.name} />
          )}
        </span>
      </span>
      {n.type === 'choice' && (
        <>
          <span className="tt-caret tt-caret--l" aria-hidden="true" />
          <span className="tt-caret tt-caret--r" aria-hidden="true" />
        </>
      )}
      {n.rank > 0 && n.maxRanks > 1 && <span className="tt-rank">{n.rank}</span>}
      {link && (
        <a
          className="tt-node-link"
          {...spellLink(n.spellId!)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={n.name}
        />
      )}
    </div>
  );
}

function TreePane({
  tree,
  label,
  anchorProps,
  onInspect,
  onPin,
  side,
  backgroundAtlas,
  choicesOnly,
  children,
}: {
  tree: TalentTreeView;
  label: string;
  anchorProps: SpellTooltipHandle['anchorProps'];
  onInspect?: (n: TalentNodeView) => void;
  onPin?: (n: TalentNodeView, el: HTMLElement, spellId?: number) => void;
  /** Which half of the shared background image this pane shows (hero pane: neither — glass). */
  side?: 'left' | 'right';
  backgroundAtlas?: string;
  /** Hero pane: render only the tree's choice nodes as a vertical stack. */
  choicesOnly?: boolean;
  /** Extra content above the canvas (the hero badge art / collapse toggle). */
  children?: React.ReactNode;
}) {
  const width = (tree.maxX + 1) * CELL;
  const height = (tree.maxY + 1) * CELL;
  const center = (v: number) => v * CELL + CELL / 2;
  const byId = new Map(tree.nodes.map((n) => [n.nodeId, n]));
  const choiceNodes = choicesOnly
    ? [...tree.nodes]
        .filter((n) => n.type === 'choice')
        .sort((a, b) => a.y - b.y || a.x - b.x)
    : undefined;

  return (
    <div
      className={`tt-pane${side ? ` tt-pane--${side}` : ' tt-pane--hero'}`}
      style={
        backgroundAtlas
          ? ({ '--tt-bg': `url(${atlasUrl(backgroundAtlas)})` } as React.CSSProperties)
          : undefined
      }
    >
      <div className="tt-label">{label}</div>
      {children}
      {choiceNodes ? (
        <div className="tt-hero-choices">
          {choiceNodes.map((n) => (
            <NodeIcon key={n.nodeId} n={n} anchorProps={anchorProps} onInspect={onInspect} onPin={onPin} />
          ))}
        </div>
      ) : (
        <div className="tt-canvas" style={{ width, height }}>
          <svg className="tt-edges" width={width} height={height} aria-hidden="true">
            {tree.nodes.flatMap((n) =>
              n.next
                .map((id) => byId.get(id))
                .filter((m) => !!m)
                .map((m) => (
                  <line
                    key={`${n.nodeId}-${m!.nodeId}`}
                    x1={center(n.x)}
                    y1={center(n.y)}
                    x2={center(m!.x)}
                    y2={center(m!.y)}
                    className={n.rank > 0 && m!.rank > 0 ? 'tt-edge is-active' : 'tt-edge'}
                  />
                )),
            )}
          </svg>
          {tree.nodes.map((n) => (
            <NodeIcon
              key={n.nodeId}
              n={n}
              anchorProps={anchorProps}
              onInspect={onInspect}
              onPin={onPin}
              style={{
                position: 'absolute',
                left: center(n.x) - ICON.node / 2 - RING,
                top: center(n.y) - ICON.node / 2 - RING,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function TalentTrees({
  talents,
  anchorProps,
  pin,
}: {
  talents: PlayerTalents;
  anchorProps: SpellTooltipHandle['anchorProps'];
  pin?: SpellTooltipHandle['pin'];
}) {
  const [heroChoicesOnly, setHeroChoicesOnly] = useState(false);
  // Touch: hover does not exist, so a tap opens the node's spell card (with the choice-node
  // options header) in the shared inspect sheet — same pattern as the timeline casts. `spellId`
  // tracks which option's card the sheet shows (tapping the other option in the header swaps it).
  const pointerKind = usePointerKind();
  const [inspect, setInspect] = useState<{ n: TalentNodeView; spellId: number } | null>(null);
  const onInspect =
    pointerKind === 'coarse'
      ? (n: TalentNodeView) => setInspect({ n, spellId: n.spellId! })
      : undefined;
  // Fine pointers: clicking a node pins its tooltip open — the spell card plus, on choice nodes,
  // the options header with the picked side marked — so it holds still to read/compare. Clicking
  // the other option in the header re-pins on that ability (pinAs recurses so swaps keep working).
  const onPin =
    pointerKind !== 'coarse' && pin
      ? (n: TalentNodeView, el: HTMLElement, spellId = n.spellId!) => {
          const pinAs = (sid: number): void => pin(sid, el, choiceHeader(n, pinAs, sid));
          pinAs(spellId);
        }
      : undefined;
  return (
    <div className="tt">
      <TreePane
        tree={talents.classTree}
        label="Class"
        side="left"
        backgroundAtlas={talents.backgroundAtlas}
        anchorProps={anchorProps}
        onInspect={onInspect}
        onPin={onPin}
      />
      {talents.heroTree && (
        <TreePane
          tree={talents.heroTree}
          label={talents.heroTreeName ?? 'Hero'}
          backgroundAtlas={talents.backgroundAtlas}
          anchorProps={anchorProps}
          onInspect={onInspect}
          onPin={onPin}
          choicesOnly={heroChoicesOnly}
        >
          {talents.heroAtlas && (
            <img
              className="tt-hero-art"
              src={atlasUrl(talents.heroAtlas)}
              alt=""
              draggable={false}
              onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')}
            />
          )}
          <button
            type="button"
            className="tt-hero-toggle"
            onClick={() => setHeroChoicesOnly((v) => !v)}
            aria-label={heroChoicesOnly ? 'Show full tree' : 'Show choices only'}
            title={heroChoicesOnly ? 'Show full tree' : 'Show choices only'}
          >
            <EyeIcon off={!heroChoicesOnly} />
          </button>
        </TreePane>
      )}
      <TreePane
        tree={talents.specTree}
        label="Spec"
        side="right"
        backgroundAtlas={talents.backgroundAtlas}
        anchorProps={anchorProps}
        onInspect={onInspect}
        onPin={onPin}
      />
      {inspect && (
        <Sheet label={inspect.n.name} variant="spell" onClose={() => setInspect(null)}>
          <div className="spell-sheet">
            {tapOpensTooltip() ? choiceHeader(inspect.n) : (
              <SpellCard
                id={inspect.spellId}
                header={choiceHeader(
                  inspect.n,
                  (sid) => setInspect({ n: inspect.n, spellId: sid }),
                  inspect.spellId,
                )}
              />
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}
