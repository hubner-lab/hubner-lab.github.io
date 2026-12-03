// node --test tests/site/richtext.test.mjs   (needs no build)
// The text of a news post typed in the members portal (src/lib/richtext.ts), in four groups:
//   1. what the parser knows: paragraphs, line breaks, lists, bold, italics, links;
//   2. which addresses a link may carry, and what happens to the others;
//   3. a hostile set: a script tag, a picture, a heading, a rule, quotes, odd line ends, marks
//      that never close and 20000 characters. Whatever is typed, the result holds only the node
//      kinds the parser names, every address is an allowed one, no character is lost, and the
//      parser answers at once;
//   4. the component that writes the nodes (src/components/ui/RichText.astro) names seven
//      elements and writes text as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBlocks, parseInline, safeHref } from '../../src/lib/richtext.ts';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ch = (code) => String.fromCharCode(code);

const t = (text) => ({ type: 'text', text });
const b = (...children) => ({ type: 'strong', children });
const i = (...children) => ({ type: 'em', children });
const a = (href, ...children) => ({ type: 'link', href, children });
const br = { type: 'break' };
const p = (...children) => ({ type: 'p', children });

// ------------------------------------------------------------------------------ 1. the parser

test('blocks: an empty line ends a paragraph, a new line inside one is a line break', () => {
  assert.deepEqual(parseBlocks(''), []);
  assert.deepEqual(parseBlocks('  \n\n \t \n'), []);
  assert.deepEqual(parseBlocks('One.'), [p(t('One.'))]);
  assert.deepEqual(parseBlocks('One.\n\nTwo.\n\n\n\nThree.'), [p(t('One.')), p(t('Two.')), p(t('Three.'))]);
  assert.deepEqual(parseBlocks('First line\nsecond line\n\nNext.'), [p(t('First line'), br, t('second line')), p(t('Next.'))]);
  assert.deepEqual(parseBlocks('  padded  \r\nwindows\rold mac'), [p(t('padded'), br, t('windows'), br, t('old mac'))]);
});

test('blocks: lists with "- " and with numbers', () => {
  assert.deepEqual(parseBlocks('- one\n- two\n- three'), [{ type: 'ul', items: [[t('one')], [t('two')], [t('three')]] }]);
  assert.deepEqual(parseBlocks('\u2022 one\n\u2022\ttwo'), [{ type: 'ul', items: [[t('one')], [t('two')]] }]);
  assert.deepEqual(parseBlocks('1. one\n2. two'), [{ type: 'ol', start: 1, items: [[t('one')], [t('two')]] }]);
  assert.deepEqual(parseBlocks('3) three\n4) four'), [{ type: 'ol', start: 3, items: [[t('three')], [t('four')]] }]);
  // a list right under a line of text, and text right under a list
  assert.deepEqual(parseBlocks('We need:\n- seeds\n- soil\nThat is all.'), [
    p(t('We need:')),
    { type: 'ul', items: [[t('seeds')], [t('soil')]] },
    p(t('That is all.')),
  ]);
  // an indented line goes on with the item above it
  assert.deepEqual(parseBlocks('- one\n  more of one\n- two'), [{ type: 'ul', items: [[t('one'), br, t('more of one')], [t('two')]] }]);
  // the two kinds of list do not mix
  assert.deepEqual(parseBlocks('- a\n1. b'), [{ type: 'ul', items: [[t('a')]] }, { type: 'ol', start: 1, items: [[t('b')]] }]);
  // an item holds marks
  assert.deepEqual(parseBlocks('- **bold** item'), [{ type: 'ul', items: [[b(t('bold')), t(' item')]] }]);
});

test('blocks: what only looks like a list is text', () => {
  assert.deepEqual(parseBlocks('-'), [p(t('-'))]);
  assert.deepEqual(parseBlocks('-no space'), [p(t('-no space'))]);
  assert.deepEqual(parseBlocks('2026. A year, not a list.'), [p(t('2026. A year, not a list.'))]);
  assert.deepEqual(parseBlocks('1.5 kg of seed'), [p(t('1.5 kg of seed'))]);
  assert.deepEqual(parseBlocks('\u2014 a dash, not a list'), [p(t('\u2014 a dash, not a list'))]);
});

