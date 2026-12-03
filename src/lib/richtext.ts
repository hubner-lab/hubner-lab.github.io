// The text of a news post that was typed in the members portal, read into a tree of plain nodes.
// It is not Markdown and never becomes markup by itself: a page maps the nodes to elements
// (src/components/ui/RichText.astro) and writes every piece of text as text. So nothing typed in
// the form can put a tag, a script or a picture into a page, and no text can stop the build:
// what the parser does not know stays the characters that were typed.
//
// What it knows:
//   - a paragraph: lines up to an empty line; a new line inside it is a line break
//   - a list: lines that start with "- " (or "• "), or with "1. ", "2. " …; a line indented by two
//     spaces or more goes on with the item above it
//   - **bold**, *italics*, and both inside each other
//   - [words](address) and a bare https:// address; an address is https:, http:, mailto: or a
//     path of this site ("/team/"). Any other address leaves the characters as they were typed
//   - a backslash before * [ ] ( ) \ writes that character itself
// Pure functions, no import: the tests load this file in plain Node (tests/site/richtext.test.mjs),
// and the form of the members portal shows its preview with the same parser.
// Comments in src/ say "italics", never the bare name of the utility: Tailwind reads this folder
// and adds a rule to the stylesheet for every utility name it meets, in a comment too.

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'break' }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export type Block =
  | { type: 'p'; children: Inline[] }
  | { type: 'ul'; items: Inline[][] }
  /** `start` is the number the first line carried. */
  | { type: 'ol'; start: number; items: Inline[][] };

// ---------------------------------------------------------------------------------- addresses

