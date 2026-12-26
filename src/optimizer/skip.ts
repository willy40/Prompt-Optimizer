import { isSlashCommand } from '../shared/slash';
import type { SkipReason } from '../types';

export function skipReason(prompt: string, enabled: boolean, skipMaxLength: number): SkipReason | undefined {
  const text = prompt.trim();
  if (!enabled) return 'disabled';
  if (isSlashCommand(text)) return 'slash';
  // Counted in code points, so an emoji is one character.
  if ([...text].length <= skipMaxLength) return 'short';
  return undefined;
}
