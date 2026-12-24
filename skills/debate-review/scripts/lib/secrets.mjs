// Best-effort check of rendered forge output. A match identifies a format, not its source.
/** Each pattern stays fast on a long near-match: the sk- lookaheads are capped, and a JWT starts only at a word start. */
const SECRETS = [
  // The run after the header must mix cases and digits: a file path or a commit SHA near the header is no key.
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,300}?(?=[a-z0-9+/]{0,200}[A-Z])(?=[A-Z0-9+/]{0,200}[a-z])(?=[A-Za-z+/]{0,200}\d)[A-Za-z0-9+/]{40,}/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['AWS access key', /\b(?:AKIA|ASIA(?!PACIFIC))[A-Z0-9]{16}\b/g],
  ['Google API key', /\bAIza[A-Za-z0-9_-]{35}/g],
  ['Slack token', /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g],
  ['Stripe live key', /\b[rs]k_live_[A-Za-z0-9]{16,}/g],
  ['AI provider key', /\bsk-(?:(?:or-v1-)?[a-f0-9]{32,}|(?=[\w-]{0,200}\d)(?=[\w-]{0,200}[A-Z])[\w-]{32,})/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['JWT', /(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g],
];

/** Documentation values: AWS keys that end in EXAMPLE, and a token prefix followed only by x. The whole match must fit. */
const PLACEHOLDER = /^(?:(?:AKIA|ASIA)[A-Z0-9]{9}EXAMPLE|(?:gh[pousr]_|github_pat_|glpat-|AIza|xox[a-z]-|[rs]k_live_|npm_)[xX_-]+)$/;

function hasMatch(value, pattern) {
  for (const [hit] of value.matchAll(pattern)) if (!PLACEHOLDER.test(hit)) return true;
  return false;
}

const secretKinds = value => SECRETS
  .filter(([, pattern]) => hasMatch(value, pattern))
  .map(([kind]) => kind);

/** Where a review holds something shaped like a secret: "GitHub token in the summary". Never the value. */
export function findSecrets(body, comments) {
  const found = secretKinds(body).map(kind => `${kind} in the summary`);
  comments.forEach((c, i) => {
    const inPath = secretKinds(c.path);
    const place = inPath.length ? `comment ${i + 1}` : `the comment on ${c.path}:${c.line}`;
    found.push(...inPath.map(kind => `${kind} in the path of ${place}`), ...secretKinds(c.body).map(kind => `${kind} in ${place}`));
  });
  return found;
}

export function assertNoSecrets(body, comments, { outDir, resumed = false } = {}) {
  const found = findSecrets(body, comments);
  if (!found.length) return;
  const where = outDir ? ` Inspect the private artifacts in ${outDir}.` : '';
  const retry = resumed ? ' This saved Azure review remains blocked on retry.' : '';
  throw new Error(`Publication blocked. Possible secret detected (${found.join('; ')}).${where}${retry}`);
}
