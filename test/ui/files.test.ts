import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import { buildExclude, FileSearch, MAX_RESULTS, rankFiles, relativeTo } from '../../src/panel/files';
import { lineRange, openFileRef, pickColumn, suffixMatches, type OpenFileDeps } from '../../src/panel/openFile';
import type { HostMessage } from '../../src/types';
import { noFiles } from './noFiles';

describe('file ranking', () => {
  const files = ['src/uart/main.c', 'main.c', 'src/domain.c', 'mainly/x.c', 'm/a_i_n.c', 'readme.md'];

  it('puts name prefix, name substring, path substring and in-order characters in this order', () => {
    assert.deepEqual(rankFiles(files, 'MAIN'), [
      'main.c',
      'src/uart/main.c',
      'src/domain.c',
      'mainly/x.c',
      'm/a_i_n.c',
    ]);
    assert.deepEqual(rankFiles(files, 'uart\\ma'), ['src/uart/main.c']);
    assert.deepEqual(rankFiles(files, 'zzz'), []);
  });

  it('prefers open files for an empty query and limits the result', () => {
    assert.deepEqual(rankFiles(files, '', ['src/uart/main.c']).slice(0, 2), ['src/uart/main.c', 'main.c']);
    const many = Array.from({ length: 50 }, (_, i) => `f${i}.c`);
    assert.equal(rankFiles(many, '').length, MAX_RESULTS);
    assert.equal(rankFiles(many, 'f').length, MAX_RESULTS);
  });
});

describe('file exclusions', () => {
  it('makes paths relative whatever the case of the Windows drive letter', () => {
    assert.equal(relativeTo('C:\\w\\ws', 'c:\\w\\ws\\src\\a.c', path.win32), 'src/a.c');
    assert.equal(relativeTo('/w/ws', '/w/ws/..a/b.c', path.posix), '..a/b.c');
    for (const outside of ['/w/ws', '/w/other/a.c', '/w']) assert.equal(relativeTo('/w/ws', outside, path.posix), undefined);
  });

  const patterns = (exclude: string) => {
    assert.match(exclude, /^\{[^{}]+\}$/);
    return exclude.slice(1, -1).split(',');
  };

  it('always excludes repositories, dependencies and build output', () => {
    const always = patterns(buildExclude());
    for (const entry of ['**/.git', '**/node_modules', '**/Debug', '**/Release', '**/build', '**/dist', '**/out', '**/*.elf', '**/*.o']) {
      assert.ok(always.includes(entry) && always.includes(`${entry}/**`), entry);
    }
    assert.equal(new Set(always).size, always.length);
  });

  it('adds the enabled entries of both settings', () => {
    const always = patterns(buildExclude());
    const all = patterns(
      buildExclude({ '**/*.tmp': true, '**/off': false, '**/x': { when: '$(basename).ts' } }, { 'logs/**': true }),
    );
    assert.deepEqual(all, [...always, '**/*.tmp', '**/*.tmp/**', 'logs', 'logs/**']);
  });

  it('expands inner braces and lets a later setting switch an entry off', () => {
    const always = patterns(buildExclude());
    const all = patterns(buildExclude({ '**/*.{tmp,bak}': true, logs: true }, { logs: false }));
    assert.deepEqual(all, [...always, '**/*.tmp', '**/*.tmp/**', '**/*.bak', '**/*.bak/**']);
  });
});

describe('file search', () => {
  function setup() {
    let lists = 0;
    const gates: ((files: string[]) => void)[] = [];
    const search = new FileSearch({
      list: () => {
        lists++;
        return new Promise<string[]>((resolve) => gates.push(resolve));
      },
      openFiles: () => ['gone.c', 'b.c'],
    });
    return { search, gates, lists: () => lists };
  }

  it('lists once per opening and drops the answer to an older query', async () => {
    const { search, gates, lists } = setup();
    const first = search.search(1, '', true);
    const second = search.search(2, 'a', false);
    gates[0]!(['a.c', 'b.c']);
    assert.equal(await first, undefined);
    assert.deepEqual(await second, ['a.c']);
    // Only files of the listing count as open.
    assert.deepEqual(await search.search(3, '', false), ['b.c', 'a.c']);
    assert.equal(lists(), 1);
    void search.search(4, '', true);
    assert.equal(lists(), 2);
  });

  it('answers with nothing when listing fails', async () => {
    const search = new FileSearch({ list: () => Promise.reject(new Error('x')), openFiles: () => [] });
    assert.deepEqual(await search.search(1, '', true), []);
  });
});

const ROOT = path.resolve('/work');
const at = (file: string) => path.resolve(ROOT, file);

function host(files: string[], extra: string[] = []) {
  const shown: unknown[][] = [];
  const notes: string[] = [];
  const picks: string[][] = [];
  const existing = new Set([...files.map(at), ...extra.map((file) => path.resolve(file))]);
  const state: { choose: (list: string[]) => string | undefined } = { choose: (list) => list[1] };
  const deps: OpenFileDeps = {
    root: () => ROOT,
    isFile: async (fsPath) => existing.has(fsPath),
    list: async () => files,
    pick: async (list) => {
      picks.push(list);
      return state.choose(list);
    },
    show: async (...args) => void shown.push(args),
    notify: (message) => void notes.push(message),
  };
  return { deps, shown, notes, picks, state };
}

