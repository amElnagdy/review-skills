import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fsMod from 'node:fs';
import osMod from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'skills/babysit-pr/scripts/threads.sh');
const FIXTURES = path.join(ROOT, 'test/fixtures/babysit');

// Run the github harvest with some fixture files replaced.
function harvestWith(files) {
  const tmp = fsMod.mkdtempSync(path.join(osMod.tmpdir(), 'threads-fixture-'));
  try {
    fsMod.cpSync(path.join(FIXTURES, 'github'), path.join(tmp, 'github'), { recursive: true });
    for (const [name, content] of Object.entries(files)) fsMod.writeFileSync(path.join(tmp, 'github', name), content);
    const r = spawnSync('bash', [SCRIPT, '7', 'acme/app', '--github'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(FIXTURES, 'bin')}:${process.env.PATH}`, FIXTURES: tmp },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    fsMod.rmSync(tmp, { recursive: true, force: true });
  }
}

function harvest(args) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${path.join(FIXTURES, 'bin')}:${process.env.PATH}`, FIXTURES },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const KEYS = ['thread_id', 'reply_to', 'resolved', 'resolvable', 'outdated', 'author', 'author_bot', 'author_is_pr_author',
  'path', 'line', 'original_line', 'line_side', 'position_head', 'comment_count', 'body', 'last_author', 'last_body',
  'source', 'debate_id', 'debate_status', 'debate_severity', 'debate_review'];

test('threads.sh github: whole script against a fake gh', () => {
  const out = harvest(['7', 'acme/app', '--github']);
  assert.equal(out.forge, 'github');
  assert.equal(out.head, 'aaaa1111');
  assert.equal(out.pr_author, 'alice');
  assert.deepEqual(out.capabilities, { outdated: true, review_commit_id: true, author_bot_flag: true });
  assert.equal(out.threads.length, 3);
  for (const k of KEYS) assert.ok(k in out.threads[0], `missing ${k}`);
  const [t1, t2, t3] = out.threads;
  assert.deepEqual([t1.debate_review, t1.debate_id, t1.debate_status, t1.debate_severity, t1.debate_level], [true, 'F1', 'agreed', 'blocking', 'P1']);
  assert.equal(t1.author_is_pr_author, true);        // posted from the user's account, still a reviewer thread
  assert.deepEqual([t2.author_bot, t2.outdated, t2.line, t2.resolved], [true, true, 40, true]);
  assert.deepEqual([t3.debate_review, t3.author_bot, t3.line_side], [false, false, 'LEFT']);
  assert.equal(out.unresolved, 2);
  assert.equal(out.reviews.length, 2);               // the empty-body Codex wrapper is dropped
  const body = out.reviews.find(r => r.debate_review);
  assert.deepEqual([body.debate_head, body.debate_agreed, body.debate_contested, body.source], ['aaaa1111', 1, 0, 'review']);
});

test('threads.sh gitlab: same shape, individual notes and system notes excluded, no double counting', () => {
  const out = harvest(['45', 'grp/proj', '--gitlab', '--hostname', 'gitlab.example.com']);
  assert.equal(out.forge, 'gitlab');
  assert.equal(out.host, 'gitlab.example.com');
  assert.equal(out.head, 'bbbb2222');
  assert.equal(out.pr_author, 'nagdy');
  assert.deepEqual(out.capabilities, { outdated: false, review_commit_id: false, author_bot_flag: false });
  for (const k of KEYS) assert.ok(k in out.threads[0], `missing ${k}`);
  assert.deepEqual(out.threads.map(t => t.thread_id), ['d1', 'd4']);   // d2 individual note, d3 system note
  const [d1, d4] = out.threads;
  assert.deepEqual([d1.debate_status, d1.debate_level, d1.path, d1.line, d1.line_side, d1.position_head, d1.comment_count, d1.last_author],
    ['contested', null, 'lib/x.rb', 7, 'new', 'bbbb2222', 2, 'bob']);   // old-format marker (no level) still parses
  assert.equal(d1.outdated, null);
  assert.deepEqual([d4.author_bot, d4.resolved, d4.path, d4.note_type], [true, true, null, 'DiscussionNote']);
  assert.equal(out.unresolved, 1);
  // reviews: note 3 (plain comment) and note 6 (debate body). Notes 1/5 are thread roots, 4 is system.
  assert.deepEqual(out.reviews.map(r => r.id), [3, 6]);
  const body = out.reviews.find(r => r.debate_review);
  assert.deepEqual([body.debate_head, body.debate_agreed, body.debate_contested, body.source, body.commit_id], ['bbbb2222', 0, 1, 'note', null]);
  assert.equal(out.codex, null);                     // Codex is a GitHub app
});

test('threads.sh github: a clean Codex round shows in .codex though it posts no review', () => {
  const out = harvest(['7', 'acme/app', '--github']);
  assert.equal(out.reviews.some(r => r.author.startsWith('chatgpt-codex-connector')), false);
  assert.deepEqual(out.codex, {
    comment_id: 701,                                 // not 702 or 703: a person or another bot pasting the marker is not Codex
    author: 'chatgpt-codex-connector[bot]',
    updated_at: '2026-12-21T10:02:03Z',
    code_review: { status: 'completed', commit_sha: 'aaaa1111', on_head: true, has_any_findings: false, has_unresolved_findings: false },
    security_review: { status: 'completed', commit_sha: 'aaaa1111', on_head: true, has_any_findings: null, has_unresolved_findings: null },
  });
});

test('threads.sh github: .codex reports a round that is not a pass as it stands', () => {
  const marker = (state) => `<!-- codex-review-state:v1 ${typeof state === 'string' ? state : JSON.stringify(state)} -->`;
  const round = (commit_sha, status, any, unresolved) => ({ commit_sha, has_any_findings: any, has_unresolved_findings: unresolved, status });
  const notRun = round(null, null, null, null);
  const codex = (id, updated_at, state) => ({ id, user: { login: 'chatgpt-codex-connector[bot]', type: 'Bot' }, performed_via_github_app: { slug: 'chatgpt-codex-connector' }, updated_at, body: marker(state) });
  const codexOf = (comments) => harvestWith({ 'issue-comments.json': JSON.stringify([comments]) }).codex;

  assert.equal(codexOf([]), null);
  assert.equal(codexOf([codex(1, '2026-12-21T10:00:00Z', '{"code_review":}')]), null);   // a marker that is not JSON

  const stale = codexOf([codex(1, '2026-12-21T10:00:00Z', { code_review: round('aaaa0000', 'completed', true, true), security_review: notRun })]);
  assert.deepEqual(stale.code_review, { status: 'completed', commit_sha: 'aaaa0000', on_head: false, has_any_findings: true, has_unresolved_findings: true });
  assert.deepEqual(stale.security_review, { status: null, commit_sha: null, on_head: false, has_any_findings: null, has_unresolved_findings: null });

  const failed = codexOf([codex(1, '2026-12-21T10:00:00Z', { code_review: round('aaaa1111', 'failed', true, true), security_review: notRun })]);
  assert.deepEqual([failed.code_review.status, failed.code_review.on_head], ['failed', true]);

  // "running" is a stand-in: no status other than completed, failed and null has been observed.
  const latest = codexOf([
    codex(2, '2026-12-21T10:09:00Z', { code_review: round('aaaa1111', 'running', null, null) }),
    codex(1, '2026-12-21T10:00:00Z', { code_review: round('aaaa0000', 'completed', false, false) }),
  ]);
  assert.deepEqual([latest.comment_id, latest.code_review.status, latest.security_review], [2, 'running', null]);
});

test('threads.sh github: every gh api call gets --hostname', () => {
  const log = path.join(fsMod.mkdtempSync(path.join(osMod.tmpdir(), 'threads-gh-log-')), 'gh.log');
  try {
    const r = spawnSync('bash', [SCRIPT, '7', 'acme/app', '--github'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(FIXTURES, 'bin')}:${process.env.PATH}`, FIXTURES, GH_LOG: log },
    });
    assert.equal(r.status, 0, r.stderr);
    const lines = fsMod.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
    assert.ok(lines.length >= 4, `expected at least 4 gh api calls, got ${lines.length}`);
    for (const line of lines) assert.match(line, /(?:^| )--hostname github\.com(?: |$)/);

    const gheLog = `${log}.ghe`;
    const ghe = spawnSync('bash', [SCRIPT, '7', 'acme/app', '--github', '--hostname', 'ghe.example.com'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(FIXTURES, 'bin')}:${process.env.PATH}`, FIXTURES, GH_LOG: gheLog },
    });
    assert.equal(ghe.status, 0, ghe.stderr);
    const gheLines = fsMod.readFileSync(gheLog, 'utf8').trim().split('\n').filter(Boolean);
    assert.ok(gheLines.length >= 4);
    for (const line of gheLines) assert.match(line, /(?:^| )--hostname ghe\.example\.com(?: |$)/);
  } finally {
    fsMod.rmSync(path.dirname(log), { recursive: true, force: true });
  }
});

