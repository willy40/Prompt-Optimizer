import { readdir } from 'node:fs/promises';
import * as path from 'node:path';
import type { PromptPresets } from '../types';

/** Workspace-relative. */
export const PRESETS_DIR = '.vscode/prompts';

/** Keeps the picker usable if the folder is full of unrelated files. */
const MAX_PRESETS = 200;

/** The name comes from the webview and settings storage, so it must not lead out of the folder. */
export function isPresetName(name: string): boolean {
  return name.length <= 255 && !name.startsWith('.') && !/[/\\:\x00-\x1f\x7f-\x9f]/.test(name) && /\.(md|txt)$/i.test(name);
}

export function createPromptPresets(deps: { getWorkspaceRoot(): string | undefined }): PromptPresets {
  return {
    async list() {
      const root = deps.getWorkspaceRoot();
      if (root === undefined) return [];
      try {
        const entries = await readdir(path.join(root, PRESETS_DIR), { withFileTypes: true });
        return entries
          .filter((entry) => entry.isFile() && isPresetName(entry.name))
          .map((entry) => entry.name)
          .sort(byName)
          .slice(0, MAX_PRESETS);
      } catch {
        return [];
      }
    },
  };
}

/** Names that differ only in case still need a fixed order, whatever the file system returns. */
function byName(a: string, b: string): number {
  return a.localeCompare(b, 'pl', { sensitivity: 'accent' }) || (a < b ? -1 : a > b ? 1 : 0);
}
