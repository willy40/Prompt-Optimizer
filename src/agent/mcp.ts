import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk';
import type { McpServer } from '../types';

/** Shorter values are flags and the like, not secrets. */
const MIN_SECRET = 8;

/**
 * Strings of the server configurations that may be secret: environment values, headers, URLs and
 * arguments. Error texts can quote them, so they are masked there.
 */
export function mcpSecrets(statuses: McpServerStatus[]): string[] {
  const secrets = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    // Also the parts, e.g. the token of `Bearer x`, `--key=x` or `?token=x`.
    for (const part of [value, ...value.split(/[\s=?&#@]+/)]) {
      if (part.length >= MIN_SECRET) secrets.add(part);
    }
  };
  for (const { config } of statuses) {
    if (!config) continue;
    if ('env' in config) Object.values(config.env ?? {}).forEach(add);
    if ('headers' in config) Object.values(config.headers ?? {}).forEach(add);
    if ('args' in config) config.args?.forEach(add);
    if ('url' in config) add(config.url);
  }
  // Longest first, so a whole value goes before its parts.
  return [...secrets].sort((a, b) => b.length - a.length);
}

export function redact(text: string, secrets: string[]): string {
  return secrets.reduce((result, secret) => result.replaceAll(secret, '***'), text);
}

/** Copies the few fields the panel needs; the configuration never leaves this area. */
export function toMcpServer(status: McpServerStatus, secrets: string[]): McpServer {
  const { name, scope, tools, error } = status;
  return {
    name,
    status: status.status,
    ...(scope ? { scope } : {}),
    ...(status.status === 'connected' && tools ? { toolCount: tools.length } : {}),
    ...(error ? { error: redact(error, secrets) } : {}),
  };
}
