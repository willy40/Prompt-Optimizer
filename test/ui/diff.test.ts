import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ChatController } from '../../src/panel/controller';
import type { DiffContent, DiffDeps } from '../../src/panel/diff';
import { pickEditorContext } from '../../src/panel/editorContext';
import {
  firstChangedLine,
  MAX_DIFF_BYTES,
  proposeChange,
  readFileState,
  type FileState,
} from '../../src/panel/proposal';
import { parseWebviewMessage } from '../../src/panel/validate';
import type { AgentEvent, AgentSession, HostMessage, PermissionBroker, PermissionReply } from '../../src/types';
import { noFiles } from './noFiles';

const BOM = '\uFEFF';
const FILE = path.resolve('project', 'main.c');
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const bytes = (text: string | Uint8Array): FileState => ({
  kind: 'file',
  bytes: typeof text === 'string' ? Buffer.from(text) : text,
});
const missing: FileState = { kind: 'missing' };

async function propose(before: string | Uint8Array | null, input: Record<string, unknown>, tool = 'Edit') {
  return proposeChange(tool, { file_path: FILE, ...input }, async () => (before === null ? missing : bytes(before)));
}

async function edited(before: string | null, from: string, to: string, all?: boolean) {
  const result = await propose(before, { old_string: from, new_string: to, ...(all ? { replace_all: true } : {}) });
  assert.ok(result && 'after' in result, JSON.stringify(result));
  return result.after;
}

async function refused(before: string | Uint8Array | null, input: Record<string, unknown>, tool = 'Edit') {
  const result = await propose(before, input, tool);
  assert.ok(result && 'reason' in result, JSON.stringify(result));
  return result.reason;
}

const change = (old_string: string, new_string = 'z') => ({ old_string, new_string });

