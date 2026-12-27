// Reloads visible editors whose file changed without the editor noticing (SPEC 3.12). Free of `vscode`;
// src/extension.ts injects the editor side. A 9p or drvfs mount reports no file events.

import type { FileState } from './proposal';

export interface ShownFile {
  fsPath: string;
  /** Of the document, as VS Code names it. */
  encoding: string;
  text(): string;
  isDirty(): boolean;
  /** Reads the file again in the tab that shows it, without taking the focus. */
  reload(): PromiseLike<unknown>;
}

export interface RefreshDeps {
  /** One entry per file that is visible in an editor. */
  shown(): readonly ShownFile[];
  read(fsPath: string): PromiseLike<FileState>;
  decode(bytes: Uint8Array, encoding: string): PromiseLike<string>;
}

/** A document has neither the BOM nor mixed line ends of its file. */
const comparable = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

async function refresh(deps: RefreshDeps, file: ShownFile): Promise<void> {
  try {
    if (file.isDirty()) return;
    const state = await deps.read(file.fsPath);
    // Deleted, unreadable or too large.
    if (state.kind !== 'file') return;
    const disk = await deps.decode(state.bytes, file.encoding);
    // Asked again: the user may have typed meanwhile.
    if (file.isDirty() || comparable(disk) === comparable(file.text())) return;
    await file.reload();
  } catch {
    // The editor then stays as it was.
  }
}

/**
 * The returned function checks the visible files once. Calls made during a check share one more check
 * after it, so checks never overlap and no change is missed.
 */
export function refresher(deps: RefreshDeps): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  async function run(): Promise<void> {
    // So that `running` is set before it can be cleared.
    await undefined;
    try {
      while (again) {
        again = false;
        for (const file of deps.shown()) await refresh(deps, file);
      }
    } finally {
      running = undefined;
    }
  }
  return () => {
    again = true;
    return (running ??= run());
  };
}
