import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderHtml } from '../../src/panel/html';
import { MAX_ENTRIES, Transcript } from '../../src/panel/transcript';
import { parseWebviewMessage } from '../../src/panel/validate';
import { cardWording, formatToolInput, planText, revealHidden, toolSummary } from '../../src/webview/format';
import { parseInline, parseMarkdown } from '../../src/webview/markdown';

describe('markdown', () => {
  it('parses fenced code without interpreting its content', () => {
    assert.deepEqual(parseMarkdown('a\n```ts\n**x** <b>\n- y\n```\nb'), [
      { type: 'paragraph', children: [{ type: 'text', text: 'a' }] },
      { type: 'code', lang: 'ts', text: '**x** <b>\n- y' },
      { type: 'paragraph', children: [{ type: 'text', text: 'b' }] },
    ]);
  });

  it('keeps an unclosed fence as code', () => {
    assert.deepEqual(parseMarkdown('```\nhalf'), [{ type: 'code', lang: '', text: 'half' }]);
  });

  it('parses bullet lists', () => {
    const [list] = parseMarkdown('- one\n* `two`');
    assert.deepEqual(list, {
      type: 'list',
      items: [[{ type: 'text', text: 'one' }], [{ type: 'code', text: 'two' }]],
    });
  });

  it('parses inline code and bold, and leaves links and HTML as text', () => {
    assert.deepEqual(parseInline('**a `b`** `**c**` [x](javascript:1) <img>'), [
      { type: 'bold', children: [{ type: 'text', text: 'a ' }, { type: 'code', text: 'b' }] },
      { type: 'text', text: ' ' },
      { type: 'code', text: '**c**' },
      { type: 'text', text: ' [x](javascript:1) <img>' },
    ]);
  });
});

describe('tool input', () => {
  it('shows the command and every other parameter in full', () => {
    const command = `echo ${'x'.repeat(100_000)}`;
    const sections = formatToolInput('Bash', { command, dangerouslyDisableSandbox: true });
    assert.equal(sections[0]!.text, command);
    assert.match(sections[1]!.text, /dangerouslyDisableSandbox/);
  });

  it('shows path with old and new text, or content', () => {
    const edit = formatToolInput('Edit', { file_path: 'a.c', old_string: 'x', new_string: 'y' });
    assert.deepEqual(edit.map((s) => s.text), ['a.c', 'x', 'y']);
    const write = formatToolInput('Write', { file_path: 'a.c', content: 'z' });
    assert.deepEqual(write.map((s) => s.text), ['a.c', 'z']);
  });

  it('falls back to JSON for unknown tools and unexpected shapes', () => {
    for (const name of ['Grep', 'Bash', 'constructor']) {
      const sections = formatToolInput(name, { pattern: 'p' });
      assert.equal(sections.length, 1);
      assert.deepEqual(JSON.parse(sections[0]!.text), { pattern: 'p' });
    }
  });

  it('makes hidden characters visible', () => {
    assert.equal(revealHidden('a\u202Eb\u200Bc\r\nd\te'), 'a\\u202eb\\u200bc\r\nd\te');
  });

  it('summarizes with the first line only', () => {
    assert.equal(toolSummary({ command: 'ls\nrm' }), 'ls');
    assert.equal(toolSummary({}), '');
  });
});

describe('host helpers', () => {
  it('builds a strict CSP', () => {
    const html = renderHtml({ scriptUri: 's.js', styleUri: 's.css', cspSource: 'src:', nonce: 'N' });
    assert.match(html, /default-src 'none'; style-src src:; script-src 'nonce-N';/);
    assert.match(html, /<script nonce="N" src="s\.js">/);
    assert.doesNotMatch(html, /unsafe-|style=|\son\w+=/);
  });

  it('copies only known fields of valid messages', () => {
    assert.deepEqual(parseWebviewMessage({ type: 'submit', text: 'a', extra: 1 }), {
      type: 'submit',
      text: 'a',
    });
    assert.equal(parseWebviewMessage({ type: 'preview_decision', id: 'x', decision: { action: 'send' } }), undefined);
    assert.equal(parseWebviewMessage({ type: 'permission_decision', id: 'x', decision: 'yes' }), undefined);
    assert.equal(parseWebviewMessage([]), undefined);
  });

  it('bounds the transcript', () => {
    const transcript = new Transcript();
    for (let i = 0; i < MAX_ENTRIES + 10; i++) transcript.add({ type: 'user_message', sent: String(i) });
    const messages = transcript.messages();
    assert.equal(messages.length, MAX_ENTRIES);
    assert.deepEqual(messages[0], { type: 'user_message', sent: '10' });
  });
});

describe('composer and status row', () => {
  const html = renderHtml({ scriptUri: 's.js', styleUri: 's.css', cspSource: 'src:', nonce: 'N' });

  it('has the model picker before the mode picker, not in the toolbar', () => {
    const toolbar = /<header class="toolbar">[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
    assert.ok(toolbar);
    assert.doesNotMatch(toolbar, /id="model"/);
    const row = html.indexOf('class="composer-row"');
    const model = html.indexOf('id="model"');
    assert.ok(row >= 0 && row < model && model < html.indexOf('id="permission-mode"'));
  });

  it('has a hidden working cat outside the status text', () => {
    assert.match(html, /<span id="working" class="cat" hidden><svg [^>]*aria-hidden="true"/);
    assert.match(html, /<\/svg><\/span>\s*<div id="status" role="status"><\/div>/);
  });
});

describe('permission mode picker', () => {
  it('offers exactly the four modes', () => {
    const html = renderHtml({ scriptUri: 's.js', styleUri: 's.css', cspSource: 'src:', nonce: 'N' });
    const picker = /<select id="permission-mode"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
    assert.deepEqual(
      [...picker.matchAll(/value="(\w+)"/g)].map((match) => match[1]),
      ['default', 'acceptEdits', 'plan', 'auto'],
    );
  });

  it('takes the plan from an ExitPlanMode request only', () => {
    assert.equal(planText('ExitPlanMode', { plan: 'a\u202Eb', planFilePath: 'x.md' }), 'a\\u202eb');
    assert.equal(planText('ExitPlanMode', {}), undefined);
    assert.equal(planText('Bash', { plan: 'a' }), undefined);
  });

  it('words ExitPlanMode as a plan even without the plan', () => {
    assert.equal(planText('ExitPlanMode', { plan: ' ' }), undefined);
    assert.deepEqual([cardWording('ExitPlanMode').allow, cardWording('ExitPlanMode').deny], ['Zacznij wdrażać', 'Planuj dalej']);
    assert.equal(cardWording('Bash').heading, 'Zgoda na narzędzie: Bash');
  });

  it('parses headings of a plan', () => {
    assert.deepEqual(parseMarkdown('## Plan\ntext'), [
      { type: 'heading', children: [{ type: 'text', text: 'Plan' }] },
      { type: 'paragraph', children: [{ type: 'text', text: 'text' }] },
    ]);
  });
});
