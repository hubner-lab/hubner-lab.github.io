// node --test tests/site/sitecontent.test.mjs   (needs no build)
// The facts the pages share, as an admin saves them in the Site tab (src/lib/sitecontent.ts):
//   1. the site's own check judges every document of tests/shared/facts-documents.json as the
//      sync job does (tests/sync/test_site_sync.py runs the same list through the job);
//   2. a saved document is laid over the repository's values field by field: a field that does
//      not pass keeps the repository's value, and nothing a file holds can break the config;
//   3. the reader of src/data/site/*.json gives null for a missing or a garbled file;
//   4. the config the pages read is the defaults with the file of the repository laid over them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { readGenerated } from '../../src/lib/generated.ts';
import { authorNames, checkFacts, FACTS_KEYS, factsOf, NAV_COUNT, normalizeFacts, withFacts } from '../../src/lib/sitecontent.ts';
import { defaults, site } from '../../src/site.config.ts';

const source = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const ch = (code) => String.fromCharCode(code);

// ------------------------------------------------------------------------------ 1. the shared list

const SHARED = JSON.parse(source('tests/shared/facts-documents.json'));
const expand = (v) =>
  Array.isArray(v) ? v.map(expand)
    : v && typeof v === 'object' ? (Object.keys(v).join() === 'repeat' ? v.repeat[0].repeat(v.repeat[1]) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)])))
      : v;
function fieldsOf(c) {
  const fields = { ...SHARED.base, ...Object.fromEntries(Object.entries(c.set).map(([k, v]) => [k, expand(v)])) };
  for (const key of c.drop ?? []) delete fields[key];
  return fields;
}
/** The verdict of the job on a document: its version, its rev, and every field. */
const accepted = (d) => d.v === 1 && typeof d.rev === 'string' && /^[0-9a-f]{16}$/.test(d.rev) && Object.keys(checkFacts(d)).length === 0;

test('the site accepts every facts document the sync job accepts', () => {
  assert.ok(SHARED.accepted.length >= 15);
  for (const c of SHARED.accepted) assert.deepEqual(checkFacts(fieldsOf(c)), {}, c.name);
});

test('the site refuses every facts document the sync job refuses', () => {
  assert.ok(SHARED.refused.length >= 50);
  for (const c of SHARED.refused) assert.equal(accepted(fieldsOf(c)), false, c.name);
});

test('a problem is reported under the field that has it', () => {
  const only = (over) => Object.keys(checkFacts({ ...SHARED.base, ...over }));
  assert.deepEqual(only({}), []);
  assert.deepEqual(only({ name: '' }), ['name']);
  assert.deepEqual(only({ title: 'Genomics' }), ['title']);
  assert.deepEqual(only({ nav: ['a', 'b'] }), ['nav']);
  assert.deepEqual(only({ piEmail: 'nobody' }), ['piEmail']);
  assert.deepEqual(only({ address: [] }), ['address']);
  assert.deepEqual(only({ affiliations: [{ name: 'A', short: '', url: 'ftp://a.example' }] }), ['affiliations']);
  assert.match(checkFacts({ ...SHARED.base, affiliations: [SHARED.base.affiliations[0], { name: '', short: '', url: '' }] }).affiliations, /^Institute 2 /);
  assert.deepEqual(only({ funders: 'none' }), ['funders']);
  assert.deepEqual(only({ joinEnabled: 1 }), ['joinEnabled']);
  assert.deepEqual(only({ labAuthors: 'a\nb' }), ['labAuthors']);
  assert.deepEqual(only({ name: 7, piName: null, city: [`x${ch(0)}`] }).sort(), ['city', 'name', 'piName']);
});

// ------------------------------------------------------------------------------ 2. laid over the defaults

const saved = (over = {}) => ({ ...SHARED.base, ...over });

test('withFacts: no file, a file of another version, or something that is no document changes nothing', () => {
  for (const data of [null, undefined, 'text', 7, [], {}, { v: 2, ...SHARED.base, v: 2 }, { name: 'Other Lab' }]) {
    assert.equal(withFacts(defaults, data), defaults, JSON.stringify(data)?.slice(0, 40));
  }
});

