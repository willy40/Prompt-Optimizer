import { findMentions, formatMention } from '../shared/mentions';

/** Appends, on a last line, the `@path` mentions of the original that the rewrite lost. */
export function keepMentions(original: string, rewritten: string): string {
  const kept = new Set(findMentions(rewritten));
  const missing = findMentions(original).filter((path) => !kept.has(path));
  return missing.length ? `${rewritten}\n${missing.map(formatMention).join(' ')}` : rewritten;
}
