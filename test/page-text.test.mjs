// The text of answers and notes (public/text.js): marks become blocks and spans, never HTML.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseText, parseLine, plainText, linkOf } from '../public/text.js';

const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
// The spans as short text: b(...) i(...) c(...) s(...) a(address|...).
const show = (spans) => spans.map((s) => (typeof s === 'string' ? s
  : s.type === 'code' ? `c(${s.text})` : s.type === 'link' ? `a(${s.href}|${show(s.spans)})` : `${{ strong: 'b', em: 'i', del: 's' }[s.type]}(${show(s.spans)})`)).join('');
const line = (text, how) => show(parseLine(text, how));
const p = (text) => ({ type: 'p', spans: [text] });
const texts = (blocks) => blocks.map((b) => (b.spans ? `${b.type}${b.level ?? ''}:${show(b.spans)}` : b.items ? { [b.ordered ? `ol${b.start}` : 'ul']: b.items.map(texts) }
  : b.blocks ? { quote: texts(b.blocks) } : b.head ? { head: b.head.map(show), rows: b.rows.map((r) => r.map(show)) } : b.type === 'code' ? `code:${b.text}` : b.type));

describe('blocks', () => {
  test('a paragraph, a fenced block and a list, in order', () => {
    const text = 'Hello there.\nSecond line.\n\n```\nconst a = 1;\n  indented\n```\n\n- one\n* two\n- three';
    assert.deepEqual(parseText(text), [
      p('Hello there.\nSecond line.'),
      { type: 'code', text: 'const a = 1;\n  indented' },
      { type: 'list', ordered: false, start: 1, items: [[p('one')], [p('two')], [p('three')]] },
    ]);
  });

  test('HTML is text (Review Focus 5)', () => {
    assert.deepEqual(parseText('<img src=x onerror=alert(1)>'), [p('<img src=x onerror=alert(1)>')]);
    assert.deepEqual(parseText('<script>alert(1)</script>'), [p('<script>alert(1)</script>')]);
  });

  test('empty, missing and unclosed fences', () => {
    assert.deepEqual(parseText(''), []);
    assert.deepEqual(parseText(undefined), []);
    assert.deepEqual(parseText('```js\nx\n'), [{ type: 'code', text: 'x' }]);
    assert.deepEqual(texts(parseText('````\n```\n````\nafter')), ['code:```', 'p:after']);
    assert.deepEqual(texts(parseText('~~~\n**x**\n~~~')), ['code:**x**']);
  });

  test('headings, a rule and quotes', () => {
    assert.deepEqual(texts(parseText('# One\n### Three **b** ##\n#no\n---\n> said\n> - a\n\nend')), ['heading1:One', 'heading3:Three b(b)', 'p:#no', 'rule', { quote: ['p:said', { ul: [['p:a']] }] }, 'p:end']);
  });

  test('numbered and nested lists, also with a blank line between the points', () => {
    assert.deepEqual(texts(parseText('1. one\n   - a\n   - b\n\n2. two\n\n   more\n3. three\nafter')), [{ ol1: [['p:one', { ul: [['p:a'], ['p:b']] }], ['p:two', 'p:more'], ['p:three']] }, 'p:after']);
    assert.deepEqual(texts(parseText('4) four')), [{ ol4: [['p:four']] }]);
    assert.deepEqual(texts(parseText('- a\n  - b\n    - c\n- d')), [{ ul: [['p:a', { ul: [['p:b', { ul: [['p:c']] }]] }], ['p:d']] }]);
    assert.deepEqual(texts(parseText('It was in\n2024. A good year.')), ['p:It was in\n2024. A good year.'], 'a number in the middle of a paragraph starts no list');
  });

  test('tables; a row has no more cells than the head', () => {
    assert.deepEqual(texts(parseText('Costs:\n| Item | Price |\n|---|--:|\n| **Tea** | 2 \\| 3 |\n| x | y | z |\n| one |\n\nend')),
      ['p:Costs:', { head: ['Item', 'Price'], rows: [['b(Tea)', '2 | 3'], ['x', 'y'], ['one']] }, 'p:end']);
    assert.equal(parseText('| Item | Price |\n|---|--:|')[0].align.join(), ',right');
    assert.deepEqual(texts(parseText('a | b\nc | d')), ['p:a | b\nc | d']);
  });
});

