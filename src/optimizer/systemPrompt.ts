import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { OptimizerError } from './errors';
import { isPresetName, PRESETS_DIR } from './presets';

export interface SystemPromptSource {
  /** File name in `.vscode/prompts`; replaces both prompts below. */
  preset?: string;
  /** Workspace-relative; empty means the default prompt. */
  systemPromptPath: string;
  workspaceRoot: string | undefined;
  defaultPromptPath: string;
  brevityRule: string;
}

export async function loadSystemPrompt(source: SystemPromptSource): Promise<string> {
  const template =
    source.preset === undefined
      ? ((await readWorkspacePrompt(source)) ?? (await readDefaultPrompt(source.defaultPromptPath)))
      : await readPreset(source.preset, source.workspaceRoot);
  // A replacer function keeps `$&` and similar in the rule literal.
  return template.replaceAll('${brevityRule}', () => source.brevityRule);
}

/** Returns `undefined` when there is no workspace prompt to use. */
async function readWorkspacePrompt(source: SystemPromptSource): Promise<string | undefined> {
  const relative = source.systemPromptPath.trim();
  if (relative === '') return undefined;
  if (escapesWorkspace(relative)) {
    throw new OptimizerError(
      `Ustawienie systemPromptPath musi wskazywać plik wewnątrz workspace (bez ".." i ścieżek bezwzględnych): ${relative}`,
    );
  }
  if (source.workspaceRoot === undefined) return undefined;
  try {
    return await readFile(path.join(source.workspaceRoot, relative), 'utf8');
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw new OptimizerError(`Nie można odczytać promptu systemowego ${relative} (${code ?? 'nieznany błąd'}).`);
  }
}

/** A picked preset never falls back to another prompt: the rewrite would silently follow other rules. */
async function readPreset(preset: string, workspaceRoot: string | undefined): Promise<string> {
  const missing = `Nie znaleziono presetu "${preset}" w ${PRESETS_DIR}. Wybierz inny preset.`;
  if (workspaceRoot === undefined || !isPresetName(preset)) throw new OptimizerError(missing);
  let text: string;
  try {
    text = await readFile(path.join(workspaceRoot, PRESETS_DIR, preset), 'utf8');
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new OptimizerError(missing);
    throw new OptimizerError(`Nie można odczytać presetu "${preset}" (${code ?? 'nieznany błąd'}). Wybierz inny preset.`);
  }
  if (text.trim() === '') throw new OptimizerError(`Preset "${preset}" jest pusty. Uzupełnij plik lub wybierz inny preset.`);
  return text;
}

async function readDefaultPrompt(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    throw new OptimizerError(`Nie można odczytać domyślnego promptu systemowego (${errorCode(error) ?? 'nieznany błąd'}).`);
  }
}

function escapesWorkspace(file: string): boolean {
  return (
    path.posix.isAbsolute(file) ||
    path.win32.isAbsolute(file) ||
    /^[a-z]:/i.test(file) ||
    file.split(/[\\/]/).includes('..')
  );
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}
