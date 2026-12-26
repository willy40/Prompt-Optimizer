import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { OptimizerError } from './errors';

export interface SystemPromptSource {
  /** Workspace-relative; empty means the default prompt. */
  systemPromptPath: string;
  workspaceRoot: string | undefined;
  defaultPromptPath: string;
  brevityRule: string;
}

export async function loadSystemPrompt(source: SystemPromptSource): Promise<string> {
  const template = (await readWorkspacePrompt(source)) ?? (await readDefaultPrompt(source.defaultPromptPath));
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
