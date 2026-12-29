// Send a brief to an implementer through its delegate-skills relay, read-only, and get the JSON back.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { json, log } from './shell.mjs';

// ---------- locate delegate-skills ----------

function skillRoots() {
  const candidates = [
    process.env.DELEGATE_SKILLS_DIR,
    path.join(os.homedir(), '.agents', 'skills'),
    path.join(os.homedir(), '.claude', 'skills'),
    path.join(os.homedir(), '.codex', 'skills'),
  ];
  return candidates.filter(Boolean).filter(dir => fs.existsSync(dir));
}

function findScript(skill, script) {
  for (const root of skillRoots()) {
    const candidate = path.join(root, skill, 'scripts', script);
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`cannot find ${skill}/scripts/${script}. Install delegate-skills (looked in: ${skillRoots().join(', ') || 'no skills dir'})`);
}

// ---------- lanes ----------

/**
 * Decide who plays a role. An explicit implementer wins; otherwise read the lane from the fleet config.
 * Returns { implementer, lane, model }. model is the lane's dial when it sets one, and is what tells
 * two lanes on the same implementer apart. lane is null when the implementer was given explicitly.
 */
export function resolveRole(role, { explicit, lane, cwd }) {
  if (explicit) return { implementer: explicit, lane: null };

  const config = json('node', [findScript('delegate-setup', 'config.mjs'), 'load', '--cwd', cwd]);
  const entry = config.lanes && config.lanes[lane];
  if (!entry) {
    throw new Error(`lane "${lane}" is not configured. Run delegate-setup, or pass --${role} <implementer>`);
  }
  return { implementer: entry.implementer, lane, model: entry.model };
}

/** `opencode/big-pickle`, or `claude/sonnet` when the model is not already implementer-qualified. */
export function reviewerLabel({ implementer, model } = {}) {
  if (!model) return implementer;
  return model.startsWith(`${implementer}/`) ? model : `${implementer}/${model}`;
}

/**
 * True when both roles resolve to the same CLI and the same model. A model missing on either side
 * leaves them indistinguishable, so it counts as the same reviewer.
 */
export function sameReviewer(a, b) {
  if (!a?.implementer || !b?.implementer || a.implementer !== b.implementer) return false;
  return !a.model || !b.model || reviewerLabel(a) === reviewerLabel(b);
}

/** The warning text, or null when the two roles are actually distinct reviewers. */
export function sameReviewerWarning(a, b) {
  if (!sameReviewer(a, b)) return null;
  const label = a.model && b.model ? reviewerLabel(a) : a.implementer;
  return `main and debate are both ${label}; the debate is worth more with two different reviewers`;
}

// ---------- read-only capability ----------

const probeCache = new Map();

function relayHelp(relayPath) {
  if (!probeCache.has(relayPath)) {
    const help = spawnSync('node', [relayPath, '--help'], { encoding: 'utf8' });
    probeCache.set(relayPath, `${help.stdout || ''}${help.stderr || ''}`);
  }
  return probeCache.get(relayPath);
}

/** Ask the relay itself whether it has a --read-only mode (so new relays work without a code change). */
function supportsReadOnly(relayPath) {
  return /--read-only/.test(relayHelp(relayPath));
}

/** Select the strongest portable isolation mode exposed by a delegate relay. */
export function reviewIsolationArgs(help, implementer) {
  if (/--ignore-user-config/.test(help)) return ['--ignore-user-config'];
  // The OpenCode relay advertises both flags, but only 2.x and later accept --isolated.
  if (implementer === 'opencode' && /--isolated/.test(help) && opencodeSupportsIsolated()) {
    return ['--isolated'];
  }
  if (/--pure/.test(help)) return ['--pure'];
  return [];
}

