// Opens a file reference of an answer. Free of `vscode`; src/extension.ts injects the editor side.

import path from 'node:path';
import { isLocalPath } from './validate';

export interface FileRefTarget {
  path: string;
  line?: number;
  endLine?: number;
}

export interface OpenFileDeps {
  /** First workspace folder. */
  root(): string | undefined;
  /** True for a regular file only. */
  isFile(fsPath: string): PromiseLike<boolean>;
  /** Files of the first workspace folder, relative, with `/`. */
  list(): PromiseLike<string[]>;
  /** Resolves to the chosen one, undefined when dismissed. */
  pick(files: string[]): PromiseLike<string | undefined>;
  /** Opens the file in the main window. */
  show(fsPath: string, line?: number, endLine?: number): PromiseLike<void>;
  notify(message: string): void;
}

/** Zero-based lines to select, clamped to the document. */
export function lineRange(line: number, endLine: number | undefined, lineCount: number): { start: number; end: number } {
  const last = Math.max(lineCount - 1, 0);
  const start = Math.min(Math.max(line - 1, 0), last);
  const end = Math.min(Math.max((endLine ?? line) - 1, start), last);
  return { start, end };
}

/** Files whose path ends with the reference, at a folder boundary. */
export function suffixMatches(files: readonly string[], wanted: string): string[] {
  const suffix = wanted.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
  if (!suffix || suffix.startsWith('../')) return [];
  const match = (name: string, end: string) => name === end || name.endsWith(`/${end}`);
  const exact = files.filter((file) => match(file, suffix));
  if (exact.length) return exact;
  const lower = suffix.toLowerCase();
  return files.filter((file) => match(file.toLowerCase(), lower));
}

export async function openFileRef(deps: OpenFileDeps, { path: wanted, line, endLine }: FileRefTarget): Promise<void> {
  // Checked again here: nothing may reach the file system that could leave this machine.
  if (!isLocalPath(wanted)) return;
  const missing = () => deps.notify(`Nie znaleziono pliku: ${wanted}`);
  const show = (fsPath: string) => deps.show(fsPath, line, endLine);
  try {
    if (path.isAbsolute(wanted)) {
      const fsPath = path.resolve(wanted);
      return (await deps.isFile(fsPath)) ? await show(fsPath) : missing();
    }
    const root = deps.root();
    if (!root) return missing();
    const direct = path.resolve(root, wanted.replaceAll('\\', '/'));
    if (await deps.isFile(direct)) return await show(direct);
    const matches = suffixMatches(await deps.list(), wanted);
    const chosen = matches.length > 1 ? await deps.pick(matches) : matches[0];
    if (chosen !== undefined) await show(path.resolve(root, chosen));
    else if (!matches.length) missing();
  } catch (error) {
    deps.notify(`Nie udało się otworzyć pliku: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export interface GroupInfo {
  column: number;
  active: boolean;
  /** Holds a chat panel, so it may be the detached window. */
  chat: boolean;
  /** Has the wanted file in a tab. */
  hasFile: boolean;
}

/**
 * The column to open a file in: never a group that holds the chat. Column 1 is in the main window.
 * Undefined means beside the active group.
 */
export function pickColumn(groups: readonly GroupInfo[]): number | undefined {
  const free = groups.filter((group) => !group.chat);
  const found = free.find((group) => group.hasFile) ?? free.find((group) => group.active) ?? free.find((group) => group.column === 1);
  if (found) return found.column;
  return groups.some((group) => group.column === 1 && group.chat) ? undefined : 1;
}
