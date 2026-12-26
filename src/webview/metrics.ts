import type { SessionMetrics, TurnUsage } from '../types';

const count = (value: number) => value.toLocaleString('pl-PL');

export const TURN_USAGE_TITLE =
  'Tokeny tej operacji w głównej rozmowie. „Subagenci i inne” to tokeny subagentów i wywołań wewnętrznych. ' +
  'Koszt to szacunek obejmujący wszystko.';

/** The line under an answer. It wraps only between its parts. */
export function formatTurnUsage(usage: TurnUsage): string {
  const parts = [
    `Wejście ${count(usage.inputTokens)}`,
    `Wyjście ${count(usage.outputTokens)}`,
    `Cache odczyt ${count(usage.cacheReadTokens)}`,
    `Cache zapis ${count(usage.cacheCreationTokens)}`,
  ];
  if (usage.costUsd !== undefined) parts.push(`$${usage.costUsd.toFixed(4)}`);
  if (usage.otherTokens) parts.push(`subagenci i inne: ${count(usage.otherTokens)}`);
  return parts.map((part) => part.replaceAll(' ', '\u00a0')).join('\u00a0· ');
}

/** Rows of the session metrics card, as label and value. */
export function formatMetrics(metrics: SessionMetrics): [string, string][] {
  return [
    ['Szacowany koszt sesji', metrics.costUsd === undefined ? 'nieznany' : `$${metrics.costUsd.toFixed(4)}`],
    ['Tokeny wejściowe (Input)', count(metrics.inputTokens)],
    ['Tokeny wyjściowe (Output)', count(metrics.outputTokens)],
    ['Tokeny z cache: Cache read', count(metrics.cacheReadTokens)],
    ['Tokeny z cache: Cache creation', count(metrics.cacheCreationTokens)],
  ];
}
