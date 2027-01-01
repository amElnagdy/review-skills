# What gets posted

One review run per head sha. GitHub uses a `COMMENT` review; GitLab and Azure DevOps use comment
threads plus a summary. None can approve or request changes on the author's behalf. Inline comments
anchor to `line_start` through `line_end` on the new side of the diff. A finding whose file is not in
the diff, or whose lines are missing or invalid, is not posted inline: the review body lists it under
"Findings outside the diff", by file and line, or by file alone when it has no valid lines.

## Levels

Severity is shown on the PR as a level, computed by the script from the contract's fields:

| Level | Meaning | Alert |
| --- | --- | --- |
| P0 | blocking on the security axis | `[!CAUTION]` (red) |
| P1 | any other blocking finding | `[!WARNING]` (yellow) |
| P2 | non-blocking | `[!NOTE]` (blue) |

GitHub and GitLab (17.10+) render those alert blockquotes with colour; anything else, Azure DevOps
included, shows a plain quote, which still reads.

## Review body

```
<!-- debate-review head=<sha> main=<implementer> debate=<implementer> agreed=<n> contested=<m> p0=<a> p1=<b> p2=<c> -->
| Level | Count |
| --- | ---: |
| P0 | <a> |
| P1 | <b> |
| P2 | <c> |
| contested | <m> |

**debate-review** on `<sha7>`, main `<implementer/model>`, second `<implementer/model>`.

<final.summary>
```

The body names the model when the lane sets one (`opencode/big-pickle`, `claude/sonnet`), so two lanes
on the same implementer still read as two distinct reviewer labels. With no model dial on the lane, it
shows the implementer alone. The HTML marker keeps `main=<implementer> debate=<implementer>`: the model
is a lane detail, and changing marker fields would break older `babysit-pr` parsers.

With a `REVIEW.md` at the root of the repo, the reviewer line ends with ``Judged by `REVIEW.md`.`` and the
levels follow that guide. When the guide has rules the review does not follow, the body ends with a list of
them.

## Inline comment

```
<!-- debate-review:<id> status=<agreed|contested> severity=<blocking|non-blocking> level=<P0|P1|P2> -->
> [!CAUTION | WARNING | NOTE]
> **<level>, agreed by both reviewers.** <claim>

<evidence>

Suggested: <recommendation>

_<debate_note>_

_<guide note>_
```

The last line is there only when the repo's `REVIEW.md` and the reviewer disagree on the severity:
`` `REVIEW.md` makes this non-blocking. ``, the same with `blocking`, or `` `REVIEW.md` makes this
non-blocking, but a blocking security finding stays blocking. ``

Azure DevOps prepends `<!-- debate-review finding=<content-hash> head=<sha> [attempt=<id>] -->` to
identify threads that landed before a posting failure. A retry without `--force` resumes the exact
saved payload from `run.json` before checkout; inline and summary threads are reused, and forced runs
use the attempt id to avoid matching an older completed review. `--force` always starts a fresh review.

A contested finding's first line reads `**<level>, contested. The second reviewer disagreed; the
main reviewer holds it, reasons below.** <claim>`.

## Commit status

With `--status` on GitHub, after the review posts, the reviewed sha gets one commit status:

| Field | Value |
| --- | --- |
| `context` | `debate-review` |
| `state` | `failure` when the body counts any P0 or P1, else `success` |
| `description` | `Blocks the merge: 1 P0, 2 P1` or `No P0 or P1` |
| `target_url` | the review |

Only the run that reviewed the head sets it. A run that finds the head already reviewed exits 3 and sets
nothing, because an old marker does not say who wrote it or how much of the PR was read.

## Why the HTML markers

- `babysit-pr` finds these threads by the `<!-- debate-review` marker, not by a `[bot]` author. The
  review is posted from the user's own account, so there is no bot author to match on.
- `head=<sha>` lets a re-run detect that this push already has a review and skip it (or `--force`).
- Replies inside a thread keep babysit-pr's attribution line: `I am <model-slug> writing on behalf of <user>.`