test('threads.sh emit: a threads payload larger than 128KiB still produces JSON', () => {
  const tmp = fsMod.mkdtempSync(path.join(osMod.tmpdir(), 'threads-big-'));
  const githubDir = path.join(tmp, 'github');
  fsMod.mkdirSync(githubDir);
  const node = {
    id: 'T0',
    isResolved: false,
    isOutdated: false,
    path: 'src/a.py',
    line: 12,
    originalLine: 12,
    diffSide: 'RIGHT',
    viewerCanResolve: true,
    first: { totalCount: 1, nodes: [{ databaseId: 101, author: { login: 'alice', __typename: 'User' }, body: `finding ${'x'.repeat(400)}` }] },
    last: { nodes: [{ author: { login: 'alice' }, body: 'last' }] },
  };
  const nodes = Array.from({ length: 400 }, (_, i) => ({
    ...node,
    id: `T${i}`,
    first: { totalCount: 1, nodes: [{ databaseId: 1000 + i, author: { login: 'alice', __typename: 'User' }, body: `finding ${i} ${'x'.repeat(400)}` }] },
  }));
  const pages = [{
    data: {
      repository: {
        pullRequest: {
          headRefOid: 'aaaa1111',
          reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
        },
      },
    },
  }];
  fsMod.writeFileSync(path.join(githubDir, 'graphql.json'), JSON.stringify(pages));
  fsMod.copyFileSync(path.join(FIXTURES, 'github/reviews.json'), path.join(githubDir, 'reviews.json'));
  fsMod.copyFileSync(path.join(FIXTURES, 'github/issue-comments.json'), path.join(githubDir, 'issue-comments.json'));
  try {
    const payloadBytes = JSON.stringify(nodes).length;
    assert.ok(payloadBytes > 128 * 1024, `fixture should exceed MAX_ARG_STRLEN, got ${payloadBytes}`);
    const r = spawnSync('bash', [SCRIPT, '7', 'acme/app', '--github'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(FIXTURES, 'bin')}:${process.env.PATH}`, FIXTURES: tmp },
      maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.threads.length, 400);
    assert.equal(out.unresolved, 400);
    assert.equal(out.head, 'aaaa1111');
  } finally {
    fsMod.rmSync(tmp, { recursive: true, force: true });
  }
});

test('threads.sh: usage error without a number', () => {
  const r = spawnSync('bash', [SCRIPT], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('threads.sh: forge, repo and host come from the git origin when not given', () => {
  const fs = require_fs();
  const os = require_os();
  for (const [origin, expect] of [
    ['git@github.com:acme/app.git', { forge: 'github', repo: 'acme/app', host: 'github.com' }],
    ['https://gitlab.example.com/grp/proj.git', { forge: 'gitlab', repo: 'grp/proj', host: 'gitlab.example.com' }],
    ['ssh://git@gitlab.example.com/grp/sub/proj', { forge: 'gitlab', repo: 'grp/sub/proj', host: 'gitlab.example.com' }],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-origin-'));
    spawnSync('git', ['-C', dir, 'init', '-q']);
    spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]);
    const r = spawnSync('bash', [SCRIPT, expect.forge === 'github' ? '7' : '45'], {
      cwd: dir, encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(FIXTURES, 'bin')}:${process.env.PATH}`,
        FIXTURES,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual({ forge: out.forge, repo: out.repo, host: out.host }, expect, origin);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function require_fs() { return fsMod; }
function require_os() { return osMod; }
