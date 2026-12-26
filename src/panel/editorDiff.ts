// The `vscode` side of the diff of approval cards.

import { unwatchFile, watchFile, type Stats } from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { WINDOW_VIEW_TYPE } from './chatHost';
import type { DiffContent, DiffDeps, DiffView } from './diff';
import { pickColumn } from './openFile';
import { readFileState } from './proposal';

export const DIFF_SCHEME = 'promptoptimizer-diff';
const POLL_MS = 500;

export const isProposalTab = (tab: vscode.Tab | undefined) =>
  tab?.input instanceof vscode.TabInputTextDiff && tab.input.modified.scheme === DIFF_SCHEME;

const samePath = (a: string, b: string) => path.relative(a, b) === '';

const documentsOf = (fsPath: string) =>
  vscode.workspace.textDocuments.filter((doc) => doc.uri.scheme !== DIFF_SCHEME && samePath(doc.uri.fsPath, fsPath));

const isDirty = (fsPath: string) => documentsOf(fsPath).some((doc) => doc.isDirty);

function watch(fsPath: string, changed: () => void): () => void {
  // Polling also sees a file that does not exist yet, in a folder that does not exist yet.
  const onStat = (now: Stats, before: Stats) => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size || now.ino !== before.ino) changed();
  };
  watchFile(fsPath, { interval: POLL_MS }, onStat);
  let dirty = isDirty(fsPath);
  const check = () => {
    if (isDirty(fsPath) === dirty) return;
    dirty = !dirty;
    changed();
  };
  const listeners = [
    vscode.workspace.onDidChangeTextDocument(check),
    vscode.workspace.onDidSaveTextDocument(check),
    vscode.workspace.onDidCloseTextDocument(check),
  ];
  return () => {
    unwatchFile(fsPath, onStat);
    for (const listener of listeners) listener.dispose();
  };
}

/** Never a group that holds the chat; the group of the diff when it is already open. */
function placeFor(fsPath: string, right: vscode.Uri) {
  const groups = vscode.window.tabGroups.all.map((group) => ({
    column: group.viewColumn,
    active: group.isActive,
    chat: group.tabs.some(
      (tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(WINDOW_VIEW_TYPE),
    ),
    hasFile: group.tabs.some((tab) => tab.input instanceof vscode.TabInputText && samePath(tab.input.uri.fsPath, fsPath)),
  }));
  const open = tabsOf(right)[0]?.group.viewColumn;
  return { column: open ?? pickColumn(groups) ?? vscode.ViewColumn.Beside, detached: groups.some((group) => group.chat) };
}

const tabsOf = (right: vscode.Uri) =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === right.toString());

/** Both sides are documents of an own scheme: read-only, in memory, never saved. */
export function editorDiffs(autoOpen: () => boolean): { deps: DiffDeps; disposable: vscode.Disposable } {
  const texts = new Map<string, string>();
  const changed = new vscode.EventEmitter<vscode.Uri>();
  const provider = vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
    onDidChange: changed.event,
    provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? '',
  });
  // A reload restores diff tabs, whose content is gone.
  void vscode.window.tabGroups.close(
    vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter(isProposalTab),
    true,
  );
  let counter = 0;

  function create(initial: DiffContent): DiffView {
    let content = initial;
    let closed = false;
    let showing: Promise<void> = Promise.resolve();
    const name = path.basename(initial.path);
    const id = `${Date.now().toString(36)}-${++counter}`;
    // The path ends with the file name, which decides the language mode.
    const uri = (side: string) => vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${id}/${side}/${name}` });
    const left = uri('before');
    const right = uri('after');
    const set = (side: vscode.Uri, text: string) => {
      if (texts.get(side.toString()) === text) return;
      texts.set(side.toString(), text);
      changed.fire(side);
    };
    const fill = () => {
      set(left, content.before);
      set(right, content.after);
    };
    const drop = () => {
      void vscode.window.tabGroups.close(tabsOf(right), true);
      texts.delete(left.toString());
      texts.delete(right.toString());
    };

    async function open(focus: boolean): Promise<void> {
      if (closed) return;
      fill();
      const { column, detached } = placeFor(content.path, right);
      const at = new vscode.Position(content.line, 0);
      await vscode.commands.executeCommand('vscode.diff', left, right, `${name} (propozycja Claude)`, {
        viewColumn: column,
        preview: false,
        preserveFocus: !focus,
        selection: new vscode.Range(at, at),
      });
      if (closed) return drop();
      // The detached chat may cover the main window.
      if (focus && detached) await vscode.commands.executeCommand('workbench.action.switchToMainWindow');
    }

    return {
      // One after the other, so that two quick clicks do not open two tabs.
      show(focus) {
        const next = showing.then(() => open(focus));
        showing = next.catch(() => {});
        return next;
      },
      update(next) {
        content = next;
        if (!closed && texts.has(right.toString())) fill();
      },
      close() {
        closed = true;
        drop();
      },
    };
  }

  return {
    deps: { read: readFileState, isDirty, watch, autoOpen, create },
    disposable: vscode.Disposable.from(provider, changed),
  };
}
