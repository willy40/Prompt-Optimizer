// What `Edit` and `Write` will write, for the diff of an approval card. No `vscode`.

import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { isLocalPath } from './validate';

/** Larger files, and larger results, get no diff. */
export const MAX_DIFF_BYTES = 2_000_000;

export type FileState = { kind: 'file'; bytes: Uint8Array } | { kind: 'missing' } | { kind: 'refused'; reason: string };

/** `before` and `after` are the whole texts, `after` exactly as the tool writes it. */
export interface Proposal {
  path: string;
  before: string;
  after: string;
}

export type ProposalResult = Proposal | { reason: string };

const BOM = '\uFEFF';
const TOO_LARGE = 'plik jest zbyt duży';
const UNREADABLE = 'nie udało się odczytać pliku';

/** Regular files only, at most `MAX_DIFF_BYTES`. Never rejects. */
export async function readFileState(fsPath: string): Promise<FileState> {
  try {
    // Before opening, which would hang on a pipe.
    const info = await stat(fsPath);
    if (!info.isFile()) return { kind: 'refused', reason: 'to nie jest zwykły plik' };
    if (info.size > MAX_DIFF_BYTES) return { kind: 'refused', reason: TOO_LARGE };
    const handle = await open(fsPath, 'r');
    try {
      // One byte more shows that the file has grown meanwhile.
      const buffer = Buffer.alloc(MAX_DIFF_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_DIFF_BYTES) return { kind: 'refused', reason: TOO_LARGE };
      return { kind: 'file', bytes: buffer.subarray(0, length) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'refused', reason: UNREADABLE };
  }
}

/** The file that a call of this tool changes; undefined for other tools. */
export function changedPath(toolName: string, input: Record<string, unknown>): { path: string } | { reason: string } | undefined {
  if (toolName !== 'Edit' && toolName !== 'Write') return undefined;
  const { file_path: file } = input;
  if (!isLocalPath(file) || !path.isAbsolute(file)) return { reason: 'niedozwolona ścieżka' };
  return { path: path.resolve(file) };
}

function decode(bytes: Uint8Array): { text: string } | { reason: string } {
  if (bytes.includes(0)) return { reason: 'plik binarny lub w kodowaniu innym niż UTF-8' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return { reason: 'plik nie jest w UTF-8' };
  }
}

const toLf = (text: string) => text.replaceAll('\r\n', '\n');

/**
 * `Edit` as Claude Code does it (compared with the real tool, SPEC 7.4): it matches with CRLF read
 * as LF, keeps a BOM, and writes a CRLF file back with CRLF. Mixed endings are refused.
 */
function edit(raw: string | undefined, input: Record<string, unknown>): { after: string } | { reason: string } {
  const { old_string: from, new_string: to, replace_all: all } = input;
  if (typeof from !== 'string' || typeof to !== 'string' || (all !== undefined && typeof all !== 'boolean')) {
    return { reason: 'nieznane parametry narzędzia' };
  }
  if (from === to) return { reason: 'brak zmian' };
  const bom = raw?.startsWith(BOM) ? BOM : '';
  const body = raw?.slice(bom.length) ?? '';
  const crlf = body.includes('\r\n');
  // The tool then decides line by line, in a way that is not reproduced here.
  if (crlf && /(?<!\r)\n/.test(body)) return { reason: 'mieszane końce linii' };
  const content = toLf(body);
  const write = (text: string) => ({ after: bom + (crlf ? toLf(text).replaceAll('\n', '\r\n') : text) });

  // An empty `old_string` creates a file, or fills an empty one.
  if (!from) return content.trim() ? { reason: 'plik już istnieje' } : write(to);
  if (raw === undefined) return { reason: 'plik nie istnieje' };
  const parts = content.split(from);
  if (parts.length === 1) return { reason: 'nie znaleziono tekstu do zastąpienia' };
  if (parts.length > 2 && !all) return { reason: 'tekst do zastąpienia występuje więcej niż raz' };
  // Deleting a text also takes the line break after it, where there is one.
  const needle = !to && !from.endsWith('\n') && content.includes(`${from}\n`) ? `${from}\n` : from;
  const pieces = content.split(needle);
  if ((pieces.length - 1) * (to.length - needle.length) > MAX_DIFF_BYTES) return { reason: TOO_LARGE };
  // Joined, so that `$&` and the like stay as they are.
  return write(all ? pieces.join(to) : pieces[0] + to + pieces.slice(1).join(needle));
}

export async function proposeChange(
  toolName: string,
  input: Record<string, unknown>,
  read: (fsPath: string) => PromiseLike<FileState>,
): Promise<ProposalResult | undefined> {
  const target = changedPath(toolName, input);
  if (!target || 'reason' in target) return target;
  const file = target.path;
  if (toolName === 'Edit' && file.toLowerCase().endsWith('.ipynb')) return { reason: 'notatnik Jupyter' };

  let state: FileState;
  try {
    state = await read(file);
  } catch {
    return { reason: UNREADABLE };
  }
  if (state.kind === 'refused') return { reason: state.reason };
  let before: string | undefined;
  if (state.kind === 'file') {
    const decoded = decode(state.bytes);
    if ('reason' in decoded) return decoded;
    before = decoded.text;
  }

  let after: string;
  if (toolName === 'Write') {
    const { content } = input;
    if (typeof content !== 'string') return { reason: 'nieznane parametry narzędzia' };
    // Written as given; only the BOM of the old file stays.
    after = before?.startsWith(BOM) && !content.startsWith(BOM) ? BOM + content : content;
  } else {
    const edited = edit(before, input);
    if ('reason' in edited) return edited;
    after = edited.after;
  }
  if (after.length > MAX_DIFF_BYTES) return { reason: TOO_LARGE };
  if (after.includes('\0')) return { reason: 'plik binarny lub w kodowaniu innym niż UTF-8' };
  return { path: file, before: before ?? '', after };
}

/** Zero-based line of the first difference. */
export function firstChangedLine(before: string, after: string): number {
  const a = before.split('\n');
  const b = after.split('\n');
  let line = 0;
  while (line < a.length && line < b.length && a[line] === b[line]) line++;
  return Math.min(line, b.length - 1);
}
