import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type { UsageInfo, UsageWindow } from '../types';

/**
 * The SDK marks this call as experimental: it may change or disappear, so any
 * failure or unexpected shape only means that the usage is not known.
 */
export async function readUsage(query: Query): Promise<UsageInfo | undefined> {
  const response = await request(query);
  const limits = property(response, 'rate_limits');
  const session = toWindow(property(limits, 'five_hour'));
  if (!session) return undefined;
  const week = toWindow(property(limits, 'seven_day'));
  return week ? { session, week } : { session };
}

/** Estimated cost of the conversation so far, in USD. */
export async function readSessionCost(query: Query): Promise<number | undefined> {
  const total = property(property(await request(query), 'session'), 'total_cost_usd');
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : undefined;
}

function request(query: Query): Promise<unknown> {
  return query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
}

function toWindow(value: unknown): UsageWindow | undefined {
  const percent = property(value, 'utilization');
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return undefined;
  const resetsAt = property(value, 'resets_at');
  return typeof resetsAt === 'string' ? { percent, resetsAt } : { percent };
}

function property(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}
