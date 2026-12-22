import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

process.env.CACHE_DB_PATH = join(mkdtempSync(join(tmpdir(), 'prt-talents-')), 'test.sqlite');
const { getPlayerTalents } = await import('../src/services/talents.js');

afterEach(() => vi.unstubAllGlobals());

const node = (id: number, spellId: number, icon: string) => ({
  id, posX: id * 600, posY: 0, type: 'single', entries: [{ id, spellId, name: `Talent ${id}`, icon }],
});

it('takes talent icons from the report, by spell id and then by file name', async () => {
  const fetch = vi.fn(async () => Response.json([{
    specId: 258,
    classNodes: [node(1, 10, 'old_name'), node(2, 20, 'spell_void_blast'), node(3, 30, 'spell_unlisted')],
    specNodes: [node(4, 40, 'spell_shadow')],
  }]));
  vi.stubGlobal('fetch', fetch);

  const talents = await getPlayerTalents(258, [{ id: 1, nodeID: 1, rank: 1 }], [
    { gameID: 10, icon: 'new_name' },
    { gameID: 99, icon: 'spell_void-blast' },
    { gameID: 40 },
  ]);

  const icons = [talents!.classTree, talents!.specTree].flatMap((t) => t.nodes.map((n) => n.icon));
  expect(icons).toEqual(['new_name', 'spell_void-blast', 'spell_unlisted', 'spell_shadow']);
  expect(fetch).toHaveBeenCalledTimes(1); // the dataset, and nothing per talent
});