function opencodeSupportsIsolated() {
  const options = { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' };
  // A shell resolves the npm-installed opencode.cmd shim on Windows.
  const probe = process.platform === 'win32'
    ? spawnSync('opencode --version', { ...options, shell: true })
    : spawnSync('opencode', ['--version'], options);
  return probe.status === 0 && Number(/\d+/.exec(probe.stdout)?.[0]) >= 2;
}

// ---------- shell access ----------

// These relays give a read-only run no shell: claude-delegate offers Read, Glob and Grep only, and
// headless agy refuses every command and then ends with an empty answer.
const NO_SHELL = new Set(['agy', 'claude']);

/** True when a read-only run of this implementer can still run commands such as `git diff`. */
export function hasShell({ implementer }) {
  return !NO_SHELL.has(implementer);
}

// ---------- dispatch ----------

/**
 * Run one implementer on a brief, read-only, inside `cwd`. Artifacts land in `<outDir>/<role>/`.
 * Returns { text, seconds } where text is the implementer's final message.
 */
export function dispatch(job) {
  const first = runRelay(job);
  if (!first.refused) return first;
  // Headless agy ends the whole run at the first refused tool. One more attempt, told which one it was.
  log(`${job.role}: the read-only run was refused ${first.refused} and gave no answer; one second attempt`);
  const note = '\n\n## This is the second attempt\n'
    + `The first attempt ended without an answer because it called a tool this run refuses (${first.refused}). Do not call it.\n`;
  const second = runRelay({ ...job, brief: job.brief + note });
  if (second.refused) {
    throw new Error(`${job.role}: no answer; the read-only run was denied ${second.refused} (see ${path.join(job.outDir, job.role)})`);
  }
  return { ...second, seconds: first.seconds + second.seconds };
}

function runRelay({ role, who, brief, cwd, outDir, timeout }) {
  const relay = findScript(`${who.implementer}-delegate`, 'relay.mjs');
  if (!supportsReadOnly(relay)) {
    throw new Error(`${who.implementer}-delegate has no --read-only mode; choose another ${role} implementer`);
  }

  const dir = path.join(outDir, role);
  fs.mkdirSync(dir, { recursive: true });
  const briefPath = path.join(dir, 'brief.md');
  fs.writeFileSync(briefPath, brief);
  // A re-run of the same head reuses this folder, and a relay can die before it writes.
  const resultPath = path.join(dir, 'result.json');
  fs.rmSync(resultPath, { force: true });

  const isolation = reviewIsolationArgs(relayHelp(relay), who.implementer);
  if (isolation.length === 0) log(`WARNING ${role}: ${who.implementer}-delegate cannot isolate ambient integrations`);
  const args = [relay, '--brief', briefPath, '--cd', cwd, '--read-only', ...isolation, '--out-dir', dir, '--timeout', timeout];
  if (who.lane) args.push('--lane', who.lane);

  log(`${role}: ${reviewerLabel(who)}${who.lane ? ` (lane ${who.lane})` : ''} …`);
  const started = Date.now();
  const proc = spawnSync('node', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  const seconds = Math.round((Date.now() - started) / 1000);

  if (!fs.existsSync(resultPath)) {
    throw new Error(`${role}: relay exited ${proc.status} without writing result.json`);
  }
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  if (result.status !== 'completed') {
    // Relays record why a run failed in result.error; a usage or rate limit also sets
    // limitReached. Without them a quota refusal reads as an unexplained failure.
    const reason = result.error ? `: ${result.error}` : '';
    const limit = result.limitReached ? ' (provider usage or rate limit; not a review verdict)' : '';
    throw new Error(`${role}: relay finished with status "${result.status}"${reason}${limit} (see ${dir})`);
  }
  if (result.readOnlyViolation === true) {
    throw new Error(`${role}: relay reported a read-only violation (see ${dir})`);
  }

  const denied = (result.deniedActions || []).map(a => a.display_name || a.action).join(', ');
  if (!result.finalMessage && denied) return { text: '', seconds, refused: denied };

  log(`${role}: done in ${seconds}s`);
  return { text: result.finalMessage || '', seconds };
}

// ---------- parse the answer ----------

/** Pull the JSON document out of an implementer's final message (last ```json block wins). */
export function extractJson(message) {
  const blocks = [...message.matchAll(/```json\s*([\s\S]*?)```/g)].map(m => m[1]);
  const candidates = blocks.length > 0
    ? blocks.reverse()
    : [message.slice(message.indexOf('{'), message.lastIndexOf('}') + 1)];

  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch { /* try the next block */ }
  }
  throw new Error('implementer returned no parseable JSON block');
}

/** Throw unless the document carries the schema id we asked for. */
export function expectSchema(doc, schema, role) {
  if (!doc || doc.schema !== schema) {
    throw new Error(`${role}: expected schema ${schema}, got ${doc && doc.schema}`);
  }
  return doc;
}