test('withFacts: every fact of a saved document reaches the config, and the rest stays', () => {
  const data = saved({
    name: 'Barley Lab', title: 'Barley Lab | Genomics of wild cereals', description: 'A lab that studies wild cereals.',
    nav: ['Science', 'People', 'Papers', 'Updates', 'Find us'],
    piName: 'Jane Doe', piTitle: 'Professor', piEmail: 'jane@example.org',
    address: ['Example Institute', '1 Example St.', 'Exampletown'], city: 'Exampletown, Israel',
    affiliations: [{ name: 'Example Institute', short: 'EI', url: 'https://example.org/' }, { name: 'Second Institute', short: '', url: '' }],
    funders: [{ name: 'Example Fund', short: '', url: 'https://fund.example.org' }],
    joinEnabled: true, joinTitle: 'Work with us', joinText: 'Write to us.',
    labAuthors: 'Ann Smith, Bo  Lee ,, ',
  });
  const s = withFacts(defaults, data);
  assert.equal(s.name, 'Barley Lab');
  assert.equal(s.title, 'Barley Lab | Genomics of wild cereals');
  assert.equal(s.description, 'A lab that studies wild cereals.');
  // the menu keeps its five addresses: only the labels are an admin's
  assert.deepEqual(s.nav.map((l) => l.href), defaults.nav.map((l) => l.href));
  assert.deepEqual(s.nav.map((l) => l.label), ['Science', 'People', 'Papers', 'Updates', 'Find us']);
  assert.deepEqual([s.pi.name, s.pi.title, s.pi.email], ['Jane Doe', 'Professor', 'jane@example.org']);
  // the publications list marks the PI by spelling: the old ones stay, the name of the form joins them
  assert.deepEqual(s.pi.spellings, [...defaults.pi.spellings, 'Jane Doe']);
  assert.equal(s.pi.scholar, defaults.pi.scholar);
  assert.deepEqual(s.address, ['Example Institute', '1 Example St.', 'Exampletown']);
  assert.equal(s.city, 'Exampletown, Israel');
  // an empty short name or link is no short name and no link
  assert.deepEqual(s.affiliations, [{ name: 'Example Institute', short: 'EI', url: 'https://example.org/' }, { name: 'Second Institute' }]);
  assert.deepEqual(s.funders, [{ name: 'Example Fund', url: 'https://fund.example.org' }]);
  assert.deepEqual(s.joinUs, { enabled: true, title: 'Work with us', text: 'Write to us.' });
  assert.deepEqual(s.labAuthors, ['Ann Smith', 'Bo Lee']);
  // what the form does not hold
  for (const key of ['url', 'timeZone', 'map', 'themeColor', 'socialImage']) assert.deepEqual(s[key], defaults[key], key);
  assert.deepEqual(Object.keys(s).sort(), Object.keys(defaults).sort());
});

test('withFacts: a field that does not pass keeps the value of the repository, each field by itself', () => {
  const garbled = {
    v: 1,
    name: `bell${ch(7)}`, title: 7, description: 'x'.repeat(201), nav: ['only', 'four', 'labels', 'here'],
    piName: '', piTitle: null, piEmail: 'not an address', address: 'one string', city: ['a list'],
    affiliations: [{ name: 'A', url: 'javascript:alert(1)' }], funders: 'none',
    joinEnabled: 'yes', joinTitle: '', joinText: 'two\nlines', labAuthors: ['a list'],
  };
  assert.deepEqual(withFacts(defaults, garbled), defaults);
  assert.deepEqual(Object.keys(checkFacts(garbled)).sort(), [...FACTS_KEYS].sort(), 'the garbled document has a field that passes');

  // one good field among the bad ones is taken, and only that one
  for (const [key, value, read] of [
    ['description', 'A good description.', (s) => s.description],
    ['city', 'Haifa, Israel', (s) => s.city],
    ['piEmail', 'pi@example.org', (s) => s.pi.email],
    ['joinEnabled', true, (s) => s.joinUs.enabled],
    ['joinText', 'Write to us.', (s) => s.joinUs.text],
  ]) {
    const s = withFacts(defaults, { ...garbled, [key]: value });
    assert.deepEqual(read(s), value, key);
    assert.deepEqual({ ...s, description: defaults.description, city: defaults.city, pi: defaults.pi, joinUs: defaults.joinUs }, { ...defaults }, `${key}: something else changed`);
  }
});

