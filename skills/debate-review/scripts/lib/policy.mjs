import fs from 'node:fs';
import path from 'node:path';
import { AGENT_DIRS } from './agent-config.mjs';
import { run, text } from './shell.mjs';

/**
 * Recognized reviewer instruction names at any depth.
 */
const INSTRUCTION_NAMES = new Set([
  'claude.md', 'claude.local.md', 'agents.md', 'agents.override.md', 'gemini.md', 'context.md',
  'copilot-instructions.md', '.cursorrules',
]);

/** Files that document how code should be written in this repo (the Standards axis). */
export const STANDARDS = [
  'CONTRIBUTING.md', 'CODING_STANDARDS.md', 'CLAUDE.md', 'AGENTS.md', '.github/PULL_REQUEST_TEMPLATE.md', 'docs/agents',
];

/** The maintainers' rules for reviews alone. Only this name at the root of the repo. */
export const REVIEW_GUIDE = 'REVIEW.md';

/** Text an instruction file can pull in: these types, and names without a dot such as README. Not code or data. */
const DOCUMENT = /(?:\.(?:md|mdc|mdx|markdown|txt|rst|adoc)|(?:^|\/)[^./]+)$/i;
const LINK = '120000';
const SUBMODULE = '160000';

// Compare common case and Unicode aliases even on case-sensitive filesystems.
function fold(file) {
  return file.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '').normalize('NFC').toUpperCase().toLowerCase();
}

function under(file, entries) {
  const folded = fold(file);
  return entries.some(entry => folded === fold(entry) || folded.startsWith(`${fold(entry)}/`));
}

function hasInstructionName(file) {
  return INSTRUCTION_NAMES.has(fold(path.posix.basename(file)));
}

function isInstructionFile(file) {
  return hasInstructionName(file) || under(file, [...STANDARDS, REVIEW_GUIDE]);
}

/** Agent config folders hold rules, skills and commands. Only documents an instruction file pulls in return. */
function inAgentDir(file) {
  return fold(file).split('/').some(part => part === '.agents' || AGENT_DIRS.includes(part));
}

/** Every path in a commit as { mode, sha, file, raw }. `raw` holds the bytes of a name that is not UTF-8. */
function listTree(root, commit) {
  const out = run('git', ['-C', root, 'ls-tree', '-r', '-z', commit], { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 }).stdout;
  const entries = [];
  for (let start = 0, end; (end = out.indexOf(0, start)) !== -1; start = end + 1) {
    const row = out.subarray(start, end);
    const tab = row.indexOf(9);
    const [mode, , sha] = row.toString('latin1', 0, tab).split(' ');
    const name = row.subarray(tab + 1);
    const file = name.toString('utf8');
    entries.push({ mode, sha, file, raw: Buffer.from(file).equals(name) ? null : name });
  }
  return entries;
}

