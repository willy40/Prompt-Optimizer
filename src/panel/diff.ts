// The diff of pending approval cards. Free of `vscode`; src/extension.ts injects the editor side.

import type { HostMessage } from '../types';
import { changedPath, firstChangedLine, proposeChange, type FileState, type Proposal } from './proposal';

export interface DiffContent {
  /** The file on disk. */
  path: string;
  /** Without a BOM, as an editor shows a file. */
  before: string;
  after: string;
  /** First changed line, from 0. */
  line: number;
}

/** The diff of one request. Nothing is shown until `show`. */
export interface DiffView {
  /** Opens the diff, or reveals the one that is open. Without `focus` the keyboard stays where it is. */
  show(focus: boolean): PromiseLike<void>;
  update(content: DiffContent): void;
  /** Closes its tab and drops the content, also while `show` is still running. */
  close(): void;
}

export interface DiffDeps {
  read(fsPath: string): PromiseLike<FileState>;
  /** True when an open editor has unsaved changes of the file. */
  isDirty(fsPath: string): boolean;
  /** Calls `changed` when the file changes on disk or `isDirty` may answer differently. */
  watch(fsPath: string, changed: () => void): () => void;
  autoOpen(): boolean;
  create(content: DiffContent): DiffView;
}

const UNSAVED = 'Plik ma niezapisane zmiany w edytorze. Diff porównuje z wersją na dysku.';
const FAILED = 'Nie udało się otworzyć diffu.';

interface Entry {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  /** Absent until the first read, and when the change cannot be shown. */
  content?: DiffContent;
  note?: string;
  view?: DiffView;
  stop?: () => void;
  reads: number;
  autoOpened?: boolean;
}

const BOM = /^\uFEFF/;

function toContent({ path, before, after }: Proposal): DiffContent {
  const shown = { before: before.replace(BOM, ''), after: after.replace(BOM, '') };
  return { path, ...shown, line: firstChangedLine(shown.before, shown.after) };
}

export class PermissionDiffs {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly deps: DiffDeps | undefined,
    private readonly post: (message: HostMessage) => void,
  ) {}

  /** For a card that has just been shown; the button follows when the file has been read. */
  add(id: string, toolName: string, input: Record<string, unknown>): void {
    const { deps } = this;
    const target = changedPath(toolName, input);
    if (!deps || !target) return;
    const entry: Entry = { id, toolName, input, reads: 0 };
    this.entries.set(id, entry);
    // Watched before the first read, so that no change gets lost in between.
    if ('path' in target) entry.stop = deps.watch(target.path, () => void this.refresh(entry));
    void this.refresh(entry);
  }

  /** The request has ended, in whatever way. */
  remove(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    entry.stop?.();
    entry.view?.close();
  }

  async show(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    // The file may have changed since the last look.
    await this.refresh(entry);
    if (this.entries.get(id) === entry && entry.content) await this.open(entry, true);
  }

  /** For a new view. */
  restore(): void {
    for (const entry of this.entries.values()) this.report(entry);
  }

  private async refresh(entry: Entry): Promise<void> {
    const deps = this.deps!;
    const read = ++entry.reads;
    const result = await proposeChange(entry.toolName, entry.input, (file) => deps.read(file));
    // Decided meanwhile, or a later read is on its way.
    if (!result || this.entries.get(entry.id) !== entry || read !== entry.reads) return;
    const previous = JSON.stringify([entry.content, entry.note]);
    if ('reason' in result) {
      entry.content = undefined;
      entry.note = `Bez diffu: ${result.reason}.`;
      entry.view?.close();
      entry.view = undefined;
    } else {
      entry.content = toContent(result);
      entry.note = deps.isDirty(result.path) ? UNSAVED : undefined;
      entry.view?.update(entry.content);
    }
    if (JSON.stringify([entry.content, entry.note]) !== previous) this.report(entry);
    if (entry.content && !entry.autoOpened) {
      entry.autoOpened = true;
      if (deps.autoOpen()) await this.open(entry, false);
    }
  }

  private async open(entry: Entry, focus: boolean): Promise<void> {
    try {
      entry.view ??= this.deps!.create(entry.content!);
      await entry.view.show(focus);
    } catch {
      if (this.entries.get(entry.id) !== entry) return;
      entry.note = FAILED;
      this.report(entry);
    }
  }

  private report({ id, content, note }: Entry): void {
    if (!content && !note) return;
    this.post({ type: 'permission_diff', id, available: !!content, ...(note ? { note } : {}) });
  }
}