test('inline: bold, italics, and both', () => {
  assert.deepEqual(parseInline('plain'), [t('plain')]);
  assert.deepEqual(parseInline('a **bold** word'), [t('a '), b(t('bold')), t(' word')]);
  assert.deepEqual(parseInline('wild *Hordeum spontaneum* barley'), [t('wild '), i(t('Hordeum spontaneum')), t(' barley')]);
  assert.deepEqual(parseInline('*a* and *b*'), [i(t('a')), t(' and '), i(t('b'))]);
  assert.deepEqual(parseInline('**a** and **b**'), [b(t('a')), t(' and '), b(t('b'))]);
  assert.deepEqual(parseInline('**bold with *italics* inside**'), [b(t('bold with '), i(t('italics')), t(' inside'))]);
  assert.deepEqual(parseInline('*italics with **bold** inside*'), [i(t('italics with '), b(t('bold')), t(' inside'))]);
  assert.deepEqual(parseInline('**a *b***'), [b(t('a '), i(t('b')))]);
  assert.deepEqual(parseInline('*a **b***'), [i(t('a '), b(t('b')))]);
  assert.deepEqual(parseInline('***both***'), [b(i(t('both')))]);
  assert.deepEqual(parseInline('**bold**, then a comma'), [b(t('bold')), t(', then a comma')]);
});

test('inline: a mark that does not close, or stands alone, is the characters that were typed', () => {
  for (const s of ['2 * 3 * 4', 'a * b', '*', '**', '***', '****', '*****x*****', '*never closed', '**never closed', 'closed never*', 'a ** b ** c', '* a*', '** a**', '*a *', '**a **']) {
    assert.deepEqual(parseInline(s), [t(s)], JSON.stringify(s));
  }
  // the one that closes is taken, the rest stays
  assert.deepEqual(parseInline('*a* *b'), [i(t('a')), t(' *b')]);
  assert.deepEqual(parseInline('**a** **b'), [b(t('a')), t(' **b')]);
});

test('inline: a backslash writes the character itself', () => {
  assert.deepEqual(parseInline('\\*not italics\\*'), [t('*not italics*')]);
  assert.deepEqual(parseInline('\\[words\\](/team/)'), [t('[words](/team/)')]);
  assert.deepEqual(parseInline('a \\\\ b'), [t('a \\ b')]);
  assert.deepEqual(parseInline('*5 \\* 3*'), [i(t('5 * 3'))]);
  // before any other character a backslash is a backslash
  assert.deepEqual(parseInline('C:\\data\\new'), [t('C:\\data\\new')]);
  // a character of the range the parser hides escapes in comes out as it went in
  assert.deepEqual(parseInline(`a${ch(0xe001)}b`), [t('a*b')]);
});

test('inline: links', () => {
  assert.deepEqual(parseInline('See [the team](/team/).'), [t('See '), a('/team/', t('the team')), t('.')]);
  assert.deepEqual(parseInline('[paper](https://doi.org/10.1000/xyz)'), [a('https://doi.org/10.1000/xyz', t('paper'))]);
  assert.deepEqual(parseInline('[write](mailto:lab@example.org)'), [a('mailto:lab@example.org', t('write'))]);
  assert.deepEqual(parseInline('[*Hordeum* page](/research/)'), [a('/research/', i(t('Hordeum')), t(' page'))]);
  assert.deepEqual(parseInline('**[bold link](/news/)**'), [b(a('/news/', t('bold link')))]);
  // brackets inside an address
  assert.deepEqual(parseInline('[barley](https://en.wikipedia.org/wiki/Barley_(plant)) grows'), [
    a('https://en.wikipedia.org/wiki/Barley_(plant)', t('barley')), t(' grows'),
  ]);
  // a link inside the words of a link is not a link
  assert.deepEqual(parseInline('[a https://example.org b](/team/)'), [a('/team/', t('a https://example.org b'))]);
});

test('inline: a bare address is a link, and the full stop after it is not part of it', () => {
  assert.deepEqual(parseInline('Read https://example.org/a.'), [t('Read '), a('https://example.org/a', t('https://example.org/a')), t('.')]);
  assert.deepEqual(parseInline('(see https://example.org/a)'), [t('(see '), a('https://example.org/a', t('https://example.org/a')), t(')')]);
  assert.deepEqual(parseInline('https://en.wikipedia.org/wiki/Barley_(plant), yes'), [
    a('https://en.wikipedia.org/wiki/Barley_(plant)', t('https://en.wikipedia.org/wiki/Barley_(plant)')), t(', yes'),
  ]);
  assert.deepEqual(parseInline('*https://example.org/a*'), [i(a('https://example.org/a', t('https://example.org/a')))]);
  // not at the start of a word, or not an address
  assert.deepEqual(parseInline('xhttps://example.org'), [t('xhttps://example.org')]);
  assert.deepEqual(parseInline('https:// nothing'), [t('https:// nothing')]);
  assert.deepEqual(parseInline('http and https are protocols'), [t('http and https are protocols')]);
});

// ------------------------------------------------------------------------------ 2. addresses

