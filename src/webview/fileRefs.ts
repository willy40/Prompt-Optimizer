// Recognises file references in Claude's answers. Pure: no DOM, and nothing here opens anything.

export interface FileRef {
  path: string;
  /** Counted from 1. */
  line?: number;
  endLine?: number;
}

export interface FoundRef extends FileRef {
  /** The part of the text that becomes the link. */
  start: number;
  end: number;
}

/** `text` is prose, `code` is inline code, `pre` is a fenced block. */
export type RefContext = 'text' | 'code' | 'pre';

/** Extensions that make a bare name in inline code a file, not `obj.method`. */
const KNOWN_EXTENSIONS = new Set(
  (
    'asm bat bin c cc cfg cjs cmake conf cpp cs css csv cxx dts dtsi elf go h hex hh hpp html hxx inc ini ino ipp ' +
    'java js json jsx kt ld lds lua md mjs mk php pl proto ps1 py rb rs s sh sql svd svg swift toml ts tsx txt vue xml yaml yml'
  ).split(' '),
);
const KNOWN_NAMES = new Set(['Makefile', 'makefile', 'GNUmakefile', 'Dockerfile', 'Kconfig', 'Kbuild', 'LICENSE', 'README']);
/** `example.com:80` is a host, not a file. */
const DOMAINS = new Set(['com', 'org', 'net', 'edu', 'gov', 'eu', 'info']);

