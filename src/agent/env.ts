/** Upper-case names; Windows environment variable names are case-insensitive. */
const BLOCKED = new Set([
  // SPEC section 6.
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN1',
  'OPENAI_API_KEY',
  'OPENAI_ENDPOINT',
  // Old names, no longer read, but may still be set.
  'OPENAI_KEY',
  'AZURE_OPENAI_KEY',
  'AZURE_OPENAI_ENDPOINT',
  // Set by a parent Claude Code session.
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS',
]);

const BLOCKED_PREFIXES = ['CLAUDE_CODE_SESSION_', 'CLAUDE_CODE_CHILD_', 'CLAUDE_CODE_MESSAGING_'];

export function buildAgentEnv(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const upper = name.toUpperCase();
      return !BLOCKED.has(upper) && !BLOCKED_PREFIXES.some((prefix) => upper.startsWith(prefix));
    }),
  );
}
