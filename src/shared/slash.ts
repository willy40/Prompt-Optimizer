/** SPEC 3.1: `/name` followed by whitespace or the end, so `/src/main.c` is not a command. */
const SLASH_COMMAND = /^\/[\p{L}\p{N}_:-]+(?:\s|$)/u;

/**
 * The commands the extension answers itself (SPEC 3.1). The matching functions below and the
 * suggestions (SPEC 3.9) both read this table.
 */
export const OWN_COMMANDS = {
  mcp: { name: 'mcp', aliases: [], argumentHint: '', description: 'Serwery MCP: stan, włączanie i ponowne łączenie' },
  resume: { name: 'resume', aliases: ['continue'], argumentHint: '[szukany tekst]', description: 'Wznów wcześniejszą rozmowę' },
  usage: { name: 'usage', aliases: ['cost'], argumentHint: '', description: 'Koszt i tokeny tej rozmowy' },
} satisfies Record<string, { name: string; aliases: string[]; argumentHint: string; description: string }>;

const anyOf = ({ name, aliases }: { name: string; aliases: string[] }) => `/(?:${[name, ...aliases].join('|')})`;
const MCP = new RegExp(`^${anyOf(OWN_COMMANDS.mcp)}$`);
const COST = new RegExp(`^${anyOf(OWN_COMMANDS.usage)}$`, 'i');
const RESUME = new RegExp(`^${anyOf(OWN_COMMANDS.resume)}(?:\\s+([\\s\\S]*))?$`, 'i');

/** SPEC 3.1: a bare `/mcp` is handled by the panel itself. */
export function isMcpPanelCommand(text: string): boolean {
  return MCP.test(text.trim());
}

/** SPEC 3.1: a bare `/cost` or `/usage` is answered by the extension host. */
export function isCostCommand(text: string): boolean {
  return COST.test(text.trim());
}

/** SPEC 3.1: the search text of `/resume` or `/continue`; undefined for any other message. */
export function resumeSearch(text: string): string | undefined {
  const match = RESUME.exec(text.trim());
  return match ? (match[1] ?? '') : undefined;
}

/** `/clear` empties the conversation; Claude runs it. */
export function isClearCommand(text: string): boolean {
  return /^\/clear(?:\s|$)/.test(text.trim());
}

export function isSlashCommand(text: string): boolean {
  return SLASH_COMMAND.test(text.trim());
}
