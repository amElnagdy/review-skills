import { randomBytes } from 'node:crypto';

/** Fence text the PR author can influence. Use a separate delimiter for each input. */
export function fence(value) {
  const tag = `untrusted-${randomBytes(8).toString('hex')}`;
  return `<${tag}>\n${value}\n</${tag}>`;
}

/** Fill {{KEY}} in one pass, so a "{{KEY}}" inside a value stays plain text. */
export function fillTemplate(template, vars) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => (Object.hasOwn(vars, key) ? vars[key] : match));
}
