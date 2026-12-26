import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keepMentions } from '../../src/optimizer/mentions';
import { findMentions, formatMention } from '../../src/shared/mentions';
import { reply, setup } from './helpers';

describe('@ mentions', () => {
  it('quotes only paths with spaces', () => {
    assert.equal(formatMention('src/a.c'), '@src/a.c');
    assert.equal(formatMention('my dir/a b.c'), '@"my dir/a b.c"');
  });

  it('finds them without punctuation, addresses or fenced code', () => {
    assert.deepEqual(findMentions('@a.c, (@src/b.h) i „@"my dir/c.c"” user@host.com @a.c.\n```\n@x.c\n```'), [
      'a.c',
      'src/b.h',
      'my dir/c.c',
    ]);
  });

  it('appends the lost ones on a last line', () => {
    assert.equal(
      keepMentions('popraw @src/a.c i @"b c.h" oraz @d.c', 'Popraw `@d.c`.'),
      'Popraw `@d.c`.\n@src/a.c @"b c.h"',
    );
    assert.equal(keepMentions('zobacz @a.c', 'Sprawdź @a.c.'), 'Sprawdź @a.c.');
    // Without the `@` Claude does not attach the file.
    assert.equal(keepMentions('zobacz @a.c', 'Sprawdź a.c'), 'Sprawdź a.c\n@a.c');
    assert.equal(keepMentions('bez plików', 'Tekst'), 'Tekst');
  });

  it('applies to the rewritten prompt', async () => {
    const { run } = setup({ respond: () => reply('Napraw parser.') });
    assert.deepEqual(await run('napraw parser w @src/parser.c'), {
      kind: 'optimized',
      text: 'Napraw parser.\n@src/parser.c',
    });
  });
});
