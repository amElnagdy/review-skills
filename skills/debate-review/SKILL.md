---
name: debate-review
description: Two-model debate review of a GitHub PR, GitLab MR, Azure DevOps PR, or local working tree, posted as inline comments or printed. Use for any PR/MR review request, or a local review before a PR exists.
license: MIT
compatibility: Requires Node 18+, Git 2.31+ for Azure DevOps, `gh` (GitHub), `glab` (GitLab) or `az` (Azure DevOps) authenticated, and delegate-skills installed for the main/debate lanes.
metadata:
  version: 0.2.0
---

# debate-review

Two models argue before anything is posted. A main reviewer finds issues. A debate reviewer tries to
knock them down and may add its own. The main reviewer then makes the final call, and one review with
inline comments lands on the PR or MR. It posts from the user's own `gh`, `glab` or `az` account as a
non-approval review or comment. It never approves and never requests changes.

You are the orchestrator. You run one command and relay the result. You do not review the diff
yourself, and you do not touch the PR.

## Run it

```bash
node "<skill-dir>/scripts/review-pr.mjs" --local [--base <ref>]
node "<skill-dir>/scripts/review-pr.mjs" <pr-url | number> [--dry-run | --status]
```

- If the user wants a review and there is no PR/MR URL, run `--local` from the repo (or `--repo-dir`). Do not invent a URL. Relay stdout. `--local` never talks to a forge and rejects non-UTF-8 Git paths rather than decoding them lossily.
- `<pr-url>` is a GitHub `/pull/N`, GitLab `/-/merge_requests/N`, or Azure DevOps
  `/_git/<repo>/pullrequest/N` URL (`dev.azure.com` or the legacy `*.visualstudio.com`). A bare number
  resolves against the cwd's `origin`, including Azure DevOps https and `ssh.dev.azure.com:v3/` remotes.
- `--dry-run` prints a live PR review instead of posting it. It does not combine with `--local`.
- `--status` also marks the reviewed commit on GitHub as `debate-review`: `failure` when a P0 or P1 was
  posted, contested ones included, else `success`. Pass it when the repo's rules require that check, or
  the user asks for the review to hold the merge. Each push needs its own review, because the mark belongs
  to one commit. It refuses a PR that does not target the default branch; review that one without it, then
  again with `--status --force` once it does. Use the same two flags for a head reviewed without a mark. Never set
  the mark any other way.
- Azure DevOps needs `az` logged in (`az login`) with access to the project. No extension is required,
  the script talks to the REST API through `az rest`. A review there is N inline comment threads plus
  one closed summary thread, since Azure DevOps has no single review object; the alert blockquotes
  render as plain quotes, which still read.
- The reviewers are two delegate-skills lanes, `review-main` and `review-debate`. If either is missing
  the script says so. Add them with `delegate-setup`. Pick two different implementers, since the debate
  is only worth something when the second model doesn't share the first one's blind spots (main
  `claude` or `grok`, debate `codex` at high effort is a good pair). A lane's model dial is reported
  as part of the reviewer label (`implementer/model`), so two lanes on one implementer stay
  distinguishable, but they are not a substitute for a second CLI. For a one-off, pass
  `--main <implementer>` or `--debate <implementer>`. Only implementers whose relay has `--read-only`
  are accepted. These two lanes belong to the reviewer. Don't point them at a lane you use for other
  work, such as a plan-debate lane.
- Reviewer relays are capability-probed for an isolated mode. Codex reviewers use
  `--ignore-user-config` so unrelated user/project MCP authentication cannot abort the review;
  OpenCode reviewers use `--pure`. Older relays still run read-only with a warning.
- The script writes the diff, the commit list and the list of files into the disposable checkout, and
  the briefs point at them. A long spec, findings list or debate goes there too, because `agy` takes its
  brief on the command line and Windows caps that. A `claude` or `agy` reviewer has no shell in
  `--read-only`, so its brief forbids commands; a run that a refused tool ended gets one second attempt.
  Other reviewers keep `git diff` as well.
- `--spec <path|->` feeds the Spec axis when the spec is not a linked forge issue. The script only
  discovers specs from `#N` issue references in the PR title, body, and commits, and under `--local`
  it discovers none at all, so a repo whose requirements live in Jira, Confluence, or a plan doc gets
  the Spec axis silently skipped. Write the requirements to a file and pass it. Pairs with `--local`,
  where the reviewers otherwise have nothing to check the diff against.
- `--check` starts each reviewer on a one-line read-only brief and prints `ok` or `FAIL` with the reason per role, exit `1` on any failure. Run it once on every machine after setting up the lanes, in a trusted repo, not an untrusted PR checkout; it catches a reviewer that is not installed, not signed in, out of quota, or refused by its sandbox before a PR waits on it. `--check` runs in the real cwd (or `--repo-dir`) and does not delete files; it warns if project agent config is present or if both roles resolve to the same reviewer (same implementer, with the same model or with a model missing on either side).
- After the diff is computed, project agent config is removed from the disposable checkout (`.claude`, `.codex`, `.cursor`, `.opencode`, `opencode.json`/`opencode.jsonc`, `.mcp.json`, and similar) so a PR cannot run hooks or MCP servers on the reviewer machine. Reviewers still see those paths in the commit diff. `--local` sanitizes the snapshot clone only, never the user's working tree.
- Live PRs and `--dry-run` use recognized instruction and standards files from the merge base. This includes exact document imports such as `@docs/style.md`. Proposed edits remain in the diff. `--local` keeps the snapshot's own rules.
- A `REVIEW.md` at the repo root is the maintainers' review guide. The script finds it, and it decides what the reviewers report and which findings are blocking. It cannot lower a blocking security finding or change how the review runs. When the review lists rules it does not follow, relay that list. Don't write or edit the guide unless asked.
- Live reviews still post automatically. The reviewers treat PR content and earlier findings as evidence and are asked to read only within the checkout. These instructions do not enforce filesystem isolation.
- If publication or a dry-run preview is blocked by a possible credential, report the detector's location and the artifact directory without quoting the value or retrying. A match can be a false positive. Raw artifacts may contain sensitive text.
- Exit code `3` means this head sha already has a debate-review. Re-run with `--force` to post again. Nothing was marked either.
- A run takes minutes, since it is two or three implementer sessions back to back. Run it in the
  background and report the printed URL when it finishes. Don't poll tightly.

All flags: `--help`. Contracts: [references/schema.md](references/schema.md). What gets posted:
[references/comment-format.md](references/comment-format.md). The reviewer briefs live in `assets/prompts/`
and the script fills them in; you don't need to read them.

## After it posts

Each posted comment carries a `<!-- debate-review:<id> status=... -->` marker. `babysit-pr` handles
GitHub and GitLab rounds (verify, fix blockers, reply, resolve). It cannot harvest Azure DevOps yet,
so relay Azure findings directly to the user. Don't act on the findings yourself unless asked.

## Artifacts

`~/.cache/debate-review/<owner>__<repo>/<N>/<head>/` holds `run.json` (all three documents, timings,
what was posted) plus `main/`, `debate/`, and `final/`, each with the brief sent and the relay's
`result.json`.
`--local` writes under `~/.cache/debate-review/local/<repo>/<branch>/<head>/` instead.
