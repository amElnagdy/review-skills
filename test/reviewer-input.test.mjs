import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../skills/debate-review/scripts/review-pr.mjs', import.meta.url));

// The agy relay refuses a longer brief on Windows, where it has to fit on the command line.
const AGY_BRIEF_LIMIT = 30_000;

// A fake relay. It logs the brief and the review input it was given, then answers for its role.
// REFUSE_COMMANDS: a brief that orders a git command ends in a refused tool and an empty answer, like headless agy.
// REFUSE_ONCE=<role>: the first run of that role ends that way. REFUSE_ALWAYS: every run does.
// EVIDENCE_CHARS: how long the evidence of each finding and verdict is.
const FAKE_RELAY = `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--help')) { console.log('--read-only'); process.exit(0); }
const value = flag => args[args.indexOf(flag) + 1];
const brief = fs.readFileSync(value('--brief'), 'utf8');
const role = path.basename(value('--out-dir'));
const env = process.env;

const folder = (brief.match(/debate-review-input-[A-Za-z0-9]+/) || [])[0];
const input = {};
if (folder) {
  const dir = path.join(value('--cd'), folder);
  for (const name of fs.readdirSync(dir)) input[name] = fs.readFileSync(path.join(dir, name), 'utf8');
}
const earlier = fs.existsSync(env.RUN_LOG) ? fs.readFileSync(env.RUN_LOG, 'utf8') : '';
const isFirst = !earlier.includes('"role":"' + role + '"');
fs.appendFileSync(env.RUN_LOG, JSON.stringify({ role, brief, folder, input }) + '\\n');

const finish = result => {
  fs.writeFileSync(path.join(value('--out-dir'), 'result.json'),
    JSON.stringify({ status: 'completed', readOnlyViolation: false, ...result }));
  process.exit(0);
};
const ordersCommand = /git (diff|log) /.test(brief);
if (env.REFUSE_ALWAYS || (env.REFUSE_ONCE === role && isFirst) || (env.REFUSE_COMMANDS && ordersCommand)) {
  finish({ finalMessage: '', deniedActions: [{ action: 'command', display_name: 'Bash' }] });
}

const evidence = 'e'.repeat(Number(env.EVIDENCE_CHARS || 1));
const finding = { id: 'F1', file: 'a.txt', line_start: 1, line_end: 1, severity: 'blocking', axis: 'correctness',
  claim: 'claim', evidence, recommendation: 'fix', confidence: 0.9 };
const answers = {
  main: { schema: 'debate-review.findings.v1', verdict: 'needs-attention', summary: 's', findings: [finding] },
  debate: { schema: 'debate-review.debate.v1', summary: 's', new_findings: [],
    verdicts: [{ id: 'F1', verdict: 'confirm', evidence, confidence: 0.9 }] },
  final: { schema: 'debate-review.final.v1', summary: 's',
    findings: [{ ...finding, evidence: 'e', status: 'agreed', debate_note: 'n' }] },
};
finish({ finalMessage: '\`\`\`json\\n' + JSON.stringify(answers[role]) + '\\n\`\`\`' });
`;

function git(cwd, ...args) {
  const result = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** Review a one-line change with --local and the fake relays. Returns the process result and what each run was given. */
function review(t, { main = 'agy', debate = 'claude', env = {}, args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-input-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const implementer of ['agy', 'claude', 'codex']) {
    const scripts = path.join(dir, 'skills', `${implementer}-delegate`, 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(path.join(scripts, 'relay.mjs'), FAKE_RELAY);
  }
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'old\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'work');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'new\n');
  git(repo, 'commit', '-qam', 'change a');

  const log = path.join(dir, 'runs.jsonl');
  const result = spawnSync('node', [SCRIPT, '--local', '--base', 'main', '--repo-dir', repo,
    '--main', main, '--debate', debate, '--out-dir', path.join(dir, 'out'), ...args],
  { encoding: 'utf8', env: { ...process.env, DELEGATE_SKILLS_DIR: path.join(dir, 'skills'), RUN_LOG: log, ...env } });
  const runs = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { result, runs, repo };
}

test('reviewers without a shell get the change as files in all three passes', t => {
  const { result, runs, repo } = review(t, { env: { REFUSE_COMMANDS: '1' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(runs.map(run => run.role), ['main', 'debate', 'final']);
  for (const { role, input } of runs) {
    assert.match(input['diff.patch'], /^-old$/m, role);
    assert.match(input['diff.patch'], /^\+new$/m, role);
    assert.match(input['commits.txt'], /change a/, role);
    assert.equal(input['files.txt'], 'a.txt\n', role);
  }
  assert.equal(git(repo, 'status', '--porcelain'), '', 'the user\'s tree must stay as it was');
});

test('a reviewer with a shell keeps its git commands', t => {
  const { result, runs } = review(t, { main: 'codex' });
  assert.equal(result.status, 0, result.stderr);
  const [main, debate] = runs;
  assert.match(main.brief, /`git diff /);
  assert.match(main.brief, /PowerShell-native/);
  assert.match(main.input['diff.patch'], /^\+new$/m);
  assert.doesNotMatch(debate.brief, /`git diff /);
});

test('a run ended by a refused tool gets one second attempt that names the tool', t => {
  const { result, runs } = review(t, { env: { REFUSE_ONCE: 'main' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(runs.map(run => run.role), ['main', 'main', 'debate', 'final']);
  assert.doesNotMatch(runs[0].brief, /second attempt/);
  assert.match(runs[1].brief, /second attempt[\s\S]*Bash/);
});

test('a second refused run fails, and the error names the tool', t => {
  const { result, runs } = review(t, { env: { REFUSE_ALWAYS: '1' } });
  assert.equal(result.status, 1);
  assert.equal(runs.length, 2);
  assert.match(result.stderr, /main: no answer; the read-only run was denied Bash/);
});

test('a long spec, findings list and debate go to files whole, and every brief fits the command line', t => {
  const spec = `${'s'.repeat(7000)}END`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-spec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const specFile = path.join(dir, 'spec.md');
  fs.writeFileSync(specFile, spec);
  const { result, runs } = review(t, { env: { EVIDENCE_CHARS: '16000' }, args: ['--spec', specFile] });
  assert.equal(result.status, 0, result.stderr);
  const [main, debate, final] = runs;
  for (const { role, brief } of runs) assert.ok(brief.length < AGY_BRIEF_LIMIT, `${role} brief is ${brief.length} characters`);

  assert.equal(main.input['spec.txt'], `${spec}\n`);
  assert.match(main.brief, /spec\.txt/);
  for (const run of [debate, final]) {
    assert.equal(JSON.parse(run.input['findings.json']).findings[0].evidence.length, 16000, run.role);
    assert.match(run.brief, /findings\.json/, run.role);
  }
  assert.equal(JSON.parse(final.input['debate.json']).verdicts[0].evidence.length, 16000);
  assert.match(final.brief, /debate\.json/);
});

test('short findings stay in the brief', t => {
  const { result, runs } = review(t);
  assert.equal(result.status, 0, result.stderr);
  for (const run of runs.slice(1)) {
    assert.match(run.brief, /"id": "F1"/, run.role);
    assert.equal(run.input['findings.json'], undefined, run.role);
  }
});
