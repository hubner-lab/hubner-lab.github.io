// node --test tests/site/feed.test.mjs   (the last group needs `pnpm build` first)
// The "Latest" list of new papers in three groups:
//   1. the library src/lib/feed.ts on small made-up cases, and its key function on the list of
//      examples it shares with scripts/publications.py;
//   2. the real data: the dates file against the list of papers;
//   3. the build: the home page shows what the library gives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { formatDay, isDay, latest, seenDay, seenKey } from '../../src/lib/feed.ts';
import { authorsText, foldLine, labMatcher, toPaper, visibleRecords } from '../../src/lib/publications.ts';
import { site } from '../../src/site.config.ts';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// ------------------------------------------------------------------------------ 1. the library

test('seenKey: the key that scripts/publications.py gives, on every example the two share', () => {
  const pairs = JSON.parse(readFileSync(here('../publications/fixtures/keys.json'), 'utf8'));
  assert.ok(pairs.length >= 5, 'tests/publications/fixtures/keys.json lost its examples');
  for (const [title, key] of pairs) assert.equal(seenKey(title), key, JSON.stringify(title));
});

test('isDay: a real day of the calendar, written as the dates file writes it', () => {
  for (const day of ['2026-10-25', '2024-02-29', '1999-12-31', '2026-01-01']) assert.ok(isDay(day), day);
  const not = [
    '2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '2026-04-31',
    '2026-1-5', '26-10-25', '2026/10/25', '2026-10-25T00:00:00Z', ' 2026-10-25', '2026-10-25\n',
    '', 'yesterday', null, undefined, 20261025, {}, true,
  ];
  for (const value of not) assert.ok(!isDay(value), JSON.stringify(value));
});

test('seenDay: the day of a paper that arrived as news, and nothing for any other', () => {
  const seen = { apaper: '2026-10-25', anoldone: null, broken: '2026-13-01', anumber: 20261025 };
  assert.equal(seenDay(seen, 'A Paper'), '2026-10-25');
  assert.equal(seenDay(seen, '  a paper! '), '2026-10-25', 'case, spaces and signs do not matter');
  assert.equal(seenDay(seen, 'An old one'), null, 'an entry of null: the paper was always there');
  assert.equal(seenDay(seen, 'Not in the file'), null, 'no entry');
  assert.equal(seenDay(seen, 'Broken'), null, 'an entry that is not a day');
  assert.equal(seenDay(seen, 'A number'), null, 'an entry that is not text');
  // a name that every object has is not an entry
  for (const title of ['constructor', 'Constructor', '__proto__', 'toString', '']) {
    assert.equal(seenDay(seen, title), null, JSON.stringify(title));
  }
  assert.equal(seenDay({}, 'A Paper'), null);
});

test('formatDay: the day as it is, whatever the time zone of the machine', () => {
  assert.equal(formatDay('2026-10-25'), '25 Oct 2026');
  assert.equal(formatDay('2026-04-08'), '8 Apr 2026');
  assert.equal(formatDay('2026-01-01'), '1 Jan 2026');
  assert.equal(formatDay('2026-12-31'), '31 Dec 2026');
  assert.equal(formatDay('2026-04-08', 'long'), '8 April 2026');
  assert.equal(formatDay('2026-12-31', 'long'), '31 December 2026');
  // September is "Sep" or "Sept", by the version of the date tables in Node
  assert.match(formatDay('2026-09-06'), /^6 Sept? 2026$/);
});

const isLab = labMatcher(['Lab Member']);
/** A paper as the pages hold it. */
const paper = (title, year, more = {}) =>
  toPaper({ year, title, authors: 'A One and Lab Member', venue: 'A Journal', url: `https://example.org/${seenKey(title)}`, citations: 0, ...more }, isLab);
const brief = (items) => items.map((i) => `${i.day ?? 'no day'} ${i.title}`);

test('latest: what a row holds', () => {
  const p = paper('  Autumn   paper ', 2025);
  assert.deepEqual(latest([p], { autumnpaper: '2026-01-10' }), [{ day: '2026-01-10', year: 2025, title: 'Autumn paper', key: 'autumnpaper', paper: p }]);
});

test('latest: the papers that arrived last, filled up with the newest that never were new', () => {
  const papers = [
    paper('Undated 2026 first', 2026), paper('Dated 2026', 2026), paper('Undated 2026 second', 2026),
    paper('Undated 2025', 2025), paper('Undated 2024', 2024), paper('Undated 2023', 2023),
  ];
  const seen = { dated2026: '2026-10-25', undated2026first: null };
  const rows = latest(papers, seen, 5);
  assert.deepEqual(brief(rows), [
    '2026-10-25 Dated 2026',
    'no day Undated 2026 first',
    'no day Undated 2026 second',
    'no day Undated 2025',
    'no day Undated 2024',
  ]);
  assert.equal(latest(papers, seen, 50).length, 6, 'fewer papers than rows: all of them');
  assert.deepEqual(latest(papers, seen, 0), []);
  assert.deepEqual(latest([], {}, 6), []);
});

