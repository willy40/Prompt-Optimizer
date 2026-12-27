// The `vscode` side of reloading stale editors.

import * as vscode from 'vscode';
import { readFileState } from './proposal';
import { refresher, type ShownFile } from './refresh';

/** `EditorActivation.PRESERVE`, which the API does not export: the active group stays active. */
const PRESERVE_ACTIVE_GROUP = 3;

const fileOf = ({ input }: vscode.Tab) =>
  input instanceof vscode.TabInputText ? input.uri : input instanceof vscode.TabInputTextDiff ? input.modified : undefined;

/** The tabs in front of their groups that show a file, text editors before diffs. */
const frontTabs = () =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.activeTab ?? [])
    .filter((tab) => fileOf(tab)?.scheme === 'file')
    .sort((a, b) => Number(a.input instanceof vscode.TabInputTextDiff) - Number(b.input instanceof vscode.TabInputTextDiff));

/**
 * Revert File reads the file again and leaves the editor alone, with its focus, but takes no target:
 * it acts on the active editor, or on the entry of a focused Open Editors list. So it is only used
 * while nothing is unsaved. It also pins a preview tab, which is therefore left out.
 */
const canRevert = (tab: vscode.Tab) =>
  tab.isActive &&
  tab.group.isActive &&
  !tab.isPreview &&
  !vscode.window.tabGroups.all.some((group) => group.tabs.some((other) => other.isDirty));

/**
 * The tab is looked up again: a moved or closed one would be opened anew. Opening the editor that is
 * already in front does nothing, except with `forceReload`, which only the internal commands pass on.
 * That sets the editor up again, which takes the keyboard away from a focused one, hence Revert File
 * for the active editor, the only one that can have it.
 */
async function reload(document: vscode.TextDocument): Promise<void> {
  const key = document.uri.toString();
  const tab = frontTabs().find((other) => fileOf(other)!.toString() === key);
  if (!tab || document.isDirty) return;
  if (canRevert(tab)) {
    await vscode.commands.executeCommand('workbench.action.files.revert');
    return;
  }
  const columnAndOptions = [
    tab.group.viewColumn - 1,
    {
      forceReload: true,
      preserveFocus: true,
      activation: PRESERVE_ACTIVE_GROUP,
      pinned: !tab.isPreview,
      override: 'default',
    },
  ];
  if (tab.input instanceof vscode.TabInputTextDiff) {
    const { original, modified } = tab.input;
    await vscode.commands.executeCommand('_workbench.diff', original, modified, tab.label, columnAndOptions);
  } else {
    await vscode.commands.executeCommand('_workbench.open', document.uri, columnAndOptions);
  }
}

function shown(): ShownFile[] {
  const keys = new Set(frontTabs().map((tab) => fileOf(tab)!.toString()));
  return vscode.workspace.textDocuments
    .filter((document) => keys.has(document.uri.toString()))
    .map((document) => ({
      fsPath: document.uri.fsPath,
      encoding: document.encoding,
      text: () => document.getText(),
      isDirty: () => document.isDirty,
      reload: () => reload(document),
    }));
}

export const editorRefresh = () =>
  refresher({ shown, read: readFileState, decode: (bytes, encoding) => vscode.workspace.decode(bytes, { encoding }) });
