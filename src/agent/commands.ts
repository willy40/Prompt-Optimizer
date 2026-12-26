import type { SlashCommand } from '@anthropic-ai/claude-agent-sdk';
import type { SlashCommandInfo } from '../types';

/** The fields the panel needs, without the commands bound to the local terminal. */
export function toCommands(commands: SlashCommand[], terminal: ReadonlySet<string>): SlashCommandInfo[] {
  return commands
    .filter((command) => !terminal.has(command.name))
    .map(({ name, description, argumentHint, aliases }) => ({
      name,
      description,
      argumentHint,
      ...(aliases?.length ? { aliases } : {}),
    }));
}
