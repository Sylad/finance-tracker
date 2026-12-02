#!/usr/bin/env node
// L206 — garde des vraies données. Hook PreToolUse de Claude Code (.claude/settings.json
// du dépôt, matcher Edit|Write|NotebookEdit) : refuse, code 2, toute écriture sous data/
// ou data-local/ du dépôt. Ces dossiers portent les relevés réels, ignorés par git :
// rien ne permettrait de revenir en arrière.
//
// Entrée : le JSON du hook sur stdin (`tool_input.file_path`, ou `notebook_path` pour
// NotebookEdit ; `cwd` pour résoudre un chemin relatif). Le chemin est normalisé (`..`,
// `.`, barres doublées), puis comparé aussi après résolution des liens symboliques : un
// lien qui pointe dans data/, ou un data/ qui est lui-même un lien, ne passe pas.
// Dans un worktree git, le data/ du dépôt principal est gardé aussi.
// JSON illisible : refus (on ne laisse pas passer ce qu'on ne sait pas lire).
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARDED = ['data', 'data-local'];
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Racine du dépôt principal quand `dir` est un worktree (`.git` est alors un fichier). */
function mainCheckout(dir) {
  try {
    const dotGit = join(dir, '.git');
    if (!statSync(dotGit).isFile()) return null;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!m) return null;
    const gitDir = resolve(dir, m[1].trim());
    const commonFile = join(gitDir, 'commondir');
    const common = existsSync(commonFile)
      ? resolve(gitDir, readFileSync(commonFile, 'utf8').trim())
      : gitDir;
    return dirname(common);
  } catch {
    return null;
  }
}

/** Chemin réel : liens résolus sur la partie existante, le reste ajouté tel quel. */
function realish(p) {
  let head = p;
  const tail = [];
  while (!existsSync(head)) {
    const parent = dirname(head);
    if (parent === head) return p;
    tail.unshift(head.slice(parent.length).replace(/^[\\/]+/, ''));
    head = parent;
  }
  try {
    return join(realpathSync(head), ...tail);
  } catch {
    return p;
  }
}

const inside = (dir, p) => {
  const rel = relative(dir, p);
  // `rel === '..'` ou `../…` : hors du dossier ; un nom comme `..notes` reste dedans.
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

function guardedDirs() {
  const roots = [root, mainCheckout(root)].filter(Boolean);
  return roots.flatMap((r) =>
    GUARDED.flatMap((name) => {
      const dir = join(r, name);
      return [{ name, dir }, { name, dir: realish(dir) }];
    }),
  );
}

function refuse(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  refuse('garde-donnees (L206) : entrée du hook illisible, écriture refusée par prudence.');
}

const tool = input?.tool_input ?? {};
const raw = tool.file_path ?? tool.notebook_path;
if (typeof raw !== 'string' || raw === '') process.exit(0);

const base = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
const target = resolve(base, raw);
const candidates = [target, realish(target)];
const hit = guardedDirs().find(({ dir }) => candidates.some((c) => inside(dir, c)));

if (hit) {
  const { name } = hit;
  refuse(
    `garde-donnees (L206) : écriture refusée dans ${name}/ (${target}).\n` +
      `${name}/ contient les vraies données financières, ignorées par git : aucune copie pour revenir en arrière.\n` +
      'Travaille sur une copie jetable (ex. ../tmp/finance-ux-demo, données de démo) ; ' +
      'si Sylvain demande lui-même ce changement, il le fait à la main.',
  );
}
process.exit(0);