/** The folders above `file`, outermost first. */
function parents(file) {
  const parts = file.split('/');
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** The first link on the way to `file` in a commit, or `file` itself when it is one. */
function linkOn(tree, file) {
  return [...parents(file), file].find(part => tree.get(part)?.mode === LINK);
}

/** `target` as written in `file`, relative to the root. Null when it leaves the repository. */
function fromFolderOf(file, target) {
  if (!target || target.startsWith('/') || target.startsWith('~') || target.includes('\\')) return null;
  const rel = path.posix.join(path.posix.dirname(file), target).replace(/\/$/, '');
  if (rel === '.' || rel === '..' || rel.startsWith('../') || rel.split('/').some(part => fold(part) === '.git')) return null;
  return rel;
}

/** The documents a text imports with "@path". A space in the path is written "\\ ". */
function imports(body) {
  return [...body.matchAll(/(?:^|[\s(])@((?:\\ |[^\s)`'"])+)/gm)]
    .map(([, target]) => target.replaceAll('\\ ', ' '))
    .map(target => target.match(/^.+?\.(?:mdc|mdx|md|markdown|txt|rst|adoc)\b/i)?.[0] ?? target.replace(/[.,;:!?]+$/, ''))
    .filter(target => DOCUMENT.test(target));
}

const lstat = (root, file) => fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });

/** False when something above `file` is a link, is no longer a folder, or is gone. */
const inRealFolder = (root, file) => parents(file).every(dir => lstat(root, dir)?.isDirectory());

/** Remove a tracked file or link. Never through a link above it, and never a folder. */
function removeFile(root, file) {
  if (!inRealFolder(root, file)) return;
  const stat = lstat(root, file);
  if (stat && !stat.isDirectory()) fs.unlinkSync(path.join(root, file));
}

/** Write a plain file. A link or file where a folder must be is replaced, so nothing is written through it. */
function writeFile(root, file, body) {
  for (const dir of parents(file)) {
    const stat = lstat(root, dir);
    if (stat?.isDirectory()) continue;
    if (stat) fs.unlinkSync(path.join(root, dir));
    fs.mkdirSync(path.join(root, dir));
  }
  fs.rmSync(path.join(root, file), { recursive: true, force: true });
  fs.writeFileSync(path.join(root, file), body, { flag: 'wx' });
}

/** Remove a checked-out link that does not resolve inside the checkout, so "read a repo file" stays in the repo. */
function dropEscapingLink(root, file) {
  if (!inRealFolder(root, file) || !lstat(root, file)?.isSymbolicLink()) return; // core.symlinks=false writes a file
  try {
    // native asks the disk. The JS version shortens "link/../x" to "x" before it follows the link.
    const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(path.join(root, file)));
    if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return;
  } catch { /* dangling, looping or unreadable: nothing in the checkout to read */ }
  removeFile(root, file);
}

/**
 * Resolve a document using Git objects. Never follow a checkout link to obtain policy text.
 * Record only exact paths, so an @mention cannot select an entire directory.
 */
function resolveDocument(file, base, head, blob, remove) {
  const names = [];
  for (let depth = 0; file && depth < 40; depth++) {
    const link = linkOn(base, file);
    const document = isInstructionFile(file) || DOCUMENT.test(file);
    if (document) remove.add(fold(file));
    if (!link) {
      if (document) names.push(file);
      const entry = base.get(file);
      return entry && { names, sha: entry.sha };
    }
    // Preserve an unchanged folder link. Otherwise write the alias as a plain file.
    if (document && (link === file || inAgentDir(link) || head.get(link)?.sha !== base.get(link).sha)) {
      names.push(file);
    }
    const next = fromFolderOf(link, blob(base.get(link).sha).toString('utf8'));
    file = next && path.posix.join(next, file.slice(link.length + 1));
  }
}

/** `start` and every document it pulls in, as they are in `base`. */
function baseDocuments(base, head, blob, start) {
  const pending = new Set(start);
  const documents = new Map();
  const remove = new Set();
  // Set iteration also visits new imports, with each distinct path processed once.
  for (const target of pending) {
    const resolved = resolveDocument(target, base, head, blob, remove);
    if (!resolved) continue;
    for (const name of resolved.names) {
      if (documents.has(name)) continue;
      const body = blob(resolved.sha);
      documents.set(name, body);
      if (!DOCUMENT.test(name) && !hasInstructionName(name)) continue;
      for (const imported of imports(body.toString('utf8'))) {
        const wanted = fromFolderOf(name, imported);
        if (wanted) pending.add(wanted);
      }
    }
  }
  return { documents, remove };
}

/** The review guide and the documents it pulls in, or nothing when the tree has no guide. */
function guideDocuments(base, head, blob) {
  const { documents } = baseDocuments(base, head, blob, [REVIEW_GUIDE]);
  return documents.has(REVIEW_GUIDE) ? documents : new Map();
}

function refuseProtected(root, protect) {
  if (protect && fs.realpathSync(root) === fs.realpathSync(protect)) {
    throw new Error('refusing to replace instruction files in the protected tree');
  }
}

const byFile = entries => new Map(entries.filter(e => e.mode !== SUBMODULE && !e.raw).map(e => [e.file, e]));

function blobReader(root) {
  const blobs = new Map();
  return sha => {
    if (!blobs.has(sha)) blobs.set(sha, run('git', ['-C', root, 'cat-file', 'blob', sha], { encoding: 'buffer' }).stdout);
    return blobs.get(sha);
  };
}

/**
 * The files of the review guide in a --local snapshot, which is reviewed by its own rules. They are written
 * again, because a guide can pull in a document from an agent config folder that is already stripped.
 */
export function useSnapshotGuide(root, { protect } = {}) {
  refuseProtected(root, protect);
  const tree = byFile(listTree(root, 'HEAD'));
  const documents = guideDocuments(tree, tree, blobReader(root));
  for (const [file, body] of documents) writeFile(root, file, body);
  return [...documents.keys()];
}

/**
 * PR worktrees only. The original commit diff remains available to all three reviewers.
 * Returns the standards files and the files of the review guide, all now at the merge base.
 */
export function useBaseInstructions(root, baseRef, { protect } = {}) {
  refuseProtected(root, protect);
  const headTree = listTree(root, 'HEAD');
  const head = byFile(headTree);
  const base = byFile(listTree(root, text('git', ['-C', root, 'merge-base', baseRef, 'HEAD'])));
  const blob = blobReader(root);
  const { documents, remove } = baseDocuments(base, head, blob,
    [...base.keys()].filter(file => isInstructionFile(file) && !inAgentDir(file)));
  const ancestors = new Set([...remove].flatMap(parents));
  for (const { mode, file, raw } of headTree) {
    if (mode === SUBMODULE) continue;
    const changedLink = mode === LINK && ancestors.has(fold(file)) && head.get(file)?.sha !== base.get(file)?.sha;
    const policy = isInstructionFile(file) || inAgentDir(file) || remove.has(fold(file));
    if (!policy && !changedLink && !(raw && mode === LINK)) continue;
    if (!raw) removeFile(root, file);
    else {
      // Use original bytes on systems that allow non-UTF-8 Git paths.
      try { fs.unlinkSync(Buffer.concat([Buffer.from(root + path.sep), raw])); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  for (const [file, body] of documents) writeFile(root, file, body);
  for (const { mode, file } of head.values()) if (mode === LINK) dropEscapingLink(root, file);
  return {
    standards: [...documents.keys()].filter(file => under(file, STANDARDS)).sort(),
    guide: [...guideDocuments(base, head, blob).keys()],
  };
}
