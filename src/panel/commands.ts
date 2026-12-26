import type { SlashCommandInfo } from '../types';

export const MAX_COMMANDS = 1000;
export const MAX_NAME = 100;
export const MAX_HINT = 100;
export const MAX_DESCRIPTION = 1000;
const MAX_ALIASES = 10;

/** SPEC 3.1 reads these as a command; anything else would be rewritten by Azure when sent. */
const NAME = /^[\p{L}\p{N}_:-]+(?: \(MCP\))?$/u;

const isName = (name: unknown): name is string => typeof name === 'string' && name.length <= MAX_NAME && NAME.test(name);

/** One line of at most `max` characters. */
function cap(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const line = value.slice(0, max * 2).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Names and texts come from projects, plugins and MCP servers: bounded before they reach the view. */
export function cleanCommands(commands: SlashCommandInfo[]): SlashCommandInfo[] {
  return commands
    .filter((command) => isName(command.name))
    .slice(0, MAX_COMMANDS)
    .map(({ name, description, argumentHint, aliases }) => {
      const names = aliases?.filter(isName).slice(0, MAX_ALIASES);
      return {
        name,
        description: cap(description, MAX_DESCRIPTION),
        argumentHint: cap(argumentHint, MAX_HINT),
        ...(names?.length ? { aliases: names } : {}),
      };
    });
}
