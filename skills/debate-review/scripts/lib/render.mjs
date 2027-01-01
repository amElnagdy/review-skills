// What gets posted: the round body and each inline comment, as Markdown both forges render.
// Severity on the PR is shown as a P-level inside a forge alert (CAUTION / WARNING / NOTE), so the
// reader sees a colour before a word. The JSON contract stays blocking / non-blocking; the level is
// computed here.
import { reviewerLabel } from './dispatch.mjs';

/** P0: blocking on the security axis. P1: any other blocking. P2: non-blocking. */
export function levelOf(finding) {
  if (finding.severity === 'blocking') return finding.axis === 'security' ? 'P0' : 'P1';
  return 'P2';
}

/** How many findings sit on each level. */
export function countLevels(findings) {
  const counts = { P0: 0, P1: 0, P2: 0 };
  for (const f of findings) counts[levelOf(f)] += 1;
  return counts;
}

/**
 * A finding with the severity that counts under the repo's review guide, and a note for the reader when
 * the guide disagrees with the reviewer. The guide decides, except that it cannot lower a blocking
 * security finding. A finding that names no axis might be one.
 */
export function underGuide(f) {
  if ((f.guide_severity ?? f.severity) === f.severity) return f;
  if (f.severity === 'blocking' && (f.axis ?? 'security') === 'security') {
    return { ...f, guide_note: '`REVIEW.md` makes this non-blocking, but a blocking security finding stays blocking.' };
  }
  return { ...f, severity: f.guide_severity, guide_note: `\`REVIEW.md\` makes this ${f.guide_severity}.` };
}

const ALERT = { P0: 'CAUTION', P1: 'WARNING', P2: 'NOTE' };

function statusPhrase(f) {
  if (f.status === 'contested') return 'contested. The second reviewer disagreed; the main reviewer holds it, reasons below.';
  return 'agreed by both reviewers.';
}

/** One inline comment. The HTML marker stays first so babysit-pr and the re-run check find it. */
export function renderInline(f) {
  const level = levelOf(f);
  const quote = (text) => text.split('\n').map(l => `> ${l}`.trimEnd()).join('\n');
  let body = `<!-- debate-review:${f.id} status=${f.status} severity=${f.severity} level=${level} -->\n`;
  body += `> [!${ALERT[level]}]\n`;
  body += quote(`**${level}, ${statusPhrase(f)}** ${f.claim}`) + '\n\n';
  if (f.evidence) body += `${f.evidence}\n\n`;
  if (f.recommendation) body += `Suggested: ${f.recommendation}\n\n`;
  if (f.debate_note) body += `_${f.debate_note}_\n`;
  if (f.guide_note) body += `\n_${f.guide_note}_\n`;
  return body;
}

/**
 * The one review body per head sha: marker, a count per level, who reviewed, the summary. `guide` is set
 * when the repo has a review guide, with the rules in it that the review could not follow.
 */
export function renderBody({ who, finalDoc, posted, unanchored, guide }) {
  const counts = countLevels(posted);
  const contested = posted.filter(f => f.status === 'contested').length;
  const agreed = posted.length - contested;

  let body = `<!-- debate-review head=${finalDoc.head} main=${who.main.implementer} debate=${who.debate.implementer} agreed=${agreed} contested=${contested} p0=${counts.P0} p1=${counts.P1} p2=${counts.P2} -->\n`;
  body += `| Level | Count |\n| --- | ---: |\n`;
  body += `| P0 | ${counts.P0} |\n| P1 | ${counts.P1} |\n| P2 | ${counts.P2} |\n| contested | ${contested} |\n\n`;
  body += `**debate-review** on \`${finalDoc.head.slice(0, 7)}\`, main \`${reviewerLabel(who.main)}\`, second \`${reviewerLabel(who.debate)}\`.${guide ? ' Judged by `REVIEW.md`.' : ''}\n\n`;
  body += `${finalDoc.summary || ''}\n`;

  if (unanchored.length > 0) {
    body += `\nFindings outside the diff (could not be anchored inline):\n`;
    for (const f of unanchored) {
      const where = f.line_start ? `${f.file}:${f.line_start}` : f.file;
      body += `\n- **${levelOf(f)}, ${f.status}.** \`${where}\` ${f.claim}`;
    }
    body += '\n';
  }
  if (guide?.unfollowed.length > 0) {
    body += `\nRules in \`REVIEW.md\` that this review does not follow. The guide decides what to report and how much it matters, not how the review runs:\n`;
    for (const rule of guide.unfollowed) body += `\n- ${rule.replace(/\s+/g, ' ').trim()}`;
    body += '\n';
  }
  return body;
}