describe('opening a reference', () => {
  const files = ['main.c', 'src/a/util.c', 'src/b/util.c', 'src/only.h'];

  it('opens an existing relative path with its lines', async () => {
    const h = host(files);
    await openFileRef(h.deps, { path: 'src/a/util.c', line: 4, endLine: 6 });
    await openFileRef(h.deps, { path: 'src\\only.h' });
    assert.deepEqual(h.shown, [
      [at('src/a/util.c'), 4, 6],
      [at('src/only.h'), undefined, undefined],
    ]);
  });

  it('finds a unique suffix, asks when several match and says when none does', async () => {
    const h = host(files);
    await openFileRef(h.deps, { path: 'only.h', line: 2 });
    await openFileRef(h.deps, { path: 'util.c' });
    assert.deepEqual(h.picks, [['src/a/util.c', 'src/b/util.c']]);
    assert.deepEqual(h.shown.map((args) => args[0]), [at('src/only.h'), at('src/b/util.c')]);
    h.state.choose = () => undefined;
    await openFileRef(h.deps, { path: 'util.c' });
    await openFileRef(h.deps, { path: 'nope.c' });
    assert.equal(h.shown.length, 2);
    assert.deepEqual(h.notes, ['Nie znaleziono pliku: nope.c']);
  });

  it('opens an absolute path outside the workspace only when it exists', async () => {
    const h = host(files, ['/opt/gcc/include/stdint.h']);
    await openFileRef(h.deps, { path: '/opt/gcc/include/stdint.h', line: 1 });
    await openFileRef(h.deps, { path: '/opt/gcc/include/missing.h' });
    assert.equal(h.shown.length, 1);
    assert.equal(h.notes.length, 1);
  });

  it('never touches the file system for a remote or URI path', async () => {
    const h = host(files);
    let touched = 0;
    h.deps.isFile = async () => !!++touched;
    for (const wanted of ['\\\\host\\s\\a.c', '//host/s/a.c', 'file:///a.c', 'a\0b']) {
      await openFileRef(h.deps, { path: wanted });
    }
    assert.deepEqual([touched, h.shown.length, h.notes.length], [0, 0, 0]);
  });

  it('reports a file that cannot be opened', async () => {
    const h = host(files);
    h.deps.show = async () => {
      throw new Error('binarny');
    };
    await openFileRef(h.deps, { path: 'main.c' });
    assert.deepEqual(h.notes, ['Nie udało się otworzyć pliku: binarny']);
  });

  it('matches suffixes at folder boundaries, ignoring case only as a fallback', () => {
    assert.deepEqual(suffixMatches(files, './b/util.c'), ['src/b/util.c']);
    assert.deepEqual(suffixMatches(files, 'til.c'), []);
    assert.deepEqual(suffixMatches(files, 'ONLY.h'), ['src/only.h']);
    assert.deepEqual(suffixMatches(['A.c', 'a.c'], 'a.c'), ['a.c']);
    assert.deepEqual(suffixMatches(files, '../main.c'), []);
  });

  it('clamps the lines to the document', () => {
    assert.deepEqual(lineRange(3, undefined, 10), { start: 2, end: 2 });
    assert.deepEqual(lineRange(99, 120, 10), { start: 9, end: 9 });
    assert.deepEqual(lineRange(4, 99, 10), { start: 3, end: 9 });
    assert.deepEqual(lineRange(5, undefined, 0), { start: 0, end: 0 });
  });

  it('never picks the group of the chat', () => {
    const group = (column: number, patch = {}) => ({ column, active: false, chat: false, hasFile: false, ...patch });
    // Chat in its own window, focused.
    assert.equal(pickColumn([group(1), group(2, { active: true, chat: true })]), 1);
    assert.equal(pickColumn([group(1), group(2, { hasFile: true }), group(3, { chat: true, active: true })]), 2);
    assert.equal(pickColumn([group(1), group(2, { active: true })]), 2);
    // The move failed, so the chat is a tab of the main window.
    assert.equal(pickColumn([group(1, { active: true, chat: true })]), undefined);
    assert.equal(pickColumn([]), 1);
  });
});

describe('controller file messages', () => {
  it('answers a search and opens a reference', async () => {
    const shown: string[] = [];
    const messages: HostMessage[] = [];
    const controller = new ChatController({
      files: {
        ...noFiles,
        root: () => ROOT,
        list: async () => ['a.c'],
        isFile: async () => true,
        show: async (fsPath: string) => void shown.push(fsPath),
      },
    } as unknown as ConstructorParameters<typeof ChatController>[0]);
    controller.attach((message) => messages.push(message));
    await controller.handle({ type: 'file_search', id: 7, query: 'a', fresh: true });
    await controller.handle({ type: 'open_file', path: 'a.c' });
    assert.deepEqual(messages, [{ type: 'file_results', id: 7, files: ['a.c'] }]);
    assert.deepEqual(shown, [at('a.c')]);
  });
});
