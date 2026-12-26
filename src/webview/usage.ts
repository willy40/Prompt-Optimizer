import type { UsageInfo, UsageWindow } from '../types';

export interface UsageView {
  label: string;
  details: string;
  level: 'normal' | 'warning' | 'critical';
}

export function formatUsage({ session, week }: UsageInfo): UsageView {
  const details = [`Limit 5-godzinny: ${describe(session)}`];
  if (week) details.push(`Limit tygodniowy: ${describe(week)}`);
  details.push('Kliknij, aby odświeżyć.');
  return {
    label: `Sesja: ${Math.round(session.percent)}%`,
    details: details.join('\n'),
    level: session.percent >= 95 ? 'critical' : session.percent >= 80 ? 'warning' : 'normal',
  };
}

function describe({ percent, resetsAt }: UsageWindow): string {
  const used = `${Math.round(percent)}%`;
  const reset = resetsAt ? new Date(resetsAt) : undefined;
  if (!reset || Number.isNaN(reset.getTime())) return used;
  return `${used}, reset ${reset.toLocaleString('pl-PL', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
}