test('withFacts: the title of the home page always names the lab', () => {
  const t = (over) => withFacts(defaults, saved(over));
  // a title that does not name the lab is refused: the repository's title stands while it fits
  assert.equal(t({ title: 'Genomics of wild cereals' }).title, defaults.title);
  // a new name with a title that is missing or does not carry it: the name alone
  assert.equal(t({ name: 'Barley Lab', title: 'Genomics of wild cereals' }).title, 'Barley Lab');
  assert.equal(t({ name: 'Barley Lab', title: 7 }).title, 'Barley Lab');
  assert.equal(t({ name: 'Barley Lab', title: 'Barley Lab: cereals' }).title, 'Barley Lab: cereals');
  // a bad name with a good title for another name: both fall back
  assert.equal(t({ name: '', title: 'Barley Lab: cereals' }).title, defaults.title);
  for (const over of [{}, { title: 'x' }, { name: 'B', title: 'A' }, { name: 'B' }, { name: 3, title: 'B' }]) {
    const s = t(over);
    assert.ok(s.title.includes(s.name), JSON.stringify(over));
  }
});

test('factsOf and normalizeFacts: the config as a document, and a document as it is stored', () => {
  const live = factsOf(defaults);
  assert.deepEqual(Object.keys(live).sort(), [...FACTS_KEYS].sort());
  assert.equal(live.nav.length, NAV_COUNT);
  // the repository's own values are a document the job accepts, and laying it over changes nothing
  assert.deepEqual(checkFacts(live), {});
  assert.deepEqual(withFacts(defaults, { ...live, v: 1 }), defaults);
  assert.deepEqual(normalizeFacts(live), live);

  const typed = normalizeFacts({
    ...live, name: '  Barley   Lab ', address: [' Line one ', '', '  ', 'Line  two'],
    affiliations: [{ name: ' A ', short: ' a ', url: ' https://a.example.org ' }, { name: '', short: '', url: '' }],
    funders: [{ name: '', short: '', url: '' }], labAuthors: ' Ann Smith ,, Bo  Lee , ', piEmail: ' pi@example.org ',
  });
  assert.equal(typed.name, 'Barley Lab');
  assert.deepEqual(typed.address, ['Line one', 'Line two']);
  assert.deepEqual(typed.affiliations, [{ name: 'A', short: 'a', url: 'https://a.example.org' }]);
  assert.deepEqual(typed.funders, []);
  assert.equal(typed.labAuthors, 'Ann Smith, Bo Lee');
  assert.equal(typed.piEmail, 'pi@example.org');
  assert.deepEqual(authorNames(' , '), []);
});

// ------------------------------------------------------------------------------ 3. the reader

test('readGenerated: the parsed file, and null for a missing or a garbled one', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'generated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = pathToFileURL(`${dir}/`);
  assert.equal(readGenerated('facts', folder), null, 'a missing file');
  writeFileSync(path.join(dir, 'facts.json'), JSON.stringify({ v: 1, name: 'Barley Lab' }));
  assert.deepEqual(readGenerated('facts', folder), { v: 1, name: 'Barley Lab' });
  for (const garbled of ['', '{', '{"v": 1,', 'not json at all', ch(0)]) {
    writeFileSync(path.join(dir, 'facts.json'), garbled);
    assert.equal(readGenerated('facts', folder), null, JSON.stringify(garbled));
  }
  // valid JSON that is no document is the caller's to refuse
  writeFileSync(path.join(dir, 'facts.json'), '[1, 2]');
  assert.deepEqual(readGenerated('facts', folder), [1, 2]);
  assert.equal(withFacts(defaults, readGenerated('facts', folder)), defaults);
  assert.equal(readGenerated('../../../etc/passwd', folder), null);
});

// ------------------------------------------------------------------------------ 4. the real state

test('the config the pages read is the defaults with the repository\'s facts file laid over them', () => {
  const file = new URL('../../src/data/site/facts.json', import.meta.url);
  const data = readGenerated('facts');
  assert.deepEqual(site, withFacts(defaults, data));
  if (!existsSync(file)) {
    assert.equal(data, null);
    assert.equal(site, defaults, 'no facts file, and the config is not the defaults');
    return;
  }
  // The sync job wrote it: every field passes, so nothing of it is silently dropped.
  assert.ok(data !== null && data.v === 1, 'src/data/site/facts.json is not a document of version 1');
  assert.deepEqual(checkFacts(data), {}, 'src/data/site/facts.json holds a field the site refuses');
  assert.deepEqual(factsOf(site), normalizeFacts(data), 'the config does not show what the file holds');
});

test('the defaults are a complete configuration by themselves', () => {
  assert.equal(defaults.nav.length, NAV_COUNT);
  assert.ok(defaults.title.includes(defaults.name));
  assert.ok(defaults.pi.spellings.includes(defaults.pi.name));
  assert.deepEqual(checkFacts(factsOf(defaults)), {});
});