test('safeHref: a path of the site, mailto, http and https are allowed', () => {
  assert.equal(safeHref('/'), '/');
  assert.equal(safeHref('/team/#pi'), '/team/#pi');
  assert.equal(safeHref('/news/2026-04-08-site-launch/'), '/news/2026-04-08-site-launch/');
  assert.equal(safeHref('mailto:lab@example.org'), 'mailto:lab@example.org');
  assert.equal(safeHref('https://example.org/a?b=1&c=2#d'), 'https://example.org/a?b=1&c=2#d');
  assert.equal(safeHref('http://example.org/'), 'http://example.org/');
  assert.equal(safeHref('HTTPS://Example.ORG'), 'https://example.org/');
});

const REFUSED = [
  '', ' ', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', ' javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'ftp://example.org/',
  '//evil.example', '/\\evil.example', '\\\\evil.example', 'evil.example', 'www.example.org', './picture.png', '../up',
  'picture.png', '#top', '?q=1', 'https://', 'https://user@example.org/', 'https://user:pw@example.org/',
  'https://example.org/a b', 'https://example.org/"onmouseover="x', 'https://example.org/<script>', 'https://example.org/`',
  'mailto:', 'mailto:someone', 'mailto:a@b.org?subject=x', 'mailto:a@b.org,c@d.org', `/a${ch(0x2028)}b`, `/a${ch(0)}b`,
  `https://example.org/${'a'.repeat(2000)}`,
];

test('safeHref: everything else is refused', () => {
  for (const raw of REFUSED) assert.equal(safeHref(raw), null, JSON.stringify(raw.slice(0, 60)));
});

test('inline: a refused address leaves the characters as they were typed', () => {
  for (const raw of REFUSED.filter((r) => r !== '' && !/\s/.test(r) && !/[()[\]\\*]/.test(r) && !/^https?:/i.test(r))) {
    const typed = `[click](${raw})`;
    assert.deepEqual(parseInline(typed), [t(typed)], JSON.stringify(raw.slice(0, 60)));
  }
  assert.deepEqual(parseInline('[click](javascript:alert(1))'), [t('[click](javascript:alert(1))')]);
  assert.deepEqual(parseInline('[](/team/)'), [t('[](/team/)')]);
  assert.deepEqual(parseInline('[ ](/team/)'), [t('[ ](/team/)')]);
  assert.deepEqual(parseInline('[words] (/team/)'), [t('[words] (/team/)')]);
  assert.deepEqual(parseInline('[words](/team/ "title")'), [t('[words](/team/ "title")')]);
});

// ------------------------------------------------------------------------------ 3. the hostile set

const KINDS = new Set(['text', 'break', 'strong', 'em', 'link']);

/** Every node of a line, the nodes inside nodes included. Fails on a kind the parser does not name. */
function walk(nodes, depth = 0) {
  assert.ok(depth <= 4, 'nodes nested deeper than bold, italics and a link allow');
  return nodes.flatMap((node) => {
    assert.ok(KINDS.has(node.type), `unknown kind of node: ${node.type}`);
    assert.deepEqual(Object.keys(node).sort(), { text: ['text', 'type'], break: ['type'], link: ['children', 'href', 'type'] }[node.type] ?? ['children', 'type']);
    if (node.type === 'text') assert.equal(typeof node.text, 'string');
    if (node.type === 'link') assert.equal(safeHref(node.href), node.href, `a link carries a refused address: ${node.href.slice(0, 60)}`);
    return 'children' in node ? [node, ...walk(node.children, depth + 1)] : [node];
  });
}

/** Every node of a text. */
function nodesOf(text) {
  return parseBlocks(text).flatMap((block) => {
    assert.ok(['p', 'ul', 'ol'].includes(block.type), `unknown kind of block: ${block.type}`);
    return block.type === 'p' ? walk(block.children) : block.items.flatMap((item) => walk(item));
  });
}

const textOf = (text) => nodesOf(text).filter((n) => n.type === 'text').map((n) => n.text).join('');

const HOSTILE = {
  'a script tag': '<script>alert(1)</script>',
  'a script tag in bold': '**<script>alert(1)</script>**',
  'an event handler': '<img src=x onerror=alert(1)>',
  'a picture': '![a picture](https://example.org/picture.png)',
  'a picture of the repository': '![a picture](./picture.png)',
  'a heading': '# A heading',
  'a second heading': 'Title\n=====',
  'a rule': '---',
  'front matter': '---\ntitle: other\nslug: other\n---',
  'a quote': '> quoted',
  'code': '```js\nalert(1)\n```',
  'a table': '| a | b |\n|---|---|\n| 1 | 2 |',
  'an html comment': '<!-- comment -->',
  'an entity': '&lt;script&gt; &amp; &#60;',
  'quotes': `"double" 'single' \`back\` and a \\ backslash`,
  'a link with a script': '[click](javascript:alert(1))',
  'a link with a quote': '[click](https://example.org/"onclick="alert(1))',
  'an astro expression': '{Astro.props} {`${1}`} <Fragment set:html="x" />',
  'a yaml hazard': 'key: value # comment\n- [ ] task: "x"',
  'null and friends': 'null\n\ntrue\n\n~\n\n0x10',
};

