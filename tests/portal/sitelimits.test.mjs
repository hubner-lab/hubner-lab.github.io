// node --test tests/portal/sitelimits.test.mjs   (needs no build)
// A news post is checked in three places: the form of the Site tab (src/members/siteLimits.ts),
// the security rules (firebase/firestore.rules) and the sync job (scripts/sync_news.py), which
// has the last word. This file holds the three together:
//   1. the numbers and the patterns are the same in the three files;
//   2. the form agrees with the job on every document of tests/shared/news-documents.json, the
//      list tests/sync/test_news_sync.py runs through the job itself;
//   3. what the form stores, the messages of its checks, the address of a new post, and the
//      state the list shows;
//   4. the answers about publications: the same three copies (the job is scripts/sync_pubs.py)
//      and the list tests/shared/decision-documents.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DECISION_KINDS, DECISION_REF_MAX, DECISION_TITLE_MAX, decisionId, decisionLabel, findTerms, hideRef, isDecisionRef, parseDoi, refusedDecision,
  isNewsDay, isNewsSlug, NEWS_KEYS, NEWS_MAX, NEWS_SLUG_MAX, NEWS_STATE_LABEL, NEWS_YEARS, newsContent, newsSlug, newsState,
  normalizeBody, normalizeTags, refusedNews, tidy, validateNews,
} from '../../src/members/siteLimits.ts';

import { searchTerms } from '../../src/lib/publications.ts';
import { FACTS_KEYS, FACTS_MAX, NAV_COUNT, TEXTS_KEYS, TEXTS_MAX } from '../../src/lib/sitecontent.ts';

const source = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const ch = (code) => String.fromCharCode(code);

// ------------------------------------------------------------------------------ 1. three copies

