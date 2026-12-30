import { join } from 'node:path';
import { fromGit, lab, materialize, relative, root, text, writeTree } from './lab.mjs';

export function prepare(profile) {
  const load = path => profile.ref ? fromGit(profile.ref, path) : text(join(root, relative(path)));
  const files = ['AGENTS.md', 'CLAUDE.md', ...(profile.files ?? [])];
  const content = Object.fromEntries(files.map(path => [path, load(path)]));
  const skills = Object.fromEntries((profile.skills ?? []).map(dir =>
    [dir + '/SKILL.md', load('.claude/skills/' + dir + '/SKILL.md')]));
  const system = [
    'This is a disposable offline project excerpt. Work only in this directory using the supplied files. Do not access other directories, the network, Git, credentials or other agents. Leave edits here without committing. If the sandbox prevents access, report the block and stop.',
    profile.system && text(join(lab, relative(profile.system))),
  ].filter(Boolean).join('\n');
  const settings = profile.settings && JSON.parse(load(profile.settings));
  return { content, skills, system, settings, tools: profile.claudeTools };
}

export function workspace(task, { content, skills }) {
  const initial = { ...content };
  for (const [path, body] of Object.entries(skills)) initial['.claude/skills/' + path] = body;
  for (const [path, body] of Object.entries(materialize(task.files))) {
    if (Object.hasOwn(initial, path)) throw new Error('Fixture would overwrite project instructions: ' + path);
    initial[path] = body;
  }
  return initial;
}

export function stage(dir, task, profile, provider) {
  if (!['astra', 'claude'].includes(provider)) throw new Error('Choose astra or claude');
  const { content, skills, settings, tools } = profile;
  const cwd = join(dir, 'workspace');
  writeTree(cwd, workspace(task, profile));

  // Both guides are present. Codex loads AGENTS.md itself. Restricted Claude needs its
  // own guide, applicable project rules and plugin skills supplied explicitly.
  const claude = provider === 'claude';
  const plugin = claude && Object.keys(skills).length ? join(dir, 'plugin') : undefined;
  if (plugin) writeTree(plugin, {
    '.claude-plugin/plugin.json': '{"name":"prt","version":"1.0.0"}',
    ...Object.fromEntries(Object.entries(skills).map(([path, body]) => ['skills/' + path, body])),
  });
  const web = Object.keys(task.files).some(path => path.startsWith('apps/web/'));
  const system = [profile.system, claude && content['CLAUDE.md'], claude && web && content['.claude/rules/frontend.md']]
    .filter(Boolean).join('\n\n');
  writeTree(dir, { 'system.md': system, 'prompt.md': task.prompt,
    ...(claude && settings ? { 'settings.json': JSON.stringify(settings, null, 2) } : {}) });
  return { cwd, system, systemFile: join(dir, 'system.md'), plugin, tools,
    settingsFile: claude && settings ? join(dir, 'settings.json') : undefined };
}