test('latest: with arrivals enough, only those, the last of them; one day keeps the order of the list', () => {
  const papers = [paper('Undated', 2026), paper('P three', 2026), paper('P one', 2026), paper('P two', 2026), paper('P two b', 2026)];
  const seen = { pone: '2026-03-01', ptwo: '2026-02-01', ptwob: '2026-02-01', pthree: '2026-01-15' };
  assert.deepEqual(brief(latest(papers, seen, 3)), ['2026-03-01 P one', '2026-02-01 P two', '2026-02-01 P two b']);
});

test('latest: the rows are in the order of the year they show', () => {
  // A paper of 2026 that the bot lists in January 2027 arrived last and shows "2026": it stands
  // under the paper of 2027 and at the top of 2026.
  const papers = [paper('December paper', 2026), paper('Autumn paper', 2026), paper('Filler 2027', 2027), paper('Filler 2025', 2025)];
  const seen = { decemberpaper: '2027-01-10', autumnpaper: '2026-10-25' };
  assert.deepEqual(latest(papers, seen, 6).map((r) => `${r.year} ${r.title}`), [
    '2027 Filler 2027',
    '2026 December paper',
    '2026 Autumn paper',
    '2025 Filler 2025',
  ]);
});

test('latest: a title that the list holds twice is one row', () => {
  const papers = [paper('Twice listed', 2026), paper('TWICE  listed!', 2026, { venue: 'Another Journal' })];
  const rows = latest(papers, { twicelisted: '2026-06-01' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].paper.venue, 'A Journal', 'the first of the two');
});

// ------------------------------------------------------------------------------ 2. the real data

const records = JSON.parse(readFileSync(here('../../src/data/publications.json'), 'utf8'));
const seen = JSON.parse(readFileSync(here('../../src/data/publications-seen.json'), 'utf8'));
const teamDir = here('../../src/content/team/');
const teamNames = readdirSync(teamDir).filter((f) => f.endsWith('.md')).map((f) => {
  const name = /^name:\s*(.+?)\s*$/m.exec(readFileSync(path.join(teamDir, f), 'utf8'))?.[1];
  assert.ok(name, `${f} has no name`);
  return name.replace(/^(['"])(.*)\1$/, '$2');
});
// The pages show the papers of the list but those an admin hid in the Site tab of /members.
const decisions = JSON.parse(readFileSync(here('../../src/data/publications-decisions.json'), 'utf8'));
const papers = visibleRecords(records, decisions).map((r) => toPaper(r, labMatcher([...teamNames, ...site.labAuthors, ...site.pi.spellings])));

test('data: the dates file maps a key to a day or to null, and no day is in the future', () => {
  assert.ok(seen && typeof seen === 'object' && !Array.isArray(seen), 'publications-seen.json is not a map');
  const today = new Date().toISOString().slice(0, 10);
  for (const [key, day] of Object.entries(seen)) {
    assert.match(key, /^[a-z0-9]+$/, `"${key}" is not a key that seenKey gives`);
    assert.ok(day === null || isDay(day), `${key}: ${JSON.stringify(day)} is neither a day nor null`);
    assert.ok(day === null || day <= today, `${key}: ${day} is in the future`);
  }
});

test('data: every listed paper has an entry in the dates file', () => {
  // A paper without an entry would get the day of the next bot run as its date, and would be
  // news on that day. After new papers arrive from main: python3 scripts/backfill_seen.py
  const missing = records.filter((r) => !Object.hasOwn(seen, seenKey(r.title))).map((r) => r.title);
  assert.deepEqual(missing, [], 'no first-seen entry; run: python3 scripts/backfill_seen.py');
});

test('data: the papers that arrived are papers of the year they arrived in, or of the year before', (t) => {
  const dated = latest(papers, seen, papers.length).filter((i) => i.day);
  for (const item of dated) {
    const arrived = Number(item.day.slice(0, 4));
    assert.ok(item.year === arrived || item.year === arrived - 1, `"${item.title}": a paper of ${item.year} dated ${item.day}`);
  }
  t.diagnostic(`papers: ${papers.length} listed, ${dated.length} with a first-seen day (${dated.map((i) => i.day).join(', ') || 'none'})`);
});

// ------------------------------------------------------------------------------ 3. the build

const dist = here('../../dist/');
const built = (file) => {
  const full = path.join(dist, file);
  assert.ok(existsSync(full), `dist/${file} is missing: run \`pnpm build\` first`);
  return readFileSync(full, 'utf8');
};
const unescape = (s) =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unescape(m[1]) : undefined; };
const has = (tag, name) => new RegExp(`\\s${name}(?=[\\s=>])`).test(tag);
const hasClass = (tag, name) => (attr(tag, 'class') ?? '').split(/\s+/).includes(name);
const openTags = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))];
/** The whole element that starts with the opening tag `m` (a match of openTags), nested elements of the same name included. */
function element(html, m) {
  assert.ok(m, 'an element the test looks for is not in the page');
  const name = /^<([a-z0-9]+)/i.exec(m[0])[1];
  const re = new RegExp(`<(/?)${name}\\b[^>]*>`, 'g');
  re.lastIndex = m.index;
  let depth = 0, t;
  while ((t = re.exec(html))) {
    depth += t[1] ? -1 : 1;
    if (depth === 0) return html.slice(m.index, t.index + t[0].length);
  }
  assert.fail(`<${name}> is not closed`);
}
/** The text of a piece of markup, as a reader sees it. */
const text = (html) => unescape(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
/** The first element of `html` with this tag name and class. */
const byClass = (html, tag, name) => {
  const m = openTags(html, tag).find((t) => hasClass(t[0], name));
  return m ? element(html, m) : null;
};

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );

