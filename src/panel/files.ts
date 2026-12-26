// The `@` picker on the host side: which files to offer. Free of `vscode`.

import path from 'node:path';

export const MAX_RESULTS = 20;
/** Upper bound of one listing. */
export const MAX_FILES = 20_000;

const ALWAYS_EXCLUDED = [
	'**/node_modules/**', 
	'**/.git/**', 
	'**/Debug/**', 
	'**/Release/**', 
	'**/build/**', 
	'**/*.elf', 
	'**/*.map', 
	'**/*.o', 
	'**/*.bin', 
	'**/*.hex',
	'**/dist/**',
	'**/out/**'
];

/**
 * Path inside the folder, with `/`; undefined outside it. On Windows the case is ignored: `findFiles`
 * can report the drive letter in another case than the workspace folder has.
 */
export function relativeTo(folder: string, fsPath: string, paths: path.PlatformPath = path): string | undefined {
  const relative = paths.relative(folder, fsPath);
  const outside = !relative || relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative);
  return outside ? undefined : relative.split(paths.sep).join('/');
}

/** `a/{b,c}` -> `a/b`, `a/c`, because the whole list goes into one pair of braces. */
function expand(pattern: string): string[] {
  const group = /\{([^{}]*)\}/.exec(pattern);
  if (!group) return [pattern];
  const [whole, body = ''] = group;
  const head = pattern.slice(0, group.index);
  const tail = pattern.slice(group.index + whole.length);
  return body.split(',').flatMap((option) => expand(head + option + tail));
}

/**
 * One exclude glob for `findFiles` from `files.exclude` and `search.exclude`.
 * Entries with a `when` clause are not applied.
 */
export function buildExclude(...settings: (Record<string, unknown> | undefined)[]): string {
  const merged: Record<string, unknown> = Object.assign({}, ...settings);
  const patterns = new Set<string>();
  const on = Object.keys(merged).filter((key) => merged[key] === true);
  for (const pattern of [...ALWAYS_EXCLUDED, ...on].flatMap(expand)) {
    const clean = pattern.replace(/(?:\/\*\*)?\/*$/, '');
    // A top-level comma would split the pattern inside the braces.
    if (!clean || clean.includes(',')) continue;
    // The entry itself, and everything inside it when it is a folder.
    patterns.add(clean).add(`${clean}/**`);
  }
  return `{${[...patterns].join(',')}}`;
}

function inOrder(text: string, chars: string): boolean {
  let at = -1;
  for (const char of chars) {
    at = text.indexOf(char, at + 1);
    if (at < 0) return false;
  }
  return true;
}

/** Lower is better; undefined does not match. */
function tier(path: string, query: string): number | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name.startsWith(query)) return 0;
  if (name.includes(query)) return 1;
  if (path.includes(query)) return 2;
  return inOrder(path, query) ? 3 : undefined;
}

const shorterFirst = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** Paths are relative and use `/`. With an empty query the open files come first. */
export function rankFiles(files: readonly string[], query: string, open: readonly string[] = []): string[] {
  const wanted = query.replaceAll('\\', '/').toLowerCase();
  if (!wanted) {
    const first = [...new Set(open)];
    const rest = files.filter((path) => !first.includes(path)).sort(shorterFirst);
    return [...first, ...rest].slice(0, MAX_RESULTS);
  }
  const matches: { path: string; tier: number }[] = [];
  for (const path of files) {
    const found = tier(path.toLowerCase(), wanted);
    if (found !== undefined) matches.push({ path, tier: found });
  }
  matches.sort((a, b) => a.tier - b.tier || shorterFirst(a.path, b.path));
  return matches.slice(0, MAX_RESULTS).map((match) => match.path);
}

export interface FileSearchDeps {
  /** Files of the first workspace folder, relative, with `/`. */
  list(): PromiseLike<string[]>;
  /** The ones open in tabs. */
  openFiles(): string[];
}

/** Lists once when the picker opens and filters that list for further keystrokes. */
export class FileSearch {
  private files: Promise<string[]> | undefined;
  private latest = 0;

  constructor(private readonly deps: FileSearchDeps) {}

  /** Undefined when a newer query has arrived in the meantime. */
  async search(id: number, query: string, fresh: boolean): Promise<string[] | undefined> {
    this.latest = id;
    if (fresh || !this.files) this.files = this.read();
    const files = await this.files;
    if (id !== this.latest) return undefined;
    return rankFiles(files, query, this.deps.openFiles().filter((path) => files.includes(path)));
  }

  private async read(): Promise<string[]> {
    try {
      return await this.deps.list();
    } catch {
      return [];
    }
  }
}
