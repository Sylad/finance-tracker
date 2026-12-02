// @vitest-environment node
// L206 — scripts/garde-donnees.mjs, hook PreToolUse du dépôt (.claude/settings.json) :
// refuse (code 2, message sur stderr) toute écriture d'Edit / Write / NotebookEdit sous
// data/ ou data-local/ du dépôt, quel que soit l'écriture du chemin ; laisse passer le reste.
// Le script est joué tel quel avec de vraies entrées JSON de hook ; il ne lit que son
// entrée et n'écrit rien. Les cas à lien symbolique et à worktree tournent dans une
// copie jetable du script (dossier temporaire), jamais dans le data/ du dépôt.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(repo, 'scripts/garde-donnees.mjs');

const run = (input, script = SCRIPT) =>
  spawnSync(process.execPath, [script], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  });

const hook = (tool_name, tool_input, cwd = repo) => ({
  session_id: 'test',
  hook_event_name: 'PreToolUse',
  cwd,
  tool_name,
  tool_input,
});
const write = (file_path, cwd) => hook('Write', { file_path, content: 'x' }, cwd);

const expectRefused = (res, dir) => {
  expect(res.status).toBe(2);
  expect(res.stderr).toContain(`écriture refusée dans ${dir}/`);
  expect(res.stderr).toContain('vraies données financières');
};

describe('L206 — refus sous data/ et data-local/ du dépôt', () => {
  const cases = [
    ['Write, relatif', write('data/finance/statements/2026-11.json'), 'data'],
    ['Write, absolu', write(join(repo, 'data/finance/x.json')), 'data'],
    ['Write, le dossier lui-même', write(join(repo, 'data')), 'data'],
    ['Write, data-local relatif', write('data-local/finance/x.json'), 'data-local'],
    ['Write, data-local absolu', write(join(repo, 'data-local/uploads/r.pdf')), 'data-local'],
    ['Write, ../ depuis un sous-dossier', write('../data/x.json', join(repo, 'frontend')), 'data'],
    ['Write, ../../ depuis un sous-dossier', write('../../data-local/x', join(repo, 'backend/src')), 'data-local'],
    ['Write, détour par ..', write(join(repo, 'backend/../data/x.json')), 'data'],
    ['Write, ./ et barres doublées', write(`${repo}/./data//finance/x.json`), 'data'],
    ['Write, absolu depuis un autre cwd', write(join(repo, 'data/x.json'), tmpdir()), 'data'],
    ['Write, nom qui commence par ..', write('data/..notes.json'), 'data'],
    ['Edit', hook('Edit', { file_path: 'data/x.json', old_string: 'a', new_string: 'b' }), 'data'],
    ['NotebookEdit', hook('NotebookEdit', { notebook_path: 'data-local/n.ipynb', new_source: '' }), 'data-local'],
  ];

  it.each(cases)('%s → code 2', (_name, input, dir) => {
    expectRefused(run(input), dir);
  });

  it('entrée illisible → refus par prudence', () => {
    const res = run('pas du json');
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('illisible');
  });
});

describe('L206 — accord pour les autres fichiers', () => {
  const cases = [
    ['README.md', write('README.md')],
    ['absolu hors data', write(join(repo, 'backend/src/main.ts'))],
    ['nom voisin data-locale/', write('data-locale/x.json')],
    ['nom voisin database.json', write('database.json')],
    ['data/ d’un sous-dossier (fixtures)', write(join(repo, 'backend/test/data/x.json'))],
    ['Edit hors data', hook('Edit', { file_path: 'frontend/src/main.tsx', old_string: 'a', new_string: 'b' })],
    ['hors du dépôt', write(join(tmpdir(), 'data/x.json'), tmpdir())],
    ['sans chemin', hook('Write', {})],
  ];

  it.each(cases)('%s → code 0', (_name, input) => {
    const res = run(input);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
  });
});

describe('L206 — liens symboliques et worktree (copie jetable du script)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'garde-donnees-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  /** Dépôt factice : scripts/garde-donnees.mjs copié, rien d'autre. */
  const fakeRepo = (dir) => {
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    copyFileSync(SCRIPT, join(dir, 'scripts/garde-donnees.mjs'));
    return join(dir, 'scripts/garde-donnees.mjs');
  };

  it('un lien du dépôt qui pointe dans data/ est refusé', () => {
    const dir = join(tmp, 'lien');
    const script = fakeRepo(dir);
    mkdirSync(join(dir, 'data'));
    symlinkSync(join(dir, 'data'), join(dir, 'raccourci'));
    expectRefused(run(write('raccourci/x.json', dir), script), 'data');
  });

  it('un data/ qui est lui-même un lien est refusé par son chemin réel', () => {
    const dir = join(tmp, 'data-lien');
    const script = fakeRepo(dir);
    const ailleurs = join(tmp, 'stockage-reel');
    mkdirSync(ailleurs);
    symlinkSync(ailleurs, join(dir, 'data'));
    expectRefused(run(write(join(ailleurs, 'x.json'), tmp), script), 'data');
  });

  it('depuis un worktree, le data/ du dépôt principal est gardé aussi', () => {
    const main = join(tmp, 'principal');
    mkdirSync(join(main, '.git/worktrees/wt'), { recursive: true });
    writeFileSync(join(main, '.git/worktrees/wt/commondir'), '../..\n');
    const wt = join(tmp, 'wt');
    const script = fakeRepo(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(main, '.git/worktrees/wt')}\n`);
    expectRefused(run(write(join(main, 'data/x.json'), wt), script), 'data');
    expectRefused(run(write('data-local/x.json', wt), script), 'data-local');
    expect(run(write(join(main, 'README.md'), wt), script).status).toBe(0);
  });
});

describe('L206 — branchement dans .claude/settings.json du dépôt', () => {
  const settings = JSON.parse(readFileSync(resolve(repo, '.claude/settings.json'), 'utf8'));
  const entries = settings.hooks?.PreToolUse ?? [];

  it('un hook PreToolUse sur Edit|Write|NotebookEdit joue scripts/garde-donnees.mjs', () => {
    const entry = entries.find((e) => e.hooks?.some((h) => /scripts\/garde-donnees\.mjs/.test(h.command)));
    expect(entry).toBeDefined();
    const matcher = new RegExp(`^(?:${entry.matcher})$`);
    for (const tool of ['Edit', 'Write', 'NotebookEdit']) expect(matcher.test(tool)).toBe(true);
    const cmd = entry.hooks.find((h) => /garde-donnees/.test(h.command)).command;
    expect(cmd).toContain('$CLAUDE_PROJECT_DIR');
  });
});
