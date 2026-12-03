// node --test tests/portal/managed.test.mjs  (Node 24 strips the TypeScript types itself)
// Records an admin keeps for people without an account: ids, the marker, adoption of a hand-written entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MANAGED_PROVIDER, managedId, isManagedId, isManagedCard, valuesFromHandwritten, parseHandwritten,
  fileNamesInUse, stillHandwritten, recordInTheWay,
} from '../../src/members/managed.ts';
import { validate, isSlug, slugify } from '../../src/members/limits.ts';

test('a managed id is rec-<slug> and can never be a sign-in uid', () => {
  assert.equal(managedId('jane-doe'), 'rec-jane-doe');
  assert.ok(isManagedId('rec-jane-doe'));
  assert.ok(!isManagedId('rec-'));
  assert.ok(!isManagedId('Cud2xeJAAgxKnAsd156R5dyJXMTz')); // what Firebase generates: alphanumeric
  assert.ok(managedId('a'.repeat(48)).length <= 128); // the sync accepts ids up to 128 characters
  assert.match(managedId('jane-doe'), /^[A-Za-z0-9_-]{1,128}$/); // UID_RE of scripts/members_sync.py
});

test('the marker is the provider value only an admin can write', () => {
  assert.equal(MANAGED_PROVIDER, 'admin');
  assert.ok(isManagedCard({ provider: 'admin' }));
  assert.ok(!isManagedCard({ provider: 'google.com' }));
  assert.ok(!isManagedCard({ provider: 'password' }));
  assert.ok(!isManagedCard({}));
  assert.ok(!isManagedCard(null));
});

test('adopting a complete hand-written entry gives values the form accepts', () => {
  const v = valuesFromHandwritten({
    slug: 'jane-doe', name: 'Jane Doe', role: 'Research Programmer', group: 'staff',
    bio: 'Studied wild barley.', interests: ['wild barley', ' ', 'local adaptation'], email: 'jane@example.org',
    orcid: '0000-0001-2345-6789', scholar: 'AbCdEfGhIjKl', github: 'janedoe', yearJoined: 2019, order: 4,
  });
  assert.deepEqual(v, {
    name: 'Jane Doe', role: 'Research Programmer', group: 'staff', bio: 'Studied wild barley.',
    interests: 'wild barley, local adaptation', email: 'jane@example.org', orcid: '0000-0001-2345-6789',
    scholar: 'AbCdEfGhIjKl', github: 'janedoe', yearJoined: '2019',
  });
  assert.deepEqual(validate(v, { piAllowed: true, year: 2026 }), {});
});

test('a minimal entry adopts with empty optional fields, the job title among them', () => {
  const v = valuesFromHandwritten({ slug: 'tal-levi', name: 'Tal Levi', group: 'alumni' });
  assert.equal(v.role, '');
  assert.equal(v.group, 'alumni');
  assert.equal(v.bio, '');
  assert.equal(v.interests, '');
  assert.equal(v.yearJoined, '');
  assert.deepEqual(validate(v, { piAllowed: true, year: 2026 }), {});
});

test('a field of the old card in a fetched entry is not carried into the form', () => {
  const v = valuesFromHandwritten({
    slug: 'old', name: 'Old Shape', role: 'MSc (Alumni)', group: 'msc', alumni: true, website: 'https://example.org',
    linkedin: 'old-shape', yearLeft: 2022, currentPosition: 'Postdoc',
  });
  assert.deepEqual(Object.keys(v).sort(), ['bio', 'email', 'github', 'group', 'interests', 'name', 'orcid', 'role', 'scholar', 'yearJoined']);
});

test('a group the portal does not offer is left for the admin to choose', () => {
  const v = valuesFromHandwritten({ slug: 'guy-ben-zvi', name: 'Guy Ben Zvi', group: 'grad' });
  assert.equal(v.group, '');
  assert.deepEqual(Object.keys(validate(v, { piAllowed: true, year: 2026 })), ['group']);
});

