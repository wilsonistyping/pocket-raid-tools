import type { PlayerTalents, TalentTreeView } from '@raid/core';
import { atlasUrl } from '../wow.js';
import { SpellIcon } from './SpellIcon.js';
import type { SpellTooltipHandle } from './SpellTooltip.js';

/**
 * The M4.0 talent panes (class / hero / spec, mirroring the WCL reference order): every node of
 * the tree drawn at its dataset grid position with connecting edges, selected nodes in full
 * color, unselected dimmed to grayscale (color = data: what the player actually picked). Node
 * identity (name/icon/spell) comes from the dataset join server-side; hovering a node shows the
 * shared Wowhead spell tooltip.
 *
 * Splash art mirrors the in-game panel: one wide `talents-background-<class>-<spec>` atlas image
 * whose LEFT half backs the class pane and RIGHT half the spec pane, plus the hero tree's
 * circular badge art above its (smaller) tree. Art is artwork — data, not chrome — layered under
 * a dark wash so the icons stay legible; a 404 simply leaves the plain panel surface.
 */

const CELL = 38; // px per dataset grid cell
const ICON = 26; // node icon edge

function TreePane({
  tree,
  label,
  anchorProps,
  side,
  backgroundAtlas,
  children,
}: {
  tree: TalentTreeView;
  label: string;
  anchorProps: SpellTooltipHandle['anchorProps'];
  /** Which half of the shared background image this pane shows. */
  side?: 'left' | 'right';
  backgroundAtlas?: string;
  /** Extra content above the canvas (the hero badge art). */
  children?: React.ReactNode;
}) {
  const width = (tree.maxX + 1) * CELL;
  const height = (tree.maxY + 1) * CELL;
  const center = (v: number) => v * CELL + CELL / 2;
  const byId = new Map(tree.nodes.map((n) => [n.nodeId, n]));

  return (
    <div
      className={`tt-pane${side ? ` tt-pane--${side}` : ' tt-pane--hero'}`}
      style={
        backgroundAtlas && side
          ? ({ '--tt-bg': `url(${atlasUrl(backgroundAtlas)})` } as React.CSSProperties)
          : undefined
      }
    >
      <div className="tt-label">{label}</div>
      {children}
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
          <div
            key={n.nodeId}
            className={`tt-node${n.rank > 0 ? ' is-picked' : ''}`}
            style={{ left: center(n.x) - ICON / 2, top: center(n.y) - ICON / 2 }}
            {...(n.spellId != null ? anchorProps(n.spellId) : {})}
          >
            <SpellIcon slug={n.icon} size={ICON} title={n.name} />
            {n.rank > 0 && n.maxRanks > 1 && <span className="tt-rank">{n.rank}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function TalentTrees({
  talents,
  anchorProps,
}: {
  talents: PlayerTalents;
  anchorProps: SpellTooltipHandle['anchorProps'];
}) {
  return (
    <div className="tt">
      <TreePane
        tree={talents.classTree}
        label="Class"
        side="left"
        backgroundAtlas={talents.backgroundAtlas}
        anchorProps={anchorProps}
      />
      {talents.heroTree && (
        <TreePane
          tree={talents.heroTree}
          label={talents.heroTreeName ?? 'Hero'}
          anchorProps={anchorProps}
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
        </TreePane>
      )}
      <TreePane
        tree={talents.specTree}
        label="Spec"
        side="right"
        backgroundAtlas={talents.backgroundAtlas}
        anchorProps={anchorProps}
      />
    </div>
  );
}