// The expected texts are what the Edit and Write tools of Claude Code 2.1 wrote to disk.
describe('proposed content', () => {
  it('replaces one occurrence or all of them', async () => {
    assert.equal(await edited('a\nfoo\nb\n', 'foo', 'bar'), 'a\nbar\nb\n');
    assert.equal(await edited('foo x foo\n', 'foo', 'y', true), 'y x y\n');
    assert.equal(await edited('aaaa\n', 'aa', 'b', true), 'bb\n');
    assert.equal(await edited('aaa\n', 'aa', 'b'), 'ba\n');
  });

  it('takes `$` patterns literally', async () => {
    const text = "$& $1 $$ $' $`";
    assert.equal(await edited('foo foo\n', 'foo', text, true), `${text} ${text}\n`);
    assert.equal(await edited('a foo b\n', 'foo', text), `a ${text} b\n`);
  });

  it('refuses a missing or ambiguous text', async () => {
    assert.equal(await refused('foo\n', change('nope')), 'nie znaleziono tekstu do zastąpienia');
    assert.equal(await refused('foo foo\n', change('foo')), 'tekst do zastąpienia występuje więcej niż raz');
    assert.equal(await refused(null, change('foo')), 'plik nie istnieje');
    assert.equal(await refused('foo\n', change('foo', 'foo')), 'brak zmian');
    assert.equal(await refused('a\r\nfoo\r\n', change('foo\r\n')), 'nie znaleziono tekstu do zastąpienia');
  });

  it('keeps a CRLF file in CRLF, whatever the line ends of the parameters', async () => {
    assert.equal(await edited('a\r\nfoo\r\nbar\r\n', 'foo\nbar', 'x\ny'), 'a\r\nx\r\ny\r\n');
    assert.equal(await edited('a\r\nfoo\r\n', 'foo', 'x\r\ny'), 'a\r\nx\r\ny\r\n');
    assert.equal(await edited('a\r\nfoo\r\n', 'foo', 'z\r\r\ny'), 'a\r\nz\r\r\ny\r\n');
    assert.equal(await edited('a\r\nfoo', 'foo', 'x\ny'), 'a\r\nx\r\ny');
  });

  it('leaves new CRLF as it is in an LF file', async () => {
    assert.equal(await edited('a\nfoo\n', 'foo', 'x\r\ny'), 'a\nx\r\ny\n');
    assert.equal(await edited('a\rfoo\rb', 'foo', 'z'), 'a\rz\rb');
  });

  it('refuses mixed line ends', async () => {
    assert.equal(await refused('a\r\nfoo\n', change('foo')), 'mieszane końce linii');
    assert.equal(await refused('a\nfoo\r\n', change('foo')), 'mieszane końce linii');
  });

  it('keeps the BOM', async () => {
    assert.equal(await edited(`${BOM}foo\n`, 'foo', 'bar'), `${BOM}bar\n`);
    assert.equal(await refused(`${BOM}foo\n`, change(`${BOM}foo`)), 'nie znaleziono tekstu do zastąpienia');
  });

  it('removes the line break with a deleted text', async () => {
    assert.equal(await edited('a\nfoo\nb\n', 'foo', ''), 'a\nb\n');
    assert.equal(await edited('a\r\nfoo\r\nb\r\n', 'foo', ''), 'a\r\nb\r\n');
    assert.equal(await edited('xfooy\nfoo\nfoo z\n', 'foo', '', true), 'xfooy\nfoo z\n');
    assert.equal(await edited('xfooy\n', 'foo', ''), 'xy\n');
    assert.equal(await edited('a\nfoo', 'foo', ''), 'a\n');
    assert.equal(await edited('foo\n', 'foo', ''), '');
    assert.equal(await refused('xfooy\nfoo\n', change('foo', '')), 'tekst do zastąpienia występuje więcej niż raz');
  });

  it('does not add a final line break', async () => {
    assert.equal(await edited('a\nfoo', 'foo', 'bar'), 'a\nbar');
  });

  it('creates a file, or fills an empty one, with an empty old_string', async () => {
    assert.equal(await edited(null, '', 'x\r\ny  \n'), 'x\r\ny  \n');
    assert.equal(await edited('', '', 'x\n'), 'x\n');
    assert.equal(await edited('\r\n  \r\n', '', 'x\ny\n'), 'x\r\ny\r\n');
    assert.equal(await edited(BOM, '', 'x\n'), `${BOM}x\n`);
    assert.equal(await refused('a\n', change('')), 'plik już istnieje');
  });

  it('writes the content of Write as given, keeping only an old BOM', async () => {
    const written = async (before: string | null, content: string) => {
      const result = await propose(before, { content }, 'Write');
      assert.ok(result && 'after' in result);
      return result.after;
    };
    assert.equal(await written('a\r\nb\r\n', 'x\ny\n'), 'x\ny\n');
    assert.equal(await written('a\n', 'x\r\ny  \r\n'), 'x\r\ny  \r\n');
    assert.equal(await written(`${BOM}a\n`, 'x\n'), `${BOM}x\n`);
    assert.equal(await written(`${BOM}a\n`, `${BOM}x\n`), `${BOM}x\n`);
    assert.equal(await written('a\n', ''), '');
    assert.deepEqual(await propose(null, { content: 'new' }, 'Write'), { path: FILE, before: '', after: 'new' });
  });

  it('refuses binary, other encodings, large files and notebooks', async () => {
    const binary = 'plik binarny lub w kodowaniu innym niż UTF-8';
    assert.equal(await refused('foo\0', change('foo')), binary);
    assert.equal(await refused(Buffer.from([0x66, 0xff]), change('f')), 'plik nie jest w UTF-8');
    assert.equal(await refused(Buffer.from(`${BOM}a`, 'utf16le'), { content: 'x' }, 'Write'), binary);
    assert.equal(await refused('a', { content: 'x'.repeat(MAX_DIFF_BYTES + 1) }, 'Write'), 'plik jest zbyt duży');
    const grow = { ...change('a', 'x'.repeat(1000)), replace_all: true };
    assert.equal(await refused('a'.repeat(100_000), grow), 'plik jest zbyt duży');
    const notebook = { file_path: path.resolve('a.ipynb'), ...change('a') };
    assert.deepEqual(await proposeChange('Edit', notebook, async () => bytes('a')), { reason: 'notatnik Jupyter' });
    assert.equal(await refused('a', { old_string: 'a' }), 'nieznane parametry narzędzia');
    assert.equal(await refused('a', {}, 'Write'), 'nieznane parametry narzędzia');
  });

  it('reads only plain absolute local paths', async () => {
    const read = async () => assert.fail('must not be read');
    for (const file of ['\\\\host\\share\\a', '//host/share/a', '\\\\?\\C:\\a', 'file:///a', 'a.c', '/a\nb', 5]) {
      const result = await proposeChange('Write', { file_path: file, content: 'x' }, read);
      assert.deepEqual(result, { reason: 'niedozwolona ścieżka' }, String(file));
    }
    assert.equal(await proposeChange('Bash', { command: 'ls' }, read), undefined);
  });

  it('reports a failed read', async () => {
    const result = await proposeChange('Write', { file_path: FILE, content: 'x' }, () => Promise.reject(new Error()));
    assert.deepEqual(result, { reason: 'nie udało się odczytać pliku' });
  });

  it('finds the first changed line', () => {
    assert.equal(firstChangedLine('a\nb\nc', 'a\nB\nc'), 1);
    assert.equal(firstChangedLine('a\n', 'a\n'), 1);
    assert.equal(firstChangedLine('', 'x'), 0);
  });
});