describe('within a line', () => {
  test('bold, italics, crossed out and code', () => {
    assert.equal(line('**What `<weeks>` means now:** it is *new*, __so__ _is_ ~~old~~'), 'b(What c(<weeks>) means now:) it is i(new), b(so) i(is) s(old)');
    assert.equal(line('***both*** and **a *b* c**'), 'b(i(both)) and b(a i(b) c)');
    assert.equal(line('`` a ` b `` and `**x**`'), 'c(a ` b) and c(**x**)');
    assert.equal(line('\\*not\\* \\`this\\`'), '*not* `this`');
    assert.equal(line('**粗体**文字'), 'b(粗体)文字');
  });

  test('what only looks like a mark stays as it is', () => {
    for (const text of ['2 * 3 * 4', 'snake_case_name', 'src/*.js and test/*.js', '**/*.ts, **/*.js', '5*3*2', 'a ** b', '****', '~/x and ~/y', '`open', '**open', '[x] done', 'C:\\Users\\me\\.git', '\\\\server\\share']) {
      assert.equal(line(text), text);
    }
  });

  test('links: http and https only, the address as the browser reads it', () => {
    assert.equal(line('[the **docs**](https://example.com/a?b=1)'), 'a(https://example.com/a?b=1|the b(docs))');
    assert.equal(line('See https://example.com/a_b_c. (http://x.test/a(b))'), 'See a(https://example.com/a_b_c|https://example.com/a_b_c). (a(http://x.test/a(b)|http://x.test/a(b)))');
    assert.equal(line('<https://example.com>'), 'a(https://example.com/|https://example.com)');
    assert.equal(line('**https://example.com**'), 'b(a(https://example.com/|https://example.com))');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', '//evil.test', '/api/stop', 'conflab://x', ' javascript:x', 'http:/\\', 'https://me:pw@evil.test/', 'https://bank.example@evil.test/']) {
      assert.equal(linkOf(bad), null, bad);
      assert.ok(!line(`[x](${bad})`).includes('a('), bad);
    }
    assert.equal(linkOf('https://exаmple.com/'), 'https://xn--exmple-4nf.com/', 'another alphabet shows');
  });

  test('a link whose words name another place says where it goes', () => {
    assert.equal(line('[https://bank.example/login](https://evil.test/x)'), 'a(https://evil.test/x|https://bank.example/login (evil.test))');
    assert.equal(line('[bank.example](https://evil.test/x)'), 'a(https://evil.test/x|bank.example (evil.test))');
    assert.equal(line('[example.com](https://example.com/x)'), 'a(https://example.com/x|example.com)');
    assert.equal(line('[render.js](https://example.com/render.js)'), 'a(https://example.com/render.js|render.js (example.com))');
  });

  test('no picture is loaded: it is a link with its name', () => {
    assert.equal(line('![a plan](https://example.com/p.png)'), 'a(https://example.com/p.png|a plan)');
    assert.equal(line('![](https://example.com/p.png)'), 'a(https://example.com/p.png|https://example.com/p.png)');
    assert.equal(line('![x](data:image/png;base64,AA)'), '![x](data:image/png;base64,AA)');
  });

  test('within a button there is no link', () => {
    assert.equal(line('[docs](https://example.com) and https://x.test', { links: false }), 'docs and https://x.test');
  });
});

