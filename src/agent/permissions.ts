import { randomUUID } from 'node:crypto';
import type { CanUseTool, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { PermissionBroker, PermissionDecision, PermissionRequest } from '../types';

const DENIED = 'Użytkownik odmówił wykonania tego narzędzia.';
const KEEP_PLANNING = 'Użytkownik chce dalej planować. Nie zaczynaj wdrażania.';
const CANCELLED = 'Prośba o zgodę została anulowana.';
const BROKER_FAILED = 'Nie udało się zapytać użytkownika o zgodę.';

function deny(message: string): PermissionResult {
  return { behavior: 'deny', message };
}

/** Resolves to `deny` as soon as the signal aborts, even if the broker does not. */
function decide(
  broker: PermissionBroker,
  request: PermissionRequest,
  signal: AbortSignal,
): Promise<PermissionDecision> {
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve('deny');
    signal.addEventListener('abort', onAbort, { once: true });
    broker
      .request(request, signal)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** `session` aborts when the query that asked is torn down. */
export function createCanUseTool(broker: PermissionBroker, session: AbortSignal): CanUseTool {
  return async (toolName, input, options) => {
    const signal = AbortSignal.any([options.signal, session]);
    if (signal.aborted) return deny(CANCELLED);

    const suggestions = options.suggestions ?? [];
    const canAlwaysAllow = suggestions.length > 0 && !options.suppressAlwaysAllowRule;
    const request: PermissionRequest = {
      id: randomUUID(),
      toolName,
      input,
      title: options.title,
      description: options.description ?? options.decisionReason,
      canAlwaysAllow,
      defaultToNo: options.defaultToNo ?? false,
    };

    let decision: PermissionDecision;
    try {
      decision = await decide(broker, request, signal);
    } catch {
      return deny(BROKER_FAILED);
    }
    if (signal.aborted) return deny(CANCELLED);

    if (decision === 'deny') return deny(toolName === 'ExitPlanMode' ? KEEP_PLANNING : DENIED);
    if (decision === 'allow_always' && canAlwaysAllow) {
      return { behavior: 'allow', updatedPermissions: suggestions };
    }
    return { behavior: 'allow' };
  };
}