test('hostile: markup stays text, and no character is lost', () => {
  for (const [name, typed] of Object.entries(HOSTILE)) {
    const nodes = nodesOf(typed);
    assert.ok(nodes.length > 0, name);
    // What comes out as text is what went in. Three cases hold a mark the parser knows, and
    // only that mark is gone: the stars of a bold, the dash of a list item, and the address of
    // a link, which is carried by the link.
    const marks = { 'a script tag in bold': /\*\*/g, 'a yaml hazard': /^- /gm, 'a picture': /\[|\]\(.*\)/g }[name];
    const want = marks ? typed.replace(marks, '') : typed;
    assert.equal(textOf(typed).replace(/\s+/g, ''), want.replace(/\s+/g, ''), name);
  }
  assert.deepEqual(parseBlocks('<script>alert(1)</script>'), [p(t('<script>alert(1)</script>'))]);
  assert.deepEqual(parseBlocks('# A heading'), [p(t('# A heading'))]);
  assert.deepEqual(parseBlocks('---'), [p(t('---'))]);
  assert.deepEqual(parseBlocks('![a picture](./picture.png)'), [p(t('![a picture](./picture.png)'))]);
  // a picture with a full address is a link to it, never a picture
  assert.deepEqual(parseBlocks('![a picture](https://example.org/picture.png)'), [p(t('!'), a('https://example.org/picture.png', t('a picture')))]);
});

test('hostile: the line ends U+2028, U+2029 and U+0085 are line breaks', () => {
  for (const code of [0x2028, 0x2029, 0x85]) {
    assert.deepEqual(parseBlocks(`one${ch(code)}two`), [p(t('one'), br, t('two'))], `U+${code.toString(16)}`);
    assert.deepEqual(parseBlocks(`one${ch(code)}${ch(code)}two`), [p(t('one')), p(t('two'))], `U+${code.toString(16)} twice`);
  }
});

test('hostile: 20000 characters of anything are read at once', () => {
  const N = 20000;
  const fill = (unit) => unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
  const cases = {
    'plain text': fill('word '),
    'one long word': fill('a'),
    'stars': fill('*'),
    'stars and spaces': fill('* '),
    'marks that never close': fill('*a '),
    'bold marks that never close': fill('**a '),
    'marks that all close': fill('*a* '),
    'marks that close at the very end': `${fill('*a ').slice(0, N - 2)}b*`,
    'triple stars': fill('***a '),
    'opening brackets': fill('['),
    'closing brackets': fill(']'),
    'labels without an address': fill('[a]'),
    'labels with a refused address': fill('[a](x)'),
    'links': fill('[a](/b/) '),
    'unclosed addresses': fill('[a](/b'),
    'round brackets': fill('[a]('.padEnd(40, '(')),
    'bare addresses': fill('https://example.org/a '),
    'one endless address': `https://example.org/${fill('a')}`.slice(0, N),
    'backslashes': fill('\\'),
    'escaped stars': fill('\\*'),
    'empty lines': fill('\n'),
    'list items': fill('- a\n'),
    'numbered items': fill('1. a\n'),
    'short lines': fill('a\n'),
    'script tags': fill('<script>alert(1)</script>'),
    'line separators': fill(`a${ch(0x2028)}`),
  };
  for (const [name, typed] of Object.entries(cases)) {
    assert.equal(typed.length, N, name);
    const started = performance.now();
    const nodes = nodesOf(typed);
    const took = performance.now() - started;
    assert.ok(took < 1500, `${name}: ${Math.round(took)} ms`);
    assert.ok(nodes.every((n) => KINDS.has(n.type)), name);
  }
});

// ------------------------------------------------------------------------------ 4. the component

test('RichText.astro names seven elements and writes text as text', () => {
  const source = readFileSync(here('../../src/components/ui/RichText.astro'), 'utf8');
  const template = source.slice(source.indexOf('---', 3) + 3);
  const elements = new Set([...template.matchAll(/<([A-Za-z][\w.]*)/g)].map((m) => m[1]));
  assert.deepEqual([...elements].sort(), ['Astro.self', 'a', 'br', 'em', 'li', 'ol', 'p', 'strong', 'ul']);
  assert.ok(!/set:html|set:text|Fragment/.test(source), 'RichText.astro writes a string as markup');
  // the only attributes are the address of a link and the first number of a list
  const attrs = new Set([...template.matchAll(/\s([a-z:]+)=\{/g)].map((m) => m[1]));
  assert.deepEqual([...attrs].sort(), ['href', 'inline', 'start']);
  // no line break inside the template: white space of the file would get into a sentence
  assert.equal(template.trim().split('\n').length, 1, 'the template of RichText.astro is more than one line');
});