test('the limits of a news post are the same in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_news.py');

  // The rules: validNews(d, minBody).
  const inRules = /function validNews\(d, minBody\) \{\s*return line\(d\.title, 1, (\d+)\) && isDay\(d\.date\) && line\(d\.summary, 0, (\d+)\)\s*&& line\(d\.tags, 0, (\d+)\) && str\(d\.body, minBody, (\d+)\);/.exec(rules);
  assert.ok(inRules, 'firestore.rules: validNews is not written as this test expects');
  assert.deepEqual(inRules.slice(1).map(Number), [NEWS_MAX.title, NEWS_MAX.summary, NEWS_MAX.tags, NEWS_MAX.body]);
  // a published post needs a text, a draft does not
  assert.match(rules, /validNews\(d, 0\)/);
  assert.match(rules, /validNews\(d, 1\)/);

  // The sync job.
  const lines = /^LINE_LIMITS = \{"title": \(1, (\d+)\), "summary": \(0, (\d+)\), "tags": \(0, (\d+)\)\}$/m.exec(sync);
  const body = /^BODY_LIMITS = \(1, (\d+)\)$/m.exec(sync);
  assert.ok(lines && body, 'sync_news.py: LINE_LIMITS or BODY_LIMITS is not written as this test expects');
  assert.deepEqual([...lines.slice(1), body[1]].map(Number), [NEWS_MAX.title, NEWS_MAX.summary, NEWS_MAX.tags, NEWS_MAX.body]);
  const years = /^YEAR_MIN, YEAR_MAX = (\d+), (\d+)$/m.exec(sync);
  assert.ok(years, 'sync_news.py has no YEAR_MIN, YEAR_MAX');
  assert.deepEqual(years.slice(1).map(Number), [...NEWS_YEARS]);

  // The five fields, in the same order.
  const keysInRules = /function newsKeys\(\) \{ return \[([^\]]+)\]; \}/.exec(rules);
  assert.ok(keysInRules, 'firestore.rules has no newsKeys()');
  assert.deepEqual(keysInRules[1].split(',').map((s) => s.trim().replace(/'/g, '')), [...NEWS_KEYS]);
});

test('the address of a post has one pattern and one length in the three files', () => {
  const pattern = '^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*$';
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_news.py');
  const form = source('src/members/siteLimits.ts');
  assert.ok(rules.includes(`v.size() <= ${NEWS_SLUG_MAX}\n        && v.matches('${pattern}')`), 'firestore.rules: isNewsSlug differs');
  assert.ok(sync.includes(`NEWS_SLUG_RE = re.compile(r"${pattern}")`), 'sync_news.py: NEWS_SLUG_RE differs');
  assert.ok(sync.includes(`NEWS_SLUG_MAX = ${NEWS_SLUG_MAX}`), 'sync_news.py: NEWS_SLUG_MAX differs');
  assert.ok(form.includes(`const NEWS_SLUG_RE = /${pattern}/;`), 'siteLimits.ts: NEWS_SLUG_RE differs');

  assert.ok(isNewsSlug('2026-04-08-site-launch'));
  assert.ok(isNewsSlug(`2026-04-08-${'a'.repeat(69)}`));
  for (const bad of ['site-launch', '2026-04-08', '2026-04-08-', '2026-04-08-Site', '2026-04-08-a--b', '../2026-04-08-a', `2026-04-08-${'a'.repeat(70)}`, '', 7, null]) {
    assert.ok(!isNewsSlug(bad), JSON.stringify(bad));
  }
});

test('the limits of the shared facts are the same in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_site.py');
  const form = source('src/lib/sitecontent.ts');

  // The sync job holds the numbers under the same names.
  const block = /^FACTS_MAX = \{([^}]+)\}$/m.exec(sync);
  assert.ok(block, 'sync_site.py has no FACTS_MAX');
  const inSync = Object.fromEntries([...block[1].matchAll(/"(\w+)": (\d+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(inSync, { ...FACTS_MAX });
  assert.ok(sync.includes(`NAV_COUNT = ${NAV_COUNT}`), 'sync_site.py: NAV_COUNT differs');
  const keysInSync = /^FACTS_KEYS = \(([^)]+)\)$/m.exec(sync);
  assert.deepEqual([...keysInSync[1].matchAll(/"(\w+)"/g)].map((m) => m[1]), [...FACTS_KEYS]);

  // The rules hold a line by a pattern that carries its length.
  const start = rules.indexOf('function validFacts(d)');
  const body = rules.slice(start, rules.indexOf('function textsKeys()'));
  const lineOf = (key) => new RegExp(`one\\(d\\.${key}, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,(\\d+)\\}'\\)`).exec(body);
  for (const key of ['name', 'title', 'description', 'piName', 'piTitle', 'city', 'joinTitle', 'joinText']) {
    const found = lineOf(key);
    assert.ok(found, `firestore.rules: validFacts does not hold ${key} as this test expects`);
    assert.equal(Number(found[1]), FACTS_MAX[key], key);
  }
  assert.ok(body.includes(`d.nav.size() == ${NAV_COUNT}`), 'firestore.rules: the number of menu labels differs');
  assert.equal((body.match(new RegExp(`oneAt\\(d\\.nav, \\d, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,${FACTS_MAX.navLabel}\\}'\\)`, 'g')) ?? []).length, NAV_COUNT, 'firestore.rules: the menu labels');
  assert.ok(body.includes(`d.address.size() >= 1 && d.address.size() <= ${FACTS_MAX.addressLines}`), 'firestore.rules: the number of address lines differs');
  assert.equal((body.match(new RegExp(`oneAt\\(d\\.address, \\d, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,${FACTS_MAX.addressLine}\\}'\\)`, 'g')) ?? []).length, FACTS_MAX.addressLines, 'firestore.rules: the address lines');
  assert.ok(body.includes(`d.affiliations.size() >= 1 && d.affiliations.size() <= ${FACTS_MAX.affiliations}`), 'firestore.rules: the number of institutes differs');
  assert.ok(body.includes(`d.funders.size() <= ${FACTS_MAX.funders}`), 'firestore.rules: the number of funders differs');
  assert.ok(body.includes(`d.labAuthors.size() <= ${FACTS_MAX.labAuthorsLine}`), 'firestore.rules: the length of the lab authors line differs');
  const keysInRules = /function factsKeys\(\) \{\s*return \[([^\]]+)\];/.exec(rules);
  assert.deepEqual(keysInRules[1].split(',').map((k) => k.trim().replace(/'/g, '')), [...FACTS_KEYS, 'v', 'rev', 'updatedAt']);

  // The email and the link of an institute: one pattern each, in the form and in the job.
  const email = '[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,50}[.][A-Za-z]{2,10}';
  assert.ok(form.includes(`const EMAIL_RE = /^${email}$/;`), 'sitecontent.ts: EMAIL_RE differs');
  assert.ok(sync.includes(`EMAIL_RE = re.compile(r"^${email}$")`), 'sync_site.py: EMAIL_RE differs');
  assert.ok(body.includes(`one(d.piEmail, '${email}')`), 'firestore.rules: the email pattern differs');
  const inForm = /^const ORG_URL_RE = \/(.+)\/;$/m.exec(form);
  const inJob = /^ORG_URL_RE = re\.compile\(r\"\"\"(.+)\"\"\"\)$/m.exec(sync);
  assert.ok(inForm && inJob, 'ORG_URL_RE is not written as this test expects');
  assert.equal(inForm[1], inJob[1], 'the pattern of a link differs between sitecontent.ts and sync_site.py');
});

test('the limits of the page texts are the same in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_site.py');
  const form = source('src/lib/sitecontent.ts');

  const block = /^TEXTS_MAX = \{([^}]+)\}$/m.exec(sync);
  assert.ok(block, 'sync_site.py has no TEXTS_MAX');
  assert.deepEqual(Object.fromEntries([...block[1].matchAll(/"(\w+)": (\d+)/g)].map((m) => [m[1], Number(m[2])])), { ...TEXTS_MAX });
  const keysInSync = /^TEXTS_KEYS = \(([^)]+)\)$/m.exec(sync);
  assert.deepEqual([...keysInSync[1].matchAll(/"(\w+)"/g)].map((m) => m[1]), [...TEXTS_KEYS]);

  const start = rules.indexOf('function validTexts(d)');
  const body = rules.slice(start, rules.indexOf('}', rules.indexOf('d.systems.size() <=', start)));
  for (const key of ['heroTitle', 'heroTag', 'missionTitle', 'missionText', 'researchTitle', 'researchLead']) {
    const found = new RegExp(`one\\(d\\.${key}, '\\[\\^\\\\\\\\n\\\\\\\\r\\\\\\\\t\\]\\{1,(\\d+)\\}'\\)`).exec(body);
    assert.ok(found, `firestore.rules: validTexts does not hold ${key} as this test expects`);
    assert.equal(Number(found[1]), TEXTS_MAX[key], key);
  }
  assert.ok(body.includes(`d.questions.size() == ${TEXTS_MAX.questions}`), 'firestore.rules: the number of questions differs');
  assert.ok(body.includes(`d.systems.size() >= ${TEXTS_MAX.systemsMin} && d.systems.size() <= ${TEXTS_MAX.systems}`), 'firestore.rules: the number of study systems differs');
  const keysInRules = /function textsKeys\(\) \{\s*return \[([^\]]+)\];/.exec(rules);
  assert.deepEqual(keysInRules[1].split(',').map((k) => k.trim().replace(/'/g, '')), [...TEXTS_KEYS, 'v', 'rev', 'updatedAt']);

  // A Latin name and its mark: one pattern in the form, the job, and the test of the built page.
  const latin = '[A-Z][a-z]+ [a-z]+';
  assert.ok(form.includes(`const LATIN_RE = /^${latin}$/;`), 'sitecontent.ts: LATIN_RE differs');
  assert.ok(sync.includes(`LATIN_RE = re.compile(r"^${latin}$")`), 'sync_site.py: LATIN_RE differs');
  assert.ok(form.includes(`const MARK_RE = /\\*(${latin})\\*/g;`), 'sitecontent.ts: MARK_RE differs');
  assert.ok(sync.includes(`MARK_RE = re.compile(r"\\*(${latin})\\*")`), 'sync_site.py: MARK_RE differs');
  assert.ok(source('tests/site/research.test.mjs').includes(`const BINOMIAL = /^${latin}$/;`), 'research.test.mjs: BINOMIAL differs');
});

// ------------------------------------------------------------------------------ 2. the shared list

const SHARED = JSON.parse(source('tests/shared/news-documents.json'));
const expand = (v) => (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).join() === 'repeat' ? v.repeat[0].repeat(v.repeat[1]) : v);
function fieldsOf(c) {
  const fields = { ...SHARED.base, ...Object.fromEntries(Object.entries(c.set).map(([k, v]) => [k, expand(v)])) };
  for (const key of c.drop ?? []) delete fields[key];
  return fields;
}

test('the form accepts every document the sync job accepts', () => {
  assert.ok(SHARED.accepted.length >= 15);
  for (const c of SHARED.accepted) assert.equal(refusedNews(fieldsOf(c)), null, c.name);
});

test('the form refuses every document the sync job refuses', () => {
  assert.ok(SHARED.refused.length >= 40);
  for (const c of SHARED.refused) assert.equal(typeof refusedNews(fieldsOf(c)), 'string', c.name);
});

test('what the form is about to publish is a document the sync job accepts', () => {
  // A post goes through newsContent() and validateNews() before it is written. Whatever passes
  // them, with a slug of newsSlug() and a rev, must pass the job's own check.
  const typed = [
    { title: '  Field   season is over ', date: '2026-11-02', summary: ' Four weeks. ', tags: 'field work,, wild barley , field work', body: '\r\n\r\nWe are back.  \r\n\r\nMore soon.\n\n' },
    { title: 'A "quoted": <b>title</b> #1 & more \\', date: '2099-12-31', summary: '', tags: '', body: '<script>alert(1)</script>\n\n---\n\n# heading' },
    { title: `${ch(0x5e9)}${ch(0x5e2)}${ch(0x5d5)}${ch(0x5e8)}${ch(0x5d4)}`, date: '2000-01-01', summary: '', tags: '', body: `one${ch(0x2028)}two\tthree` },
    { title: 'a'.repeat(120), date: '2028-02-29', summary: 's'.repeat(300), tags: 'tag, '.repeat(31) + 'tag', body: 'word '.repeat(4000) },
  ];
  const taken = new Set();
  for (const values of typed) {
    const content = newsContent(values);
    assert.deepEqual(validateNews(content, { publish: true }), {}, values.title.slice(0, 30));
    const slug = newsSlug(content.date, content.title, taken);
    taken.add(slug);
    assert.equal(refusedNews({ ...content, v: 1, slug, rev: '0123456789abcdef' }), null, values.title.slice(0, 30));
  }
});

test('what the form refuses to publish, with the field it names', () => {
  const ok = { title: 'Title', date: '2026-12-03', summary: '', tags: '', body: 'Text.' };
  const errorsOf = (over, publish = true) => Object.keys(validateNews(newsContent({ ...ok, ...over }), { publish }));
  assert.deepEqual(errorsOf({}), []);
  assert.deepEqual(errorsOf({ title: '   ' }), ['title']);
  assert.deepEqual(errorsOf({ title: 'a'.repeat(121) }), ['title']);
  assert.deepEqual(errorsOf({ title: `bell${ch(7)}` }), ['title']);
  for (const date of ['', '2026-02-30', '2027-02-29', '2026-13-01', '1999-12-31', '2100-01-01', '03.12.2026']) assert.deepEqual(errorsOf({ date }), ['date'], date);
  assert.deepEqual(errorsOf({ summary: 's'.repeat(301) }), ['summary']);
  assert.deepEqual(errorsOf({ tags: 't'.repeat(161) }), ['tags']);
  assert.deepEqual(errorsOf({ body: 'a'.repeat(20001) }), ['body']);
  assert.deepEqual(errorsOf({ body: `null${ch(0)}character` }), ['body']);
  assert.deepEqual(errorsOf({ body: `next${ch(0x85)}line` }), ['body']);
  assert.deepEqual(errorsOf({ body: ' \n\t\n ' }), ['body']);
  // a draft may have no text yet, and nothing else is different for it
  assert.deepEqual(errorsOf({ body: '' }, false), []);
  assert.deepEqual(errorsOf({ body: '', title: '' }, false), ['title']);
  // a letter outside the basic plane counts once, as in the job
  assert.deepEqual(errorsOf({ title: String.fromCodePoint(0x1f33e).repeat(120) }), []);
  assert.deepEqual(errorsOf({ title: String.fromCodePoint(0x1f33e).repeat(121) }), ['title']);
});

// ------------------------------------------------------------------------------ 3. the form's own work

test('what a post stores for what was typed', () => {
  assert.equal(tidy(`  a \t b${ch(0xa0)}c  `), 'a b c');
  assert.equal(tidy(`e${ch(0x301)}`), ch(0xe9));
  assert.equal(normalizeTags(' barley ,, wheat ,barley,  two  words '), 'barley, wheat, two words');
  assert.equal(normalizeTags(' , '), '');
  assert.equal(normalizeBody('\r\n\r\nfirst line   \r\nsecond\rthird\n\n\n'), 'first line\nsecond\nthird');
  assert.equal(normalizeBody('  indented stays\n\n- a\n  more'), '  indented stays\n\n- a\n  more');
  assert.deepEqual(newsContent({ title: ' T ', date: ' 2026-12-03 ', summary: ' s  s ', tags: 'a,a', body: 'x \n' }), {
    title: 'T', date: '2026-12-03', summary: 's s', tags: 'a', body: 'x',
  });
  assert.ok(isNewsDay('2028-02-29') && !isNewsDay('2027-02-29') && !isNewsDay(20261203) && !isNewsDay('2026-12-03T00:00:00Z'));
});

test('the address of a new post: its day and its title, and a number when it is taken', () => {
  assert.equal(newsSlug('2026-12-03', 'Field season is over!', new Set()), '2026-12-03-field-season-is-over');
  assert.equal(newsSlug('2026-12-03', `Hu${ch(0x308)}bner Lab: Zo${ch(0xeb)} joins`, new Set()), '2026-12-03-hubner-lab-zoe-joins');
  assert.equal(newsSlug('2026-12-03', `${ch(0x5e9)}${ch(0x5e2)}${ch(0x5d5)}${ch(0x5e8)}${ch(0x5d4)}`, new Set()), '2026-12-03-news');
  assert.equal(newsSlug('2026-12-03', '!!!', new Set(['2026-12-03-news'])), '2026-12-03-news-2');
  const taken = new Set(['2026-12-03-seminar', '2026-12-03-seminar-2']);
  assert.equal(newsSlug('2026-12-03', 'Seminar', taken), '2026-12-03-seminar-3');
  // always an address the rules and the job accept, whatever the title
  for (const title of ['a'.repeat(120), '-- a -- b --', 'x', `${'word '.repeat(23)}end`, '<script>alert(1)</script>', '../../etc/passwd']) {
    const many = new Set();
    for (let n = 0; n < 12; n += 1) {
      const slug = newsSlug('2026-12-03', title, many);
      assert.ok(isNewsSlug(slug), `${JSON.stringify(title.slice(0, 20))} gave ${slug}`);
      assert.ok(!many.has(slug));
      many.add(slug);
    }
  }
});

test('the state the list shows for a post', () => {
  assert.equal(newsState('draft', 'aaaa', null), 'draft');
  assert.equal(newsState('published', 'aaaa', 'aaaa'), 'published');
  assert.equal(newsState('published', 'bbbb', 'aaaa'), 'changed');
  assert.equal(newsState('published', 'aaaa', null), 'changed');   // its public copy is missing: publishing again mends it
  assert.equal(newsState('unpublished', 'aaaa', null), 'unpublished');
  assert.equal(newsState(undefined, 'aaaa', null), 'draft');
  assert.deepEqual(Object.keys(NEWS_STATE_LABEL).sort(), ['changed', 'draft', 'published', 'unpublished']);
});

test('the Site tab writes what it reads from the database or a file as text', () => {
  for (const file of ['src/members/site.ts', 'src/members/siteNews.ts', 'src/members/siteFacts.ts', 'src/members/siteTexts.ts', 'src/members/sitePapers.ts', 'src/members/siteStore.ts', 'src/members/dom.ts']) {
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source(file)), `${file} writes a string as markup`);
  }
});

// ------------------------------------------------------------------------------ 4. answers about publications

const DECISIONS = JSON.parse(source('tests/shared/decision-documents.json'));
/** A value of that list: {"repeat": [unit, n]} is the unit written n times, and a list of parts is joined. */
const part = (v) => (Array.isArray(v) ? v.map(part).join('') : v && typeof v === 'object' && Object.keys(v).join() === 'repeat' ? v.repeat[0].repeat(v.repeat[1]) : v);
const LETTER = { accept: 'p', reject: 'p', add: 'a', hide: 'h' };
async function decisionCase(c) {
  const fields = { ...DECISIONS.base, ...Object.fromEntries(Object.entries(c.set).map(([k, v]) => [k, part(v)])) };
  for (const key of c.drop ?? []) delete fields[key];
  // The id as the job's own test makes it: from the kind and the reference, whatever they are.
  const { createHash } = await import('node:crypto');
  let id = c.id ?? `${LETTER[fields.kind] ?? 'p'}-${createHash('sha256').update(String(fields.ref)).digest('hex').slice(0, 20)}`;
  if (c.letter) id = c.letter + id.slice(1);
  return [id, fields];
}

test('an answer about a publication has one shape in the form, the rules and the sync job', () => {
  const rules = source('firebase/firestore.rules');
  const sync = source('scripts/sync_pubs.py');
  const form = source('src/members/siteLimits.ts');
  const answer = '^(doi:10[.][0-9]{4,9}/[^ "<>]{1,200}|oa:W[0-9]{1,15})$';
  const added = '^doi:10[.][0-9]{4,9}/[^ "<>]{1,200}$';
  const hidden = '^t:[a-z0-9]{1,300}$';
  // The rules: validDecision(id, d).
  assert.ok(rules.includes(`d.kind in ['accept','reject'] && id.matches('^p-[0-9a-f]{20}$')\n               && d.ref.matches('${answer}')`), 'firestore.rules: an answer to a waiting paper differs');
  assert.ok(rules.includes(`d.kind == 'add' && id.matches('^a-[0-9a-f]{20}$')\n               && d.ref.matches('${added}')`), 'firestore.rules: an added DOI differs');
  assert.ok(rules.includes(`d.kind == 'hide' && id.matches('^h-[0-9a-f]{20}$')\n               && d.ref.matches('${hidden}')`), 'firestore.rules: a hidden paper differs');
  assert.ok(rules.includes(`line(d.title, 0, ${DECISION_TITLE_MAX})`) && rules.includes(`d.ref.size() <= ${DECISION_REF_MAX}`), 'firestore.rules: the limits of an answer differ');
  // The sync job.
  for (const [kind, pattern] of [['accept', answer], ['reject', answer], ['add', added]]) {
    assert.ok(sync.includes(`"${kind}": re.compile(r'${pattern}'),`), `sync_pubs.py: REF_RE of ${kind} differs`);
  }
  assert.ok(sync.includes(`"hide": re.compile(r"${hidden}"),`), 'sync_pubs.py: REF_RE of hide differs');
  assert.ok(sync.includes(`REF_MAX = ${DECISION_REF_MAX}\n`) && sync.includes(`TITLE_MAX = ${DECISION_TITLE_MAX}\n`), 'sync_pubs.py: the limits of an answer differ');
  assert.ok(sync.includes('KINDS = ("accept", "reject", "add", "hide")'), 'sync_pubs.py: KINDS differs');
  assert.ok(sync.includes('PREFIX = {"accept": "p", "reject": "p", "add": "a", "hide": "h"}'), 'sync_pubs.py: PREFIX differs');
  assert.ok(sync.includes('ID_RE = re.compile(r"^[pah]-[0-9a-f]{20}$")'), 'sync_pubs.py: ID_RE differs');
  // The form.
  assert.deepEqual([...DECISION_KINDS], ['accept', 'reject', 'add', 'hide']);
  assert.ok(form.includes(`const ANSWER_REF = '${answer}';`) && form.includes(`const ADD_REF = '${added}';`) && form.includes(`const HIDE_REF = '${hidden}';`), 'siteLimits.ts: a pattern differs');
  assert.ok(form.includes("{ accept: 'p', reject: 'p', add: 'a', hide: 'h' }"), 'siteLimits.ts: the letters differ');
});

test('the id of an answer is the letter of its kind and twenty hex of its reference, as the job makes it', async () => {
  assert.ok(DECISIONS.ids.length >= 5);
  for (const [kind, ref, id] of DECISIONS.ids) assert.equal(await decisionId(kind, ref), id, ref);
  assert.equal(await decisionId('accept', 'oa:W1'), await decisionId('reject', 'oa:W1'), 'ours and not ours are one document');
  assert.notEqual(await decisionId('accept', 'doi:10.1/x'), await decisionId('add', 'doi:10.1/x'));
});

test('the form accepts every answer the sync job accepts, and refuses every one it refuses', async () => {
  assert.ok(DECISIONS.accepted.length >= 15);
  assert.ok(DECISIONS.refused.length >= 45);
  for (const c of DECISIONS.accepted) assert.equal(await refusedDecision(...(await decisionCase(c))), null, c.name);
  for (const c of DECISIONS.refused) assert.equal(typeof (await refusedDecision(...(await decisionCase(c)))), 'string', c.name);
});

test('parseDoi: the DOI in what was typed or pasted, in one spelling', () => {
  const doi = '10.1111/eva.12367';
  for (const typed of [doi, ` ${doi} `, 'doi:10.1111/eva.12367', 'DOI: 10.1111/EVA.12367', 'https://doi.org/10.1111/eva.12367', 'http://dx.doi.org/10.1111/Eva.12367', 'HTTPS://DOI.ORG/10.1111/eva.12367']) {
    assert.equal(parseDoi(typed), doi, typed);
  }
  assert.equal(parseDoi('https://doi.org/10.1002/%28SICI%291097-0010%28199608%2971:4;2-4'), '10.1002/(sici)1097-0010(199608)71:4;2-4');
  assert.equal(parseDoi('10.1234/100%'), '10.1234/100%', 'a stray percent sign is read as it is');
  for (const bad of ['', ' ', 'eva.12367', '10.1111', '10.1111/', '11.1111/x', '10.12/x', '10.1111/a b', '10.1111/<x>', '10.1111/a"b', `10.1111/${'a'.repeat(201)}`,
    'https://onlinelibrary.wiley.com/doi/10.1111/eva.12367', 'https://example.org/', 'W2287803853', `10.1111/a${ch(7)}b`]) {
    assert.equal(parseDoi(bad), null, JSON.stringify(bad));
  }
  // what it gives is a reference the rules and the job take
  assert.ok(isDecisionRef('add', `doi:${parseDoi('doi:10.1111/EVA.12367')}`));
});

test('hideRef and decisionLabel: what the tab writes for a paper of the list', () => {
  assert.equal(hideRef('hybridizationandextinction'), 't:hybridizationandextinction');
  assert.equal(hideRef(''), null, 'a title without a letter or a digit has no key');
  assert.equal(hideRef('a'.repeat(300)), `t:${'a'.repeat(300)}`);
  assert.equal(hideRef('a'.repeat(301)), null);
  assert.equal(hideRef('Upper'), null);
  assert.equal(decisionLabel('  A  title\nover two lines\t '), 'A title over two lines');
  assert.equal([...decisionLabel('\u{1F33E}'.repeat(400))].length, DECISION_TITLE_MAX, 'cut by characters, not by half characters');
  assert.equal(decisionLabel('x'.repeat(300)), 'x'.repeat(300));
});

test('findTerms: the words of a query, folded as the Publications page folds them', () => {
  const queries = [
    '', '   ', 'Wild  Barley', ' H' + ch(0xfc) + 'bner 2016 ', 'Hu' + ch(0x308) + 'bner', 'C' + ch(0xe9) + 'line', 'morpho' + ch(0x2010) + 'physiological', 'a' + ch(0x2013) + 'b ' + ch(0x2014) + ' c' + ch(0x2212) + 'd',
    'Rieseberg' + ch(0x2019) + 's', ch(0x2018) + 'quoted' + ch(0x2019), 'd' + ch(0x2bc) + 'Arc', 'GENOME\tWIDE\nscan', 'x' + ch(0xa0) + 'y', ch(0x3b1) + '/' + ch(0x3b2) + ' & ' + ch(0x393),
  ];
  for (const query of queries) assert.deepEqual(findTerms(query), searchTerms(query), JSON.stringify(query));
  assert.deepEqual(findTerms(' H' + ch(0xfc) + 'bner  2016 '), ['hubner', '2016']);
});