const SEGMENT = String.raw`[\p{L}\p{N}_.+\-@~$]+`;
const PATH = String.raw`(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\\/])?(?:${SEGMENT}[\\/])*${SEGMENT}`;
// Not inside a longer word, path or address.
const CANDIDATE = new RegExp(String.raw`(?<![\p{L}\p{N}_.+\-@~$\\/:])${PATH}`, 'gu');
const URL = /(?:[A-Za-z][\w+.-]*:\/\/|\bwww\.|\bmailto:)[^\s<>"'`|]*/g;

const COLON = /^:(\d+)(?:-(\d+)|:\d+)?(?![\p{L}\p{N}_])/u;
const HASH = /^#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?(?![\p{L}\p{N}_])/u;
const PAREN = /^ ?\((?:linia|linie|wiersz|wiersze|line|lines) (\d+)(?:\s?[-–]\s?(\d+))?(?=[),])/u;
/** A further line of the same file, as in `a.c:12, 34`; a number that starts a phrase is not one. */
const MORE = /^(?:, ?| i | and | oraz )(\d+)(?:-(\d+))?(?![\p{L}\p{N}_]|[.:,]\d|\s+(?!(?:i|and|oraz|lub|or)(?![\p{L}\p{N}]))\p{L})/u;

function toRef(path: string, line?: string, endLine?: string): FileRef | undefined {
  if (line === undefined) return { path };
  const first = Number(line);
  if (!first || !Number.isSafeInteger(first)) return undefined;
  const last = Number(endLine);
  return { path, line: first, ...(Number.isSafeInteger(last) && last > first ? { endLine: last } : {}) };
}

interface Name {
  folder: boolean;
  extension?: string;
  known: boolean;
}

/** Undefined when the path cannot be a file. */
function inspect(path: string): Name | undefined {
  if (/^[\\/]{2}/.test(path)) return undefined;
  const parts = path.split(/[\\/]/);
  const name = parts.at(-1) ?? '';
  const folder = parts.length > 1;
  // At least one letter, so versions such as 1.2.3 are not files.
  const extension = /[^.]\.((?=[A-Za-z0-9_+]*[A-Za-z])[A-Za-z0-9_+]{1,12})$/.exec(name)?.[1];
  if (extension === undefined) {
    if (KNOWN_NAMES.has(name)) return { folder, known: true };
    // A dot file, e.g. `.gitignore`.
    return /^\.[A-Za-z][\w.-]+$/.test(name) ? { folder, known: false } : undefined;
  }
  // `github.com/x/y.c` without a scheme.
  const host = folder && /\.(?:com|org|net|io)$/i.test(parts[0] ?? '');
  if (host || (!folder && DOMAINS.has(extension.toLowerCase()))) return undefined;
  return { folder, extension, known: KNOWN_EXTENSIONS.has(extension.toLowerCase()) };
}

export function findFileRefs(text: string, context: RefContext = 'text'): FoundRef[] {
  if (context === 'code') {
    const whole = wholeRef(text);
    if (whole) return [{ start: 0, end: text.length, ...whole }];
  }
  const urls = [...text.matchAll(URL)].map((match) => [match.index, match.index + match[0].length] as const);
  const found: FoundRef[] = [];
  let done = 0;
  for (const match of text.matchAll(CANDIDATE)) {
    const start = match.index;
    if (start < done || urls.some(([from, to]) => start >= from && start < to)) continue;
    // The dot that ends a sentence is not part of the name.
    const path = match[0].replace(/\.+$/, '');
    const name = inspect(path);
    if (!name) continue;
    let end = start + path.length;
    const rest = text.slice(end);
    const suffix = COLON.exec(rest) ?? HASH.exec(rest) ?? (context === 'pre' ? null : PAREN.exec(rest));
    if (!suffix) {
      // Without a line: a path with a folder and an extension, not followed by a call or a host.
      if (context === 'pre' || !name.folder || name.extension === undefined || /^[(:]\S/.test(rest)) continue;
      found.push({ start, end, path });
      done = end;
      continue;
    }
    const ref = toRef(path, suffix[1], suffix[2]);
    if (!ref) continue;
    end += suffix[0].length;
    // `(linia 12)` is linked with its bracket.
    if (suffix[0].includes('(') && text[end] === ')') end++;
    found.push({ start, end, ...ref });
    if (context !== 'pre') {
      for (let more = MORE.exec(text.slice(end)); more; more = MORE.exec(text.slice(end))) {
        const next = toRef(path, more[1], more[2]);
        if (!next) break;
        const from = end + more[0].indexOf(more[1]!);
        end += more[0].length;
        found.push({ start: from, end, ...next });
      }
    }
    done = end;
  }
  return found;
}

/** Inline code that is one reference as a whole; only here may a path hold spaces. */
function wholeRef(text: string): FileRef | undefined {
  const spaced = /^((?:[A-Za-z]:)?[^:*?"<>|()#\n]+?)(?::(\d+)(?:-(\d+)|:\d+)?|#L(\d+)(?:-L?(\d+))?)?$/u.exec(text);
  if (!spaced) return undefined;
  const [, path = '', line, endLine, hashLine, hashEnd] = spaced;
  if (path !== path.trim()) return undefined;
  const name = inspect(path);
  if (!name) return undefined;
  const number = line ?? hashLine;
  // With spaces it could be a command (`gcc -c a.c`, `make src/a.o`): a folder is needed, no option, and
  // without a line number the first word must already be part of the path.
  if (/\s/.test(path) && (!name.folder || /\s-/.test(path) || (number === undefined && !/^\S*[\\/]/.test(path)))) {
    return undefined;
  }
  if (number === undefined && !(name.known || (name.folder && name.extension !== undefined))) return undefined;
  return toRef(path, number, endLine ?? hashEnd);
}

/** The target of a Markdown link, when it is a file. */
export function linkTarget(target: string): FileRef | undefined {
  let path = target.startsWith('<') && target.endsWith('>') ? target.slice(1, -1) : target;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A literal `%`.
  }
  const match = /^(.*?)(?::(\d+)(?:-(\d+)|:\d+)?|#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?)?$/.exec(path);
  const [, file = '', line, endLine, hashLine, hashEnd] = match ?? [];
  // Only a drive letter may be followed by a colon, so no URL scheme gets through.
  if (!file || /[:?#*"<>|\n]/.test(file.replace(/^[A-Za-z]:(?=[\\/])/, ''))) return undefined;
  const name = inspect(file);
  const number = line ?? hashLine;
  if (!name || (number === undefined && !(name.folder || name.known))) return undefined;
  return toRef(file, number, endLine ?? hashEnd);
}