/** The rows of the list of papers in a built page. */
function rowsOf(html) {
  return openTags(html, 'li').filter((m) => has(m[0], 'data-feed-item')).map((m) => {
    const row = element(html, m);
    const link = openTags(row, 'a').find((t) => hasClass(t[0], 'to'));
    const title = byClass(row, 'p', 'title');
    assert.ok(title, 'a row has no title');
    return {
      day: attr(m[0], 'data-day') ?? null,
      when: text(byClass(row, 'span', 'when') ?? ''),
      // the words for a screen reader are not part of the title
      title: text(title.replace(/<span class="sr-only"[^>]*>[\s\S]*?<\/span>/g, '')),
      spoken: text(title),
      href: link ? attr(link[0], 'href') : null,
      target: link ? attr(link[0], 'target') ?? null : null,
      rel: link ? attr(link[0], 'rel') ?? '' : '',
      about: text(byClass(row, 'p', 'about') ?? ''),
      bold: [...(byClass(row, 'p', 'about') ?? '').matchAll(/<b\b[^>]*>([\s\S]*?)<\/b>/g)].map((b) => unescape(b[1])),
    };
  });
}

/** What a row must say about a paper: the first two authors, every lab member, then the venue. */
const aboutPaper = (p) => [authorsText(foldLine(p.authors.all, 2)), p.venue].filter(Boolean).join(' · ');

function checkRow(row, want, where) {
  const name = `${where}: "${want.title}"`;
  const p = want.paper;
  assert.equal(row.day, want.day, `${name}: data-day`);
  assert.equal(row.title, want.title, `${name}: title`);
  assert.equal(row.when, String(want.year), `${name}: the year`);
  assert.equal(row.href, p.link?.href ?? null, `${name}: the title leads to the paper`);
  if (p.link) {
    assert.equal(row.target, '_blank', `${name}: a paper opens in a new tab`);
    assert.match(row.rel, /\bnoopener\b/, `${name}: rel`);
    assert.equal(row.spoken, `${want.title} (opens in a new tab)`, `${name}: a screen reader is told about the new tab`);
  }
  assert.equal(row.about, aboutPaper(p), `${name}: authors and venue`);
  assert.deepEqual(row.bold, foldLine(p.authors.all, 2).shown.filter((a) => a.lab).map((a) => a.name), `${name}: lab members in bold`);
}

test('home: the "Latest" list is what the library gives', (t) => {
  const html = built('index.html');
  const want = latest(papers, seen, 6);
  const section = element(html, openTags(html, 'section').find((m) => has(m[0], 'data-latest')));
  const found = rowsOf(section);
  assert.equal(found.length, 6, 'the home page lists six rows');
  assert.equal(found.length, want.length);
  found.forEach((row, i) => checkRow(row, want[i], `home row ${i + 1}`));
  const years = found.map((r) => Number(r.when));
  assert.deepEqual(years, [...years].sort((a, b) => b - a), 'the years of the rows never rise down the list');
  const links = openTags(section, 'a').map((m) => attr(m[0], 'href'));
  assert.ok(links.includes('/publications/'), 'the "Latest" list has no link to /publications/');
  assert.equal(rowsOf(html).length, found.length, 'rows of papers are in the "Latest" section only');
  t.diagnostic(`home: ${found.filter((r) => r.day).length} papers that arrived, ${found.filter((r) => !r.day).length} that fill the list`);
});

test('the News section is gone: no page, no feed, no link to either', () => {
  assert.ok(!existsSync(path.join(dist, 'news')), 'dist/news is back');
  assert.ok(!existsSync(path.join(dist, 'rss.xml')), 'dist/rss.xml is back');
  const pages = walk(dist).filter((f) => f.endsWith('.html'));
  assert.ok(pages.length > 0, 'no page in the build');
  for (const f of pages) {
    const html = readFileSync(f, 'utf8');
    for (const tag of [...openTags(html, 'a'), ...openTags(html, 'link')]) {
      const href = attr(tag[0], 'href') ?? '';
      assert.ok(!href.startsWith('/news') && href !== '/rss.xml', `${path.relative(dist, f)} links to ${href}`);
    }
  }
});

test('names and titles are written as text', () => {
  for (const f of ['src/components/LatestRow.astro', 'src/pages/index.astro', 'src/pages/gallery.astro']) {
    assert.ok(!/set:html/.test(readFileSync(here(`../../${f}`), 'utf8')), `${f} writes a string as markup (set:html)`);
  }
});
