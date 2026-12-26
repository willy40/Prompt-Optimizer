import type { EditorContext } from '../types';

/** Longer selections are passed as a line range, which Claude reads from the file. */
export const MAX_SELECTION_CHARS = 20_000;

interface PositionLike {
  line: number;
  character: number;
}

interface SelectionLike {
  isEmpty: boolean;
  start: PositionLike;
  end: PositionLike;
}

interface UriLike {
  scheme: string;
  fsPath: string;
}

/** The part of `vscode.TextEditor` that is needed here. */
export interface EditorLike {
  document: {
    uri: UriLike;
    getText(range?: SelectionLike): string;
  };
  selection: SelectionLike;
}

export interface EditorSources {
  activeEditor: EditorLike | undefined;
  visibleEditors: readonly EditorLike[];
  /** File of the active tab, only when that tab is a plain text editor. */
  activeTabUri: UriLike | undefined;
  /** Front files of the other editor groups, given only while the active tab is a webview. */
  besideUris: readonly UriLike[];
  /** File of the last focused text editor, to choose among `besideUris`. */
  lastFileUri: UriLike | undefined;
}

/** Output panels, diffs and settings are not files that Claude can open. */
export const isFile = ({ scheme }: UriLike) => scheme === 'file' || scheme === 'untitled';

const sameUri = (a: UriLike, b: UriLike) => a.scheme === b.scheme && a.fsPath === b.fsPath;

/**
 * The focused file editor, otherwise the file of the active tab. `activeTextEditor` is not enough:
 * it can be missing, or be the Output view, while a file is in front of the user. A webview tab, such
 * as another chat panel, may be the active one after a reload; then the file beside it counts.
 */
export function pickEditorContext(sources: EditorSources): EditorContext | undefined {
  const { activeEditor, visibleEditors, activeTabUri, besideUris, lastFileUri } = sources;
  if (activeEditor && isFile(activeEditor.document.uri)) return readEditorContext(activeEditor);
  const beside = besideUris.filter(isFile);
  const tab = activeTabUri ?? beside.find((uri) => lastFileUri && sameUri(uri, lastFileUri)) ?? beside[0];
  if (!tab || !isFile(tab)) return undefined;
  const shown = visibleEditors.find(({ document }) => sameUri(document.uri, tab));
  if (shown) return readEditorContext(shown);
  return tab.scheme === 'file' ? { path: tab.fsPath } : undefined;
}

export function readEditorContext(editor: EditorLike | undefined): EditorContext | undefined {
  if (!editor) return undefined;
  const { document, selection } = editor;
  const { scheme, fsPath: path } = document.uri;
  if (!isFile(document.uri)) return undefined;

  const text = selection.isEmpty ? '' : document.getText(selection);
  if (!text.trim()) return scheme === 'file' ? { path } : undefined;

  const { start, end } = selection;
  // A selection of whole lines ends at column 0 of the line after them.
  const last = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
  const lines = { start: start.line + 1, end: last + 1 };
  return text.length <= MAX_SELECTION_CHARS ? { path, lines, text } : { path, lines };
}

export function contextLabel({ path, lines }: EditorContext): string {
  const name = path.split(/[\\/]/).pop() || path;
  if (!lines) return name;
  return lines.start === lines.end ? `${name}:${lines.start}` : `${name}:${lines.start}-${lines.end}`;
}

const OPENED_FILE =
  /\n\n<ide_opened_file>The user has the file (.+) open in the editor\. It may or may not be related to the request\.<\/ide_opened_file>$/;
const SELECTION =
  /\n\n<ide_selection>The user selected lines (\d+) to (\d+) of (.+?)(?::\n|\. The selection is long, so read it from the file\.\n)[\s\S]*It may or may not be related to the request\.<\/ide_selection>$/;

/** Takes apart what `withContext` put together, for stored conversations. */
export function splitContext(prompt: string): { sent: string; context?: string } {
  const opened = OPENED_FILE.exec(prompt);
  if (opened) return { sent: prompt.slice(0, opened.index), context: contextLabel({ path: opened[1]! }) };
  const selected = SELECTION.exec(prompt);
  if (!selected) return { sent: prompt };
  const [, start, end, path] = selected;
  const lines = { start: Number(start), end: Number(end) };
  return { sent: prompt.slice(0, selected.index), context: contextLabel({ path: path!, lines }) };
}

export function withContext(prompt: string, { path, lines, text }: EditorContext): string {
  if (!lines) {
    return `${prompt}\n\n<ide_opened_file>The user has the file ${path} open in the editor. It may or may not be related to the request.</ide_opened_file>`;
  }
  const intro = `The user selected lines ${lines.start} to ${lines.end} of ${path}`;
  const body = text === undefined ? `${intro}. The selection is long, so read it from the file.` : `${intro}:\n${text}\n`;
  return `${prompt}\n\n<ide_selection>${body}\nIt may or may not be related to the request.</ide_selection>`;
}