describe('text that is still being written', () => {
  const live = (text) => texts(parseText(text, { live: true }));

  test('nothing is shown with its marks first and without them later', () => {
    const text = '## Head\nSee **Same `x` content:** it _is_ [here](https://example.com/abc).\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- **one:** a\n- two\n\n1. x\n\n```js\na * b\n```\nend';
    const flat = (blocks) => JSON.stringify(blocks);
    for (let i = 1; i <= text.length; i++) {
      const now = flat(live(text.slice(0, i)));
      assert.ok(!/\*\*|__|\]\(|`|##|\|-|"p:\|/.test(now), `${i}: ${now}`);
    }
    assert.deepEqual(live(text), texts(parseText(text)), 'the end is the same');
  });

  test('what is already there keeps its kind as more arrives', () => {
    assert.deepEqual(live('**Sa'), ['p:b(Sa)']);
    assert.deepEqual(live('**Same**'), ['p:b(Same)']);
    assert.deepEqual(live('use `npm te'), ['p:use c(npm te)']);
    assert.deepEqual(live('a [link](https://exa'), ['p:a link']);
    assert.deepEqual(live('text\n-'), ['p:text']);
    assert.deepEqual(live('text\n\n| A | B |'), ['p:text']);
    assert.deepEqual(live('5 * 3'), ['p:5 * 3']);
    assert.deepEqual(live('look in **/x'), ['p:look in **/x']);
  });
});

test('plainText: the words without the marks, for a screen reader and a label', () => {
  assert.equal(plainText('**What `<weeks>` means:** see [the docs](https://example.com)'), 'What <weeks> means: see the docs');
  assert.equal(plainText('## Head'), 'Head');
  assert.equal(plainText('- one'), 'one');
  assert.equal(plainText(undefined), '');
});

describe('hostile text', () => {
  test('deep and long text takes no time and stays shallow', () => {
    const n = 100000;
    const depth = (v) => (v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v).map(depth)) : 0);
    for (const s of ['>'.repeat(n), '> '.repeat(n), '- '.repeat(n), '1. '.repeat(n), '*'.repeat(n), '*a '.repeat(n), '**a '.repeat(n), 'a* '.repeat(n), '*a_b '.repeat(n), '['.repeat(n), '[a]('.repeat(n), '![a]('.repeat(3 * n), '`'.repeat(n), '`a``b```'.repeat(n / 8),
      Array.from({ length: 500 }, (_, i) => '`'.repeat(i)).join(' '), '|'.repeat(n), `${'|a'.repeat(n / 2)}\n${'|-'.repeat(n / 2)}\n${'|b\n'.repeat(1000)}`, 'http://'.repeat(n / 7), `http://a${')'.repeat(n)}`, '<http://'.repeat(n / 8), `${' '.repeat(n)}x`, `a${' '.repeat(n)}`, '#'.repeat(n), '\n'.repeat(n), '~~a '.repeat(n), '\\'.repeat(n), ` ${'-'.repeat(n)}a`, 'a\n|'.repeat(n / 3), `${'  '.repeat(300)}- a\n`.repeat(100), '- a\n'.repeat(n / 4), '***a** '.repeat(n / 7),
      `\` ${'a'.repeat(n)}\``, `|a\n${'-'.repeat(n)}a`, '<'.repeat(n), '<h'.repeat(n / 2), `[x](${' '.repeat(n)}`, `[${'a.'.repeat(240)}](https://x.test)`.repeat(200)]) {
      for (const how of [{}, { live: true }]) {
        const at = performance.now();
        const out = parseText(s, how);
        assert.ok(performance.now() - at < 1500, `${JSON.stringify(s.slice(0, 20))} took ${Math.round(performance.now() - at)} ms`);
        assert.ok(depth(out) < 120, JSON.stringify(s.slice(0, 20)));
      }
    }
  });
  test('no words are lost', () => {
    const words = 'one **two *three** four* `five [six](nope) ~~seven _eight | nine > ten # eleven';
    assert.match(plainText(words), /one.*two.*three.*four.*five.*six.*seven.*eight.*nine.*ten.*eleven/);
  });
});

describe('the page', () => {
  const app = read('app.js');
  test('builds elements itself, and only from the kinds it knows', () => {
    for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'DOMParser', 'createContextualFragment']) assert.ok(!read('text.js').includes(bad) && !app.includes(bad), bad);
    const spans = app.match(/function spansEl[\s\S]*?\n}\n/)?.[0] ?? '';
    assert.match(spans, /href: s\.href, title: s\.href, target: '_blank', rel: 'noopener noreferrer'/);
    assert.ok(!/h\('img'|<img/.test(app), 'no picture');
  });
  test('answers and notes are drawn so; a prompt stays as typed', () => {
    assert.match(app, /h\('div', \{ class: 'bubble' \}, item\.text \?\? ''\)/);
    assert.match(app.match(/function buildReply[\s\S]*?\n}\n/)[0], /blocksEl\(item\.text\)/);
    assert.match(app.match(/function buildSystem[\s\S]*?\n}\n/)[0], /spansEl\(parseLine\(line\.note\)\)/);
  });
});
