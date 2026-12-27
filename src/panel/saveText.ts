// Saves a selection of an answer in a file the user names.

import path from 'node:path';
import * as vscode from 'vscode';
import { WINDOW_VIEW_TYPE } from './chatHost';
import { pickColumn } from './openFile';

const OPEN = 'Otwórz';

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function open(uri: vscode.Uri): Promise<void> {
  const groups = vscode.window.tabGroups.all.map((group) => ({
    column: group.viewColumn,
    active: group.isActive,
    chat: group.tabs.some(
      (tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(WINDOW_VIEW_TYPE),
    ),
    hasFile: group.tabs.some(
      (tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString(),
    ),
  }));
  try {
    await vscode.window.showTextDocument(uri, { viewColumn: pickColumn(groups) ?? vscode.ViewColumn.Beside });
    // The detached chat may cover the main window, which opening a file does not bring to the front.
    if (groups.some((group) => group.chat)) await vscode.commands.executeCommand('workbench.action.switchToMainWindow');
  } catch (error) {
    void vscode.window.showErrorMessage(`Nie udało się otworzyć pliku: ${reason(error)}`);
  }
}

export async function saveTextAs(text: string): Promise<void> {
  try {
    // The folder itself: the dialog starts there and the name is left to the user.
    const folder = vscode.workspace.workspaceFolders?.[0];
    const uri = await vscode.window.showSaveDialog({
      title: 'Zapisz zaznaczony tekst',
      filters: { Tekst: ['txt'], Markdown: ['md'], 'Wszystkie pliki': ['*'] },
      ...(folder ? { defaultUri: folder.uri } : {}),
    });
    if (!uri) return;
    await vscode.workspace.fs.writeFile(uri, Buffer.from(text.endsWith('\n') ? text : `${text}\n`, 'utf8'));
    // Not awaited: the message may stay on screen for long.
    void vscode.window.showInformationMessage(`Zapisano plik ${path.posix.basename(uri.path)}.`, OPEN).then((choice) => {
      if (choice === OPEN) return open(uri);
    });
  } catch (error) {
    void vscode.window.showErrorMessage(`Nie udało się zapisać pliku: ${reason(error)}`);
  }
}
