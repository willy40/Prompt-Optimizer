/** `@path` file mentions, as Claude Code reads them. */

/** Characters after which `@` starts a mention, besides the start of the text and whitespace. */
export const MENTION_OPENERS = '([{<"\'`„“«‘';

/** A path with whitespace is quoted: `@"a b.c"`. */
export function formatMention(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

const MENTION = /(?<=^|[\s([{<"'`„“«‘])@(?:"([^"\n]+)"|([^\s"]+))/g;
const TRAILING = /[.,;:!?)\]}>'"`”’»…]+$/;

/** Paths mentioned in the text, without duplicates; fenced code is not looked at. */
export function findMentions(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?(```|$)/g, ' ');
  const paths = new Set<string>();
  for (const [, quoted, bare] of prose.matchAll(MENTION)) {
    const path = quoted ?? bare?.replace(TRAILING, '');
    if (path) paths.add(path);
  }
  return [...paths];
}