test('the principal investigator keeps the group pi, which only an admin may set', () => {
  const v = valuesFromHandwritten({ slug: 'sariel-hubner', name: 'Sariel Hübner', group: 'pi' });
  assert.equal(v.group, 'pi');
  assert.deepEqual(validate(v, { piAllowed: true, year: 2026 }), {});
  assert.deepEqual(Object.keys(validate(v, { piAllowed: false, year: 2026 })), ['group']);
});

test('wrong types in the fetched list never reach the form', () => {
  const v = valuesFromHandwritten({ slug: 'x', name: 'X', role: 7, group: 'phd', bio: 5, interests: 'a, b', yearJoined: '2020', order: 'first' });
  assert.equal(v.role, '');
  assert.equal(v.bio, '');
  assert.equal(v.interests, '');
  assert.equal(v.yearJoined, '');
});

test('parseHandwritten keeps well-formed items only', () => {
  const ok = { slug: 'noam-pintel', name: 'Noam Pintel', group: 'alumni' };            // no job title: most entries
  const titled = { slug: 'roy-friedlander', name: 'Roy Friedlander', role: 'Research Programmer', group: 'staff' };
  const list = parseHandwritten([
    ok,
    titled,
    { slug: '../etc', name: 'Bad Slug', group: 'phd' },
    { slug: 'Upper-Case', name: 'Bad Slug', group: 'phd' },
    { slug: 'no-name', name: '  ', group: 'phd' },
    { slug: 'no-position', name: 'No Position' },
    { slug: 'bad-title', name: 'Bad Title', group: 'phd', role: 7 },
    null, 'text', 7,
  ]);
  assert.deepEqual(list, [ok, titled]);
  assert.ok(list.every((h) => isSlug(h.slug)));
  assert.deepEqual(parseHandwritten({ not: 'a list' }), []);
  assert.deepEqual(parseHandwritten(null), []);
});

test('a photo is an address on this site, or the entry is dropped', () => {
  const entry = (photo) => ({ slug: 'dana-sisou', name: 'Dana Sisou', group: 'phd', photo });
  const kept = (photo) => parseHandwritten([entry(photo)]).length === 1;
  assert.ok(kept('/_astro/dana-sisou.DgPyh2ZH.jpg'));
  assert.ok(kept('/@fs/home/x/src/assets/team/dana-sisou.jpg?origWidth=640'));   // the dev server's address
  assert.ok(kept(undefined));                                                    // an entry without a photo
  for (const bad of ['https://example.org/a.jpg', '//example.org/a.jpg', 'a.jpg', '', 7, true, null]) {
    assert.ok(!kept(bad), `kept an entry whose photo is ${JSON.stringify(bad)}`);
  }
  assert.equal(parseHandwritten([entry('/_astro/x.jpg')])[0].photo, '/_astro/x.jpg');
});

// ---------------------------------------------------------------- what the admin tab decides from the rows

const member = (uid, over = {}, published = null) => ({
  uid, published, card: { name: 'Alice Example', provider: 'google.com', status: 'pending', ...over },
});
const record = (slug, over = {}, published = null) => ({
  uid: managedId(slug), published, card: { name: 'Jane Doe', provider: 'admin', status: 'draft', slug, ...over },
});
const live = (slug) => ({ slug, rev: '9f2c4a1b7d3e5f60' });

test('file names in use: fixed slugs, published slugs and the ids of kept records', () => {
  const rows = [
    member('u1'),                                            // no slug yet: holds nothing
    member('u2', { slug: 'typed-by-admin' }),                // fixed in Edit, not published
    member('u3', { slug: 'dana-sisou', status: 'approved' }, live('dana-sisou')),
    record('jane-doe'),                                      // a draft record still holds its file name
    record('noam-pintel', { status: 'approved' }, live('noam-pintel')),
    { uid: 'rec-odd', published: null, card: { provider: 'admin' } }, // a record whose card lost its slug
  ];
  assert.deepEqual([...fileNamesInUse(rows)].sort(), ['dana-sisou', 'jane-doe', 'noam-pintel', 'odd', 'typed-by-admin']);
  assert.deepEqual([...fileNamesInUse([])], []);
});

