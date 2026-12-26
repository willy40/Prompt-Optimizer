// The `vscode` side of the `@` picker and of file references.

import path from 'node:path';
import * as vscode from 'vscode';
import { WINDOW_VIEW_TYPE } from './chatHost';
import { buildExclude, MAX_FILES, relativeTo, type FileSearchDeps } from './files';
import { lineRange, pickColumn, type OpenFileDeps } from './openFile';

const firstFolder = () => vscode.workspace.workspaceFolders?.[0];

/** Path inside the first workspace folder, with `/`. */
function relative(uri: vscode.Uri): string | undefined {
  const folder = firstFolder();
  return folder && uri.scheme === folder.uri.scheme ? relativeTo(folder.uri.fsPath, uri.fsPath) : undefined;
}

async function list(): Promise<string[]> {
  const folder = firstFolder();
  if (!folder) return [];
  const exclude = buildExclude(
    vscode.workspace.getConfiguration('files', folder.uri).get('exclude'),
    vscode.workspace.getConfiguration('search', folder.uri).get('exclude'),
  );
  const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), exclude, MAX_FILES);
  return uris.flatMap((uri) => relative(uri) ?? []);
}

function openFiles(): string[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .flatMap((tab) => (tab.input instanceof vscode.TabInputText ? (relative(tab.input.uri) ?? []) : []));
}

const toUri = (fsPath: string) => {
  const folder = firstFolder();
  // Keeps the scheme of a remote workspace.
  return folder ? folder.uri.with({ path: vscode.Uri.file(fsPath).path }) : vscode.Uri.file(fsPath);
};

async function show(fsPath: string, line?: number, endLine?: number): Promise<void> {
  const uri = toUri(fsPath);
  const same = (other: vscode.Uri) => other.scheme === uri.scheme && path.relative(other.fsPath, uri.fsPath) === '';
  const groups = vscode.window.tabGroups.all.map((group) => ({
    column: group.viewColumn,
    active: group.isActive,
    chat: group.tabs.some(
      (tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(WINDOW_VIEW_TYPE),
    ),
    hasFile: group.tabs.some((tab) => tab.input instanceof vscode.TabInputText && same(tab.input.uri)),
  }));
  const column = pickColumn(groups);
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document, { viewColumn: column ?? vscode.ViewColumn.Beside });
  // The detached chat may cover the main window, which opening a file does not bring to the front.
  if (groups.some((group) => group.chat)) await vscode.commands.executeCommand('workbench.action.switchToMainWindow');
  if (line === undefined) return;
  const { start, end } = lineRange(line, endLine, document.lineCount);
  // A single line gets the cursor; a range is selected.
  const from = new vscode.Position(start, 0);
  const to = endLine === undefined ? from : document.lineAt(end).range.end;
  editor.selection = new vscode.Selection(from, to);
  editor.revealRange(new vscode.Range(from, to), vscode.TextEditorRevealType.InCenter);
}

export function editorFiles(): FileSearchDeps & OpenFileDeps {
  return {
    root: () => firstFolder()?.uri.fsPath,
    list,
    openFiles,
    async isFile(fsPath) {
      try {
        const { type } = await vscode.workspace.fs.stat(toUri(fsPath));
        return (type & vscode.FileType.File) !== 0;
      } catch {
        return false;
      }
    },
    pick: (files) => vscode.window.showQuickPick(files, { title: 'Który plik otworzyć?' }),
    show,
    notify: (message) => void vscode.window.showWarningMessage(message),
  };
}