describe('file state', () => {
  it('reads regular files up to the limit only', async (t) => {
    const folder = await mkdtemp(path.join(tmpdir(), 'diff-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const file = path.join(folder, 'a');
    await writeFile(file, 'abc');
    const state = await readFileState(file);
    assert.ok(state.kind === 'file');
    assert.equal(Buffer.from(state.bytes).toString(), 'abc');
    assert.deepEqual(await readFileState(path.join(folder, 'none', 'b')), missing);
    assert.equal((await readFileState(folder)).kind, 'refused');
    await writeFile(file, Buffer.alloc(MAX_DIFF_BYTES + 1, 'a'));
    assert.deepEqual(await readFileState(file), { kind: 'refused', reason: 'plik jest zbyt duży' });
  });
});

function setup(options: { autoOpen?: boolean; before?: string | null } = {}) {
  const files = new Map<string, FileState>([[FILE, options.before === null ? missing : bytes(options.before ?? 'a\nfoo\n')]]);
  const watchers = new Map<() => void, string>();
  const views: { content: DiffContent; shows: boolean[]; closed: boolean }[] = [];
  const state = { dirty: false, gate: Promise.resolve(), reads: 0, fail: false };
  const diff: DiffDeps = {
    async read(file) {
      state.reads++;
      const result = files.get(file) ?? missing;
      await state.gate;
      return result;
    },
    isDirty: () => state.dirty,
    watch(file, changed) {
      watchers.set(changed, file);
      return () => void watchers.delete(changed);
    },
    autoOpen: () => options.autoOpen ?? false,
    create(content) {
      const view = { content, shows: [] as boolean[], closed: false };
      views.push(view);
      return {
        async show(focus) {
          if (state.fail) throw new Error('no editor');
          view.shows.push(focus);
        },
        update: (next) => void (view.content = next),
        close: () => void (view.closed = true),
      };
    },
  };

  let broker!: PermissionBroker;
  let listener!: (event: AgentEvent) => void;
  const session = {
    send: () => new Promise<void>(() => {}),
    interrupt: async () => {},
    reset: async () => {},
    dispose() {},
    getUsage: async () => undefined,
    getCommands: async () => [],
    onEvent(next: (event: AgentEvent) => void) {
      listener = next;
      return () => {};
    },
  } as unknown as AgentSession;
  const controller = new ChatController({
    files: noFiles,
    diff,
    optimizer: { optimize: async () => ({ kind: 'skipped', reason: 'short' }) },
    createSession(permissionBroker) {
      broker = permissionBroker;
      return session;
    },
    initialModel: 'sonnet',
    getAutoSend: () => false,
    getOptimizerEnabled: () => true,
    setOptimizerEnabled: async () => {},
    getEditorContext: () => undefined,
    getContextEnabled: () => true,
    setContextEnabled: async () => {},
  });
  const messages: HostMessage[] = [];
  const attach = () => controller.attach((message) => messages.push(message));
  const detach = attach();

  const start = async () => {
    void controller.handle({ type: 'submit', text: 'go' });
    await tick();
  };
  const ask = async (id = 'p1', signal = new AbortController().signal, input?: Record<string, unknown>) => {
    const result: { value?: PermissionReply } = {};
    void broker
      .request(
        {
          id,
          toolName: input && 'content' in input ? 'Write' : 'Edit',
          input: input ?? { file_path: FILE, old_string: 'foo', new_string: 'bar' },
          canAlwaysAllow: true,
          defaultToNo: false,
        },
        signal,
      )
      .then((value) => (result.value = value));
    await tick();
    return result;
  };
  const buttons = () => messages.filter((m) => m.type === 'permission_diff');
  const touch = async (content?: string) => {
    if (content !== undefined) files.set(FILE, bytes(content));
    for (const changed of [...watchers.keys()]) changed();
    await tick();
  };
  const show = async (id = 'p1') => {
    await controller.handle({ type: 'show_diff', id });
  };
  return { controller, messages, buttons, views, state, watchers, start, ask, show, touch, detach, attach, emit: (e: AgentEvent) => listener(e) };
}

describe('diff of a pending approval', () => {
  it('offers the button after the card and opens nothing by itself', async () => {
    const t = setup();
    await t.start();
    await t.ask();
    const types = t.messages.map((m) => m.type);
    assert.ok(types.indexOf('permission_request') < types.indexOf('permission_diff'));
    assert.deepEqual(t.buttons(), [{ type: 'permission_diff', id: 'p1', available: true }]);
    assert.equal(t.views.length, 0);
    await t.show();
    assert.deepEqual(t.views[0]!.content, { path: FILE, before: 'a\nfoo\n', after: 'a\nbar\n', line: 1 });
    assert.deepEqual(t.views[0]!.shows, [true]);
  });

  it('reuses the diff on a second click', async () => {
    const t = setup();
    await t.start();
    await t.ask();
    await t.show();
    await t.show();
    assert.equal(t.views.length, 1);
    assert.deepEqual(t.views[0]!.shows, [true, true]);
  });

  it('shows a BOM on neither side', async () => {
    const t = setup({ before: `${BOM}foo` });
    await t.start();
    await t.ask();
    await t.show();
    assert.equal(t.views[0]!.content.before, 'foo');
    assert.equal(t.views[0]!.content.after, 'bar');
  });

  it('has an empty left side for a new file', async () => {
    const t = setup({ before: null });
    await t.start();
    await t.ask('p1', undefined, { file_path: FILE, old_string: '', new_string: 'x' });
    await t.show();
    assert.equal(t.views[0]!.content.before, '');
  });

  it('gives a reason instead of a button', async () => {
    const t = setup({ before: 'other\n' });
    await t.start();
    await t.ask();
    assert.deepEqual(t.buttons(), [
      { type: 'permission_diff', id: 'p1', available: false, note: 'Bez diffu: nie znaleziono tekstu do zastąpienia.' },
    ]);
    await t.show();
    assert.equal(t.views.length, 0);
  });

  it('warns about unsaved changes, and stops warning once they are saved', async () => {
    const t = setup();
    t.state.dirty = true;
    await t.start();
    await t.ask();
    assert.match((t.buttons().at(-1) as { note: string }).note, /niezapisane/);
    t.state.dirty = false;
    await t.touch();
    assert.deepEqual(t.buttons().at(-1), { type: 'permission_diff', id: 'p1', available: true });
  });

  it('refreshes the open diff when the file changes, and closes it when that is no longer possible', async () => {
    const t = setup();
    await t.start();
    await t.ask();
    await t.show();
    await t.touch('b\nfoo\n');
    assert.equal(t.views[0]!.content.after, 'b\nbar\n');
    await t.touch('gone\n');
    assert.ok(t.views[0]!.closed);
    assert.equal((t.buttons().at(-1) as { available: boolean }).available, false);
    await t.touch('foo\n');
    await t.show();
    assert.equal(t.views[1]!.content.after, 'bar\n');
  });

  it('reads the file again on a click', async () => {
    const t = setup();
    await t.start();
    await t.ask();
    const before = t.state.reads;
    await t.show();
    assert.equal(t.state.reads, before + 1);
  });

  it('ignores a read that ends after the decision', async () => {
    const t = setup({ autoOpen: true });
    let release!: () => void;
    t.state.gate = new Promise((resolve) => (release = resolve));
    await t.start();
    await t.ask();
    await t.controller.handle({ type: 'permission_decision', id: 'p1', decision: 'allow' });
    release();
    await tick();
    assert.equal(t.buttons().length, 0);
    assert.equal(t.views.length, 0);
    assert.equal(t.watchers.size, 0);
  });

  const endings: [string, (t: ReturnType<typeof setup>, abort: AbortController) => unknown][] = [
    ['allow', (t) => t.controller.handle({ type: 'permission_decision', id: 'p1', decision: 'allow' })],
    ['always allow', (t) => t.controller.handle({ type: 'permission_decision', id: 'p1', decision: 'allow_always' })],
    ['deny', (t) => t.controller.handle({ type: 'permission_decision', id: 'p1', decision: 'deny' })],
    ['an aborted signal', (_, abort) => abort.abort()],
    ['Stop', (t) => t.controller.handle({ type: 'stop' })],
    ['New Conversation', (t) => t.controller.newConversation()],
    ['the end of the turn', (t) => t.emit({ type: 'turn_end', reason: 'completed' })],
    ['a closed panel', (t) => t.detach()],
    ['dispose', (t) => t.controller.dispose()],
  ];
  for (const [name, end] of endings) {
    it(`closes the diff on ${name}`, async () => {
      const t = setup();
      await t.start();
      const abort = new AbortController();
      await t.ask('p1', abort.signal);
      await t.show();
      await end(t, abort);
      await tick();
      assert.ok(t.views[0]!.closed);
      assert.equal(t.watchers.size, 0);
    });
  }

  it('keeps one diff for each of several requests for a file', async () => {
    const t = setup();
    await t.start();
    await t.ask('p1');
    await t.ask('p2', undefined, { file_path: FILE, content: 'all new\n' });
    await t.show('p1');
    await t.show('p2');
    assert.equal(t.views.length, 2);
    await t.controller.handle({ type: 'permission_decision', id: 'p1', decision: 'allow' });
    assert.deepEqual(t.views.map((v) => v.closed), [true, false]);
  });

  it('opens by itself without the focus when set so, once', async () => {
    const t = setup({ autoOpen: true });
    await t.start();
    await t.ask();
    await t.touch('x\nfoo\n');
    assert.equal(t.views.length, 1);
    assert.deepEqual(t.views[0]!.shows, [false]);
  });

  it('says when the diff cannot be opened', async () => {
    const t = setup();
    t.state.fail = true;
    await t.start();
    await t.ask();
    await t.show();
    assert.equal((t.buttons().at(-1) as { note: string }).note, 'Nie udało się otworzyć diffu.');
  });

  it('gives a new view the button again, after the card', async () => {
    const t = setup();
    await t.start();
    await t.ask();
    t.attach();
    t.messages.length = 0;
    await t.controller.handle({ type: 'ready' });
    const types = t.messages.map((m) => m.type);
    assert.ok(types.indexOf('permission_request') < types.indexOf('permission_diff'));
    assert.equal(t.watchers.size, 1);
  });

  it('accepts only a well-formed show_diff', () => {
    assert.deepEqual(parseWebviewMessage({ type: 'show_diff', id: 'p1', path: '/x' }), { type: 'show_diff', id: 'p1' });
    assert.equal(parseWebviewMessage({ type: 'show_diff', id: 1 }), undefined);
    assert.equal(parseWebviewMessage({ type: 'show_diff' }), undefined);
  });
});

describe('editor context with a diff in front', () => {
  it('keeps showing the file of the user', () => {
    const file = { scheme: 'file', fsPath: FILE };
    const selection = { isEmpty: true, start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
    const activeEditor = {
      document: { uri: { scheme: 'promptoptimizer-diff', fsPath: '/1/after/main.c' }, getText: () => '' },
      selection,
    };
    const context = pickEditorContext({
      activeEditor,
      visibleEditors: [activeEditor],
      activeTabUri: file,
      besideUris: [],
      lastFileUri: file,
    });
    assert.deepEqual(context, { path: FILE });
  });
});
