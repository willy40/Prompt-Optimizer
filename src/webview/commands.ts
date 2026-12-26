// The `/` suggestions' logic, without DOM.

import { OWN_COMMANDS } from '../shared/slash';
import type { SlashCommandInfo } from '../types';

export interface CommandToken {
  /** Position of the `/`. */
  start: number;
  /** Text between the `/` and the caret. */
  query: string;
  /** The whole token without the `/`. */
  typed: string;
}

export interface CommandMatch {
  command: SlashCommandInfo;
  /** Set when an alias matched better than the name. */
  alias?: string;
}

/**
 * The command being typed at the caret: the `/` is the first character of the message, which
 * holds nothing but that token, and a second `/` makes it a path.
 */
export function commandAt(text: string, caret: number): CommandToken | undefined {
  const match = /^(\s*)\/([^\s/]*)$/.exec(text);
  if (!match) return undefined;
  const [, space = '', typed = ''] = match;
  const start = space.length;
  return caret > start ? { start, query: text.slice(start + 1, caret), typed } : undefined;
}

export function insertCommand(text: string, { start }: CommandToken, name: string): { text: string; caret: number } {
  const next = `${text.slice(0, start)}/${name} `;
  return { text: next, caret: next.length };
}

const namesOf = ({ name, aliases = [] }: SlashCommandInfo) => [name, ...aliases];

/** The extension's own commands first; they replace Claude's rows with the same name or alias. */
export function mergeCommands(commands: SlashCommandInfo[]): SlashCommandInfo[] {
  const merged: SlashCommandInfo[] = Object.values(OWN_COMMANDS);
  const own = new Set(merged.flatMap(namesOf));
  const seen = new Set<string>();
  const others = commands.filter((command) => {
    if (seen.has(command.name) || namesOf(command).some((name) => own.has(name.toLowerCase()))) return false;
    seen.add(command.name);
    return true;
  });
  return [...merged, ...others];
}

/** Exact, prefix, a part after `:`, `-` or `_`, substring; 4 is left for the description. */
function nameRank(name: string, query: string): number | undefined {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if ([...name.matchAll(/[:_-]/g)].some(({ index }) => name.startsWith(query, index + 1))) return 2;
  return name.includes(query) ? 3 : undefined;
}

/** Matching commands, best first; equal ones keep their order. Case is ignored. */
export function rankCommands(commands: SlashCommandInfo[], query: string): CommandMatch[] {
  const wanted = query.toLowerCase();
  if (!wanted) return commands.map((command) => ({ command }));
  const ranked: { match: CommandMatch; rank: number }[] = [];
  for (const command of commands) {
    let best: number | undefined;
    let alias: string | undefined;
    namesOf(command).forEach((name, i) => {
      const found = nameRank(name.toLowerCase(), wanted);
      // Within one rank the name goes before an alias.
      const rank = found === undefined ? undefined : found * 2 + (i ? 1 : 0);
      if (rank === undefined || (best !== undefined && best <= rank)) return;
      best = rank;
      alias = i ? name : undefined;
    });
    if (best === undefined && command.description.toLowerCase().includes(wanted)) best = 8;
    if (best !== undefined) ranked.push({ match: { command, ...(alias ? { alias } : {}) }, rank: best });
  }
  return ranked.sort((a, b) => a.rank - b.rank).map(({ match }) => match);
}

/**
 * Whether Enter sends the message instead of completing: the token already is a command,
 * and the user has not moved to another row.
 */
export function sendsAsTyped(commands: SlashCommandInfo[], { typed }: CommandToken, moved: boolean): boolean {
  return !moved && commands.some((command) => namesOf(command).includes(typed));
}

/** Where the selection goes when the list is replaced: it stays on its command if that is still there. */
export function keepSelection(matches: CommandMatch[], name: string | undefined): number {
  return Math.max(0, matches.findIndex((match) => match.command.name === name));
}