const SITE_PATH = /^\/(?!\/)/;
const MAILTO = /^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const WEB = /^https?:\/\//i;
// White space, a control character, a backslash (a browser reads "/\host" as "//host"), and the
// characters that end an attribute or a tag.
const NEVER = /[\s\\<>"`\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const HREF_MAX = 2000;

/**
 * The address a link may carry, or null. Allowed: a path of this site, a mailto: address, and an
 * http(s) address with a host and without a user name. Everything else (javascript:, data:,
 * "//host", a relative file) is refused, and the caller then writes the characters as text.
 */
export function safeHref(raw: string): string | null {
  if (raw.length === 0 || raw.length > HREF_MAX || NEVER.test(raw)) return null;
  if (SITE_PATH.test(raw)) return raw;
  if (MAILTO.test(raw)) return raw;
  if (!WEB.test(raw)) return null;
  try {
    const url = new URL(raw);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && url.hostname !== '' && url.username === '' && url.password === '' ? url.href : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------- inline

// A character written after a backslash is kept out of the parser's sight as a private-use
// character and comes back when a piece of text is written.
const ESCAPABLE = '\\*[]()';
const HIDE_FROM = 0xe000;
const hide = (s: string) =>
  s.replace(/\\([\\*[\]()])/g, (_, ch: string) => String.fromCharCode(HIDE_FROM + ESCAPABLE.indexOf(ch)));
const show = (s: string) =>
  s.replace(/[\ue000-\ue005]/g, (ch) => ESCAPABLE[ch.charCodeAt(0) - HIDE_FROM]);

interface Allow {
  strong: boolean;
  em: boolean;
  link: boolean;
}

const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);

/** The length of the run of stars that starts at `i`. */
function starRun(src: string, i: number): number {
  let n = 0;
  while (src[i + n] === '*') n += 1;
  return n;
}

/**
 * Where the mark opened by `want` stars (1 = italics, 2 = bold, 3 = both) closes: the index of
 * the first star of the closing mark, searched from `from`. -1 when it never closes. A closing
 * run may be one star longer than a bold mark or two longer than a mark of italics: the stars
 * before the mark then belong to the text inside (`**a *b***`).
 */
function closing(src: string, from: number, want: number): number {
  let i = src.indexOf('*', from);
  while (i !== -1) {
    const n = starRun(src, i);
    const fits = want === 3 ? n === 3 : want === 2 ? n === 2 || n === 3 : n === 1 || n === 3;
    if (fits && !isSpace(src[i - 1])) return i + n - want;
    i = src.indexOf('*', i + n);
  }
  return -1;
}

/** The end of an address that starts at `from` inside "(…)": the index of its closing bracket. */
function closingBracket(src: string, from: number): number {
  let depth = 0;
  for (let i = from; i < src.length && i - from <= HREF_MAX; i += 1) {
    const ch = src[i];
    if (isSpace(ch)) return -1;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

const BARE = /^https?:\/\/[^\s<>"`]+/i;

function inline(src: string, allow: Allow): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ type: 'text', text: show(text) });
    text = '';
  };
  // Once a search found no closing mark, no later search of the same kind will.
  const never = [false, false, false, false];
  let noLabelEnd = false;

  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    if (ch === '*') {
      const n = starRun(src, i);
      const kinds = n === 1 ? allow.em : n === 2 ? allow.strong : n === 3 && allow.em && allow.strong;
      if (kinds && !never[n] && !isSpace(src[i + n])) {
        const end = closing(src, i + n + 1, n);
        if (end === -1) never[n] = true;
        else {
          flush();
          const inner = src.slice(i + n, end);
          if (n === 1) out.push({ type: 'em', children: inline(inner, { ...allow, em: false }) });
          else if (n === 2) out.push({ type: 'strong', children: inline(inner, { ...allow, strong: false }) });
          else out.push({ type: 'strong', children: [{ type: 'em', children: inline(inner, { ...allow, strong: false, em: false }) }] });
          i = end + n;
          continue;
        }
      }
      text += src.slice(i, i + n);
      i += n;
      continue;
    }

    if (ch === '[' && allow.link && !noLabelEnd) {
      const labelEnd = src.indexOf(']', i + 1);
      if (labelEnd === -1) noLabelEnd = true;
      else if (src[labelEnd + 1] === '(' && src.lastIndexOf('[', labelEnd) === i) {
        const hrefEnd = closingBracket(src, labelEnd + 2);
        const href = hrefEnd === -1 ? null : safeHref(show(src.slice(labelEnd + 2, hrefEnd)));
        const label = src.slice(i + 1, labelEnd).trim();
        if (href !== null && label !== '') {
          flush();
          out.push({ type: 'link', href, children: inline(label, { ...allow, link: false }) });
          i = hrefEnd + 1;
          continue;
        }
      }
    }

    // A bare address, at the start of a word.
    if ((ch === 'h' || ch === 'H') && allow.link && (i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1]))) {
      const found = BARE.exec(src.slice(i, i + HREF_MAX));
      if (found) {
        // The full stop or the bracket after an address is the sentence's, not the address's.
        let raw = found[0].replace(/[.,;:!?'*\]]+$/, '');
        while (raw.endsWith(')') && raw.split('(').length < raw.split(')').length) raw = raw.slice(0, -1).replace(/[.,;:!?'*\]]+$/, '');
        const href = safeHref(show(raw));
        if (href !== null) {
          flush();
          out.push({ type: 'link', href, children: [{ type: 'text', text: show(raw) }] });
          i += raw.length;
          continue;
        }
      }
    }

    text += ch;
    i += 1;
  }
  flush();
  return out;
}

/** One line of text as nodes: bold, italics, links, and the rest as text. */
export function parseInline(line: string): Inline[] {
  return inline(hide(line), { strong: true, em: true, link: true });
}

/** Several lines of one paragraph or one list item: a line break between them. */
function lines(parts: string[]): Inline[] {
  return parts.flatMap((part, k) => (k === 0 ? parseInline(part) : [{ type: 'break' } as Inline, ...parseInline(part)]));
}

// ---------------------------------------------------------------------------------- blocks

const BULLET = /^[-•]\s+(\S.*)$/u;
const NUMBER = /^(\d{1,3})[.)]\s+(\S.*)$/u;

/** The text of a post as paragraphs and lists. An empty text gives no block. */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] | null = null;
  let list: { type: 'ul' | 'ol'; start: number; items: string[][] } | null = null;

  const close = () => {
    if (para) blocks.push({ type: 'p', children: lines(para) });
    if (list) {
      const items = list.items.map(lines);
      blocks.push(list.type === 'ul' ? { type: 'ul', items } : { type: 'ol', start: list.start, items });
    }
    para = null;
    list = null;
  };

  for (const raw of text.replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '') {
      close();
      continue;
    }
    const bullet = BULLET.exec(line);
    const number = bullet ? null : NUMBER.exec(line);
    if (bullet || number) {
      const type = bullet ? 'ul' : 'ol';
      if (!list || list.type !== type) {
        close();
        list = { type, start: number ? Number(number[1]) : 1, items: [] };
      }
      list.items.push([bullet ? bullet[1] : number![2]]);
    } else if (list && /^(\s{2,}|\t)/.test(raw)) {
      list.items[list.items.length - 1].push(line);
    } else {
      if (list) close();
      (para ??= []).push(line);
    }
  }
  close();
  return blocks;
}

// ---------------------------------------------------------------------------------- names in italics

/** A run of a page text. `latin`: the run is the Latin name of a species, which a page sets in italics. */
export interface Piece {
  text: string;
  latin: boolean;
}

/**
 * A text of the home or the Research page as runs, with every one of `names` in italics
 * wherever it stands. A star around a name (*Hordeum spontaneum*) is how a text marks one; the
 * stars are dropped. The names are those of all the texts together (italicNames() in
 * sitecontent.ts), so a name that is in italics in one place is in italics in every place.
 * A page writes a run that is a Latin name as <i> and the rest as text.
 */
export function pieces(text: string, names: Iterable<string>): Piece[] {
  const plain = text.replace(/\*([^*]+)\*/g, '$1');
  // The longest name first, so that a name inside a longer one does not cut it.
  const wanted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  const out: Piece[] = [];
  let rest = plain;
  while (rest !== '') {
    let at = -1;
    let found = '';
    for (const name of wanted) {
      const i = rest.indexOf(name);
      if (i !== -1 && (at === -1 || i < at)) {
        at = i;
        found = name;
      }
    }
    if (at === -1) break;
    if (at > 0) out.push({ text: rest.slice(0, at), latin: false });
    out.push({ text: found, latin: true });
    rest = rest.slice(at + found.length);
  }
  if (rest !== '') out.push({ text: rest, latin: false });
  return out;
}