test('an adopted entry leaves the hand-written list at once, before the site is rebuilt', () => {
  const list = parseHandwritten([
    { slug: 'guy-ben-zvi', name: 'Guy Ben Zvi', group: 'grad' },
    { slug: 'dana-sisou', name: 'Dana Sisou', group: 'phd' },
    { slug: 'tal-levi', name: 'Tal Levi', group: 'alumni' },
  ]);
  const slugs = (rows) => stillHandwritten(list, rows).map((h) => h.slug);
  assert.deepEqual(slugs([]), ['guy-ben-zvi', 'dana-sisou', 'tal-levi']);
  assert.deepEqual(slugs([record('guy-ben-zvi')]), ['dana-sisou', 'tal-levi']); // adopted, still a draft
  // A member's card published under the file name replaces the entry at the next sync.
  assert.deepEqual(slugs([member('u3', { slug: 'dana-sisou' }, live('dana-sisou'))]), ['guy-ben-zvi', 'tal-levi']);
  assert.deepEqual(slugs([member('u1')]), ['guy-ben-zvi', 'dana-sisou', 'tal-levi']); // a card without a slug takes nothing
});

test('a member\'s first card whose name gives the slug of a kept record must replace it', () => {
  const kept = record('guy-ben-zvi', { name: 'Guy Ben Zvi', status: 'approved' }, live('guy-ben-zvi'));
  const card = member('u9', { name: 'Guy Ben-Zvi' });
  const rows = [card, kept, record('jane-doe')];
  assert.equal(slugify('Guy Ben-Zvi'), 'guy-ben-zvi');
  assert.equal(recordInTheWay(card, slugify(card.card.name), rows), kept);
  // A record that was never published is in the way all the same.
  const draft = record('guy-ben-zvi');
  assert.equal(recordInTheWay(card, 'guy-ben-zvi', [card, draft]), draft);
});

test('a slug the admin typed on the card decides, not the name', () => {
  const kept = record('guy-ben-zvi', {}, live('guy-ben-zvi'));
  // Another person with the same name: the admin gave the card a different slug, so nothing is replaced.
  const other = member('u9', { name: 'Guy Ben Zvi', slug: 'guy-ben-zvi-2' });
  assert.equal(recordInTheWay(other, 'guy-ben-zvi', [other, kept]), null);
  // The same person under a different spelling: the admin typed the record's file name.
  const same = member('u9', { name: 'G. Ben Zvi', slug: 'guy-ben-zvi' });
  assert.equal(recordInTheWay(same, slugify(same.card.name), [same, kept]), kept);
});

test('nothing is in the way of a published card, of a record, or of a new name', () => {
  const kept = record('guy-ben-zvi', {}, live('guy-ben-zvi'));
  const published = member('u9', { name: 'Guy Ben Zvi', slug: 'guy-ben-zvi', status: 'approved' }, live('guy-ben-zvi'));
  assert.equal(recordInTheWay(published, 'guy-ben-zvi', [published, kept]), null);
  assert.equal(recordInTheWay(kept, 'guy-ben-zvi', [kept]), null);
  const fresh = member('u1', { name: 'New Person' });
  assert.equal(recordInTheWay(fresh, 'new-person', [fresh, kept]), null);
  assert.equal(recordInTheWay(fresh, '', [fresh, kept]), null); // a name without Latin letters gives no slug
  // A member's card under an id that only looks like a record's is not a kept record.
  const fake = { uid: 'rec-new-person', published: null, card: { provider: 'google.com' } };
  assert.equal(recordInTheWay(fresh, 'new-person', [fresh, fake]), null);
});
