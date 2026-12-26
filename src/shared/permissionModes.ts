import type { PermissionMode } from '../types';

/** The modes offered in the panel, in picker order. `bypassPermissions` and `dontAsk` are never offered. */
export const PERMISSION_MODES: Record<PermissionMode, { label: string; title: string }> = {
  default: { label: 'Manual', title: 'Claude pyta o zgodę przed edycją plików i uruchamianiem poleceń.' },
  acceptEdits: { label: 'Accept edits', title: 'Edycje plików bez pytania; o pozostałe działania Claude pyta.' },
  plan: { label: 'Plan', title: 'Claude najpierw bada i planuje; wdraża dopiero po akceptacji planu.' },
  auto: { label: 'Auto', title: 'Claude sam ocenia, które działania są bezpieczne; o resztę może zapytać.' },
};

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && Object.hasOwn(PERMISSION_MODES, value);
}
