# review-skills

[![tests](https://img.shields.io/github/actions/workflow/status/amElnagdy/review-skills/tests.yml?branch=master&label=tests)](https://github.com/amElnagdy/review-skills/actions/workflows/tests.yml)
[![skills.sh](https://www.skills.sh/b/amElnagdy/review-skills)](https://www.skills.sh/amElnagdy/review-skills)
[![License](https://img.shields.io/github/license/amElnagdy/review-skills)](LICENSE)

**Two models argue over a pull request before anything is posted. You keep the merge.**

`debate-review` has a main reviewer read the PR, a second reviewer try to knock its findings down,
and the main reviewer make the final call. One review with inline comments lands on the PR, posted
from your own `gh`, `glab`, or `az` account. `babysit-pr` then works the rounds: verifies each finding, fixes
the blockers, replies in-thread, resolves, and re-triggers the next review. Both skills run through
whatever coding agent you already drive (Claude Code, Codex, Cursor, OpenCode, Grok, and others) and
the model subscriptions you already pay for.

```bash
npx skills add amElnagdy/review-skills
```

Then ask your agent:

```text
Use $debate-review on https://github.com/owner/repo/pull/123
Use $debate-review --local on this repo before I open a PR.
Use $babysit-pr on PR 123 until it is ready to merge.
```

```mermaid
flowchart LR
  P["PR or MR"] --> M["Main reviewer<br/>lane review-main"]
  M -->|"findings"| D["Debate reviewer<br/>lane review-debate"]
  D -->|"confirm / refute / downgrade / add"| F["Main reviewer<br/>final call"]
  F --> R["One review<br/>inline P0 / P1 / P2"]
  R --> B["$babysit-pr<br/>verify, fix, reply, resolve"]
  B -->|"push, re-run"| M
```

## The skills

| Skill | Job | Never does |
| --- | --- | --- |
| [`debate-review`](skills/debate-review/SKILL.md) | Reviews a GitHub PR, GitLab MR or Azure DevOps PR with two models in sequence and posts non-approval inline comments plus a summary. Findings that survive the debate are posted as agreed; findings the second model refuted but the main reviewer kept are posted as contested, with both sides' reasoning. | Edit code, approve, request changes, post twice for the same head sha. |
| [`babysit-pr`](skills/babysit-pr/SKILL.md) | Harvests every reviewer thread on the PR (debate-review, Codex, Greptile, any bot), checks each finding against the code, fixes what is real, replies in-thread with evidence and attribution, resolves, and re-runs the review for the next round. Reports when the PR meets the merge gate. | Merge, resolve a thread it did not answer, reply as anyone other than "model on behalf of user". |

## Requirements

- Node 18 or newer.
- Git 2.31 or newer for Azure DevOps (`--config-env` keeps the access token out of command arguments).
- `gh` (GitHub), `glab` (GitLab, including self-hosted) or `az` (Azure DevOps) logged in to an account
  that can comment on the PR. Reviews and replies post as that account. Azure DevOps needs no `az`
  extension: the script uses `az rest` against the REST API.
- [delegate-skills](https://github.com/amElnagdy/delegate-skills), which dispatches the reviewer
  models through the `*-delegate` relays, read-only.
- Two delegate lanes named `review-main` and `review-debate`. Create them once with `$delegate-setup`:

  ```text
  Use $delegate-setup to add two lanes: review-main on claude at high effort and review-debate on codex at high effort.
  ```

  Pick two different implementers. The debate is only worth something when the second model does not
  share the first one's blind spots. A lane's model dial is reported as part of the reviewer label
  (`implementer/model`), so two lanes on one implementer stay distinguishable, but they are not a
  substitute for a second CLI. Keep these lanes for the reviewer; if you already use a `debate`
  lane for plan debates, leave it alone. Only implementers whose relay supports `--read-only` are
  accepted, so the reviewers cannot touch your tree.

  Reviewers run inside a disposable checkout of the PR head (or a `--local` snapshot). After the
  diff is computed, project agent config such as `.claude`, `.codex`, `.cursor`, `.opencode`,
  `opencode.json`, and `.mcp.json` is deleted from that checkout so a PR cannot execute hooks or
  start MCP servers on the reviewer machine. The commit diff still includes those files. `--local`
  never modifies your working tree; `--check` also leaves the real tree alone and warns if those
  paths are present.

  Then confirm both reviewers start on this machine, in about half a minute. It warns when both roles
  resolve to the same reviewer: same implementer, and either the same model or no model dial:

  ```bash
  node <skill-dir>/scripts/review-pr.mjs --check
  ```

## What a review looks like

Each finding is one inline comment, anchored to the lines it is about, rendered as a forge alert so
the colour reads before the words:

| Level | Meaning | Rendered as |
| --- | --- | --- |
| P0 | blocking, security | `[!CAUTION]` |
| P1 | blocking, anything else | `[!WARNING]` |
| P2 | non-blocking | `[!NOTE]` |

The review body carries a level count table, the reviewer label (`implementer`, or
`implementer/model` when the lane sets a model dial), and a short summary. Each comment and the
body start with an HTML marker (`<!-- debate-review ... -->`) that `babysit-pr` uses to recognise the
threads, since they are posted from your account rather than a bot's. One review per head sha: a
re-run on the same push exits with code 3 instead of posting again. Templates and the marker format
are in [`comment-format.md`](skills/debate-review/references/comment-format.md); the JSON contract
between the three passes is in [`schema.md`](skills/debate-review/references/schema.md).

The reviewers are prompted for precision, not volume: blocking bugs with a concrete trigger and wrong
result, spec and standards violations quoted against the rule, and little else. The second reviewer
can only refute a finding when it can point at the code that makes it impossible. Findings below the
confidence floor are dropped before anything is posted.

## Your own rules: `REVIEW.md`

A finding that must stop one project is a small note in another. Put a `REVIEW.md` at the root of the
repository to say which is which, and every reviewer follows it:

```markdown
# Review guide

## What holds a merge
- A user loses data, or sees someone else's.
- A command or a page that worked before now fails.

## What does not
- A wrong label, date or color. It goes to an issue.

## Do not report
- Anything under `generated/`.
```

The project decides what matters, and the skill decides how the review runs:

| When the two disagree on | Who wins |
| --- | --- |
| What to report, and what to skip | `REVIEW.md` |
| Whether a finding is blocking | `REVIEW.md`, except for a security finding |
| A security finding the reviewer calls blocking | The skill. It stays blocking, and the comment says that the guide disagrees |
| Evidence for each finding, the second reviewer, never approving | The skill. The review lists the rules it does not follow |

The security exception is in the script, not only in the prompt. It covers what the reviewers put on the
security axis, so it is as good as their judgment.

- The reviewers read the version at the merge base, so a PR cannot edit the rules it is judged by. A branch
  cut before the guide was merged has to take in the base branch first. `--local` uses the guide in your
  working tree.
- Only `REVIEW.md` at the root counts, in capitals. It can pull in other documents with `@docs/file.md`.
- Each run reads the whole PR and knows nothing of earlier reviews. A rule such as "later reviews only
  hold for serious defects" has no effect: every review is read as the first.
- `AGENTS.md` or `CLAUDE.md` says what the project's rules are. `REVIEW.md` says whether breaking one
  holds the merge. Claude Code's Code Review reads a file with the same name, so one guide can serve both.

## Holding the merge

A review comment stops nobody from merging. On GitHub, `--status` also marks the reviewed commit, and a
branch rule can require that mark:

1. Run the review with `--status`. The commit gets a `debate-review` status: `failure` when a P0 or P1
   was posted, contested ones included, otherwise `success`.
2. In the repository's rules for the default branch, turn on **Require status checks to pass** and add
   `debate-review`.

GitHub then refuses the merge while the review fails, and also when no review ran on the latest push.
The account needs write access to the repository.

Two limits to know:

- Anyone with write access can set a commit status, including an agent that uses your login. This holds
  an agent that forgot the review. It does not hold one that marks its own work. For that, post the
  status from a GitHub App and select the app as the expected source in the rule.
- A status belongs to the commit, so it counts for every PR that contains that commit. `--status`
  therefore refuses a PR that targets anything but the default branch. Require the status on the default
  branch only, and review a stacked PR with `--status --force` once it targets that branch.

## GitHub, GitLab and Azure DevOps

| | GitHub | GitLab | Azure DevOps |
| --- | --- | --- | --- |
| Review posting | `gh api`, PR review with inline comments | `glab api`, MR discussions with diff positions | `az rest`, one comment thread per finding plus a closed summary thread |
| Target URL | `/pull/<n>` | `/-/merge_requests/<n>` | `/_git/<repo>/pullrequest/<n>`, on `dev.azure.com` or `*.visualstudio.com` |
| Merge-blocking status (`--status`) | commit status | not implemented yet | not implemented yet |
| Spec source (`#123`) | issue | issue | work item |
| Alert colours | yes | 17.10+ | no, alerts fall back to plain quotes |
| Thread harvest (babysit-pr) | GraphQL review threads + REST reviews | discussions + notes | not implemented yet |
| Reply and resolve (babysit-pr) | verified live | implemented, not yet verified on a live instance | not implemented yet |
| Bot author detection | reliable (`Bot` type) | only when the instance exposes `author.bot`; debate-review threads are found by marker either way | n/a |

Azure DevOps has no single review object, so one debate-review is N inline threads plus one closed summary
thread carrying the marker. `--force` and the "already reviewed" check read the same marker back off
the PR's threads, so a re-run on an unchanged head still exits 3.

## Handling PR content

Live reviews, including `--dry-run`, use the merge-base versions of recognized instruction and
standards files such as `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` and `REVIEW.md`. The diff still shows proposed
rule changes. `--local` keeps the rules from your working tree snapshot.

Each reviewer gets the PR and earlier findings as evidence. The prompts ask reviewers to stay
inside the checkout. This does not enforce filesystem isolation. Reviews post automatically unless
the rendered summary, inline comments or paths match a known credential pattern. A match also
withholds a dry-run preview. These checks can miss sensitive text or flag examples. Treat the saved
briefs and raw results as private.

## Local preview

`--local` reviews the files on disk (committed, uncommitted, and untracked, honoring `.gitignore`)
against a base branch. It never calls a forge CLI. Reviewers see a throwaway snapshot, not your
working tree; agent config is stripped from that snapshot the same way as for a PR worktree.
`--dry-run` still needs a live PR; it only skips the post. The two flags do not combine. Local
snapshots reject non-UTF-8 Git paths instead of silently changing their bytes.

| Invocation | Source | Forge | Post |
| --- | --- | --- | --- |
| `--local` | Working tree snapshot | No | No |
| `<pr> --dry-run` | Live PR | Yes | No |
| `<pr>` | Live PR | Yes | Yes |

## Run it by hand

Your agent normally runs these for you. They are here for testing, CI, or when there is no agent in
the loop. `<skill-dir>` is the directory containing the skill's `SKILL.md`.

```bash
node "<skill-dir>/scripts/review-pr.mjs" --local                  # working tree; print, no forge
node "<skill-dir>/scripts/review-pr.mjs" <pr-url | number> --dry-run   # print, do not post
node "<skill-dir>/scripts/review-pr.mjs" <pr-url | number>             # post
"<babysit-skill-dir>/scripts/threads.sh" <number>                      # harvest one round as JSON
```

`review-pr.mjs --help` lists the flags: `--local` to review the working tree with no forge, `--main` /
`--debate` to override the lanes for one run, `--contested post|drop`, `--min-confidence`, `--timeout`
(default 30 minutes per reviewer), `--force` to post again on the same head, `--keep` to leave the
temporary worktree or snapshot clone. Every run leaves its briefs, raw model output, and the three JSON
documents under `~/.cache/debate-review/<owner>__<repo>/<N>/<head>/` so a surprising review can be
traced back to the pass that produced it.

## How this relates to the sibling repos

- [delegate-skills](https://github.com/amElnagdy/delegate-skills) is the transport. `review-pr.mjs`
  reads your lanes and calls the matching relay; this repo has no model code of its own.
- [guard-skills](https://github.com/amElnagdy/guard-skills) are review lenses for code an agent just
  wrote. The reviewers here cannot load them (the relays run the reviewer with skills disabled, on
  purpose), and they are tuned for a different job than Clean Code checks. Where a guard fits is the
  babysitter's own fixes: `babysit-pr` runs the matching guard on a fix before pushing it, when one is
  installed.

## Development

```bash
node --test test/*.test.mjs
```

The babysit tests run `threads.sh` end to end against fake `gh` and `glab` binaries in
`test/fixtures/babysit/`. The debate-review tests drive the Azure forge functions against a fake
`az` in `test/fixtures/azure/`. Both suites run without network.

## License

[MIT](LICENSE)
