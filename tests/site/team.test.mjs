// node --test tests/site/team.test.mjs   (the last two groups need `pnpm build` first)
// The Team page in three groups:
//   1. what a card shows, worked out by src/lib/team.ts, on small made-up cases;
//   2. the built page: two groups with their counts, and in both a card for every person with
//      the fields of that person;
//   3. the built /members page: the preview card has every slot that the portal fills.
// What a card must show is read from the team files themselves, src/content/team/*.md, written
// by hand or by the sync alike: the front matter and, for the short text, the body. The tests of
// the model (tests/team/model.test.mjs) hold the order and the titles on made-up people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildTeam, initials, LINKS, linkHref, linkName, titleOf, yearsLabel } from '../../src/lib/team.ts';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// ------------------------------------------------------------------------------ 1. the library

test('initials: the first letter of the first word and of the last', () => {
  const cases = [
    ['Sariel Hübner', 'SH'], ['Guy Ben Zvi', 'GZ'], ['Yael Lev-Mirom', 'YL'], ['  dana   sisou ', 'DS'],
    ['Cher', 'C'], ['', ''], ['   ', ''], ['Jane (Janie) Doe', 'JD'], ['Élodie Ødegård', 'ÉØ'],
    ['𝒜lice Smith', '𝒜S'], // a letter outside the basic plane stays whole
    ['Your name', 'YN'],
  ];
  for (const [name, want] of cases) assert.equal(initials(name), want, JSON.stringify(name));
});

test('linkHref: where each link of a card leads', () => {
  assert.deepEqual(LINKS.map(([key, label]) => `${key}=${label}`), ['email=Email', 'orcid=ORCID', 'scholar=Scholar', 'github=GitHub']);
  assert.equal(linkHref('email', 'jane@example.org'), 'mailto:jane@example.org');
  assert.equal(linkHref('orcid', '0000-0001-2345-678X'), 'https://orcid.org/0000-0001-2345-678X');
  assert.equal(linkHref('scholar', 'yqB4jesAAAAJ'), 'https://scholar.google.com/citations?user=yqB4jesAAAAJ');
  assert.equal(linkHref('github', ' jane-doe '), 'https://github.com/jane-doe');
  for (const key of LINKS.map(([k]) => k)) {
    assert.equal(linkHref(key, ''), undefined, `${key}: empty`);
    assert.equal(linkHref(key, '   '), undefined, `${key}: spaces`);
    assert.equal(linkHref(key, undefined), undefined, `${key}: not filled`);
  }
  // a link that left the card is no link, whatever a file still holds
  for (const key of ['website', 'linkedin']) assert.equal(linkHref(key, 'https://example.org'), undefined, key);
});

test('linkName: a screen reader hears whose link it is, and that it opens a new tab', () => {
  assert.equal(linkName('email', 'Email', 'Jane Doe'), 'Email, Jane Doe');
  assert.equal(linkName('scholar', 'Scholar', 'Jane Doe'), 'Scholar, Jane Doe (opens in a new tab)');
  for (const [key, label] of LINKS) assert.ok(linkName(key, label, 'Jane Doe').startsWith(label), `${key}: the name starts with the word that is shown`);
});

// ------------------------------------------------------------------------------ 2. the built page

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
const text = (html) => unescape(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
/** The first element of `html` that carries `data-f="<hook>"`, as { tag, html }, or null. */
function hook(html, name) {
  const m = openTags(html, '[a-z0-9]+').find((t) => attr(t[0], 'data-f') === name);
  return m ? { tag: m[0], html: element(html, m) } : null;
}
const HOOKS = ['name', 'role', 'bio', 'photo', 'initial', 'interests', 'links', 'email', 'orcid', 'scholar', 'github', 'years'];

/** The page as { head, groups: [{ key, title, count, people: [{ tag, html, name }] }] }. */
function teamPage() {
  const html = built('team/index.html');
  const main = element(html, openTags(html, 'main')[0]);
  const groups = openTags(main, 'section').filter((m) => has(m[0], 'data-group')).map((m) => {
    const section = element(main, m);
    const title = element(section, openTags(section, 'h2')[0]);
    const count = /<span\b[^>]*class="count"[^>]*>([\s\S]*?)<\/span>/.exec(title)?.[1];
    const people = openTags(section, '(?:article|li)').filter((p) => has(p[0], 'data-person')).map((p) => {
      const body = element(section, p);
      const name = openTags(body, '[a-z0-9]+').find((t) => hasClass(t[0], 'name'));
      assert.ok(name, 'a person has no element of class "name"');
      return { tag: p[0], html: body, name: text(element(body, name)) };
    });
    return { key: attr(m[0], 'data-group'), title: text(title.replace(/<span\b[^>]*class="count"[\s\S]*?<\/span>/, '')), count: Number(text(count ?? '')), people };
  });
  return { main, groups };
}

/**
 * The team files as the entries Astro hands to the page: the front matter and the body. A file
 * written by hand has bare YAML scalars, the sync writes JSON values (scripts/members_sync.py).
 */
function teamFiles() {
  const dir = here('../../src/content/team/');
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((file) => {
    const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(readFileSync(path.join(dir, file), 'utf8'));
    assert.ok(m, `${file}: no front matter`);
    const data = { interests: [] };
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z]+):\s*(.*)$/.exec(line);
      assert.ok(kv, `${file}: a front matter line the test cannot read: ${line}`);
      let value;
      try { value = JSON.parse(kv[2]); } catch { value = kv[2].trim().replace(/^'(.*)'$/, '$1').replace(/''/g, "'"); }
      data[kv[1]] = value;
    }
    return { id: file.replace(/\.md$/, ''), collection: 'team', data, body: m[2] };
  });
}
/** The people of the files in the two groups and the order the model gives them. */
const people = () => {
  const { pis, current, alumni } = buildTeam(teamFiles());
  return { current: [...pis, ...current], alumni };
};

test('page: two groups, the members of the lab and the former members, each with the count of its people', () => {
  const { main, groups } = teamPage();
  const want = people();
  const titles = { current: 'Current members', alumni: 'Alumni' };
  // a group without people is not on the page
  assert.deepEqual(groups.map((g) => [g.key, g.title]), ['current', 'alumni'].filter((k) => want[k].length > 0).map((k) => [k, titles[k]]));
  for (const g of groups) {
    assert.ok(g.people.length > 0, `the group "${g.title}" is empty and should not be on the page`);
    assert.equal(g.count, g.people.length, `"${g.title}" says ${g.count} and lists ${g.people.length}`);
    const tag = g.key === 'alumni' ? '<li' : '<article';
    assert.ok(g.people.every((p) => p.tag.startsWith(tag)), `"${g.title}": every person is ${g.key === 'alumni' ? 'a name in the list' : 'a card'}`);
  }
  const all = openTags(main, '[a-z0-9]+').filter((m) => has(m[0], 'data-person')).length;
  assert.equal(groups.reduce((n, g) => n + g.people.length, 0), all, 'a person stands outside the two groups');
  assert.equal([...main.matchAll(/<h1\b/g)].length, 1, 'one h1');
});

test('page: the people stand in the order of the model, the principal investigator first', () => {
  const { groups } = teamPage();
  const want = people();
  for (const g of groups) assert.deepEqual(g.people.map((p) => p.name), want[g.key].map((p) => p.name), `the order of "${g.title}"`);
  const pi = want.current.find((p) => p.group === 'pi');
  if (pi) assert.equal(groups[0].people[0].name, pi.name, 'the first card is the principal investigator');
  for (const p of want.alumni) assert.equal(p.group, 'alumni');
  assert.ok(want.current.every((p) => p.group !== 'alumni'), 'a former member stands among the current members');
});

test('page: a card shows the fields of its person, and only the ones that are filled', (t) => {
  const { groups } = teamPage();
  const want = people();
  const byName = new Map([...want.current, ...want.alumni].map((p) => [p.name, p]));
  let checked = 0, photos = 0;
  // The former members are names only: nothing else of theirs is on the page.
  for (const person of groups.filter((g) => g.key === 'alumni').flatMap((g) => g.people)) {
    assert.ok(byName.has(person.name), `${person.name} is on the page and in no team file`);
    assert.equal(text(person.html), person.name, `${person.name}: a former member is the name alone`);
    checked++;
  }
  for (const card of groups.filter((g) => g.key !== 'alumni').flatMap((g) => g.people)) {
    const slot = (name) => hook(card.html, name);
    assert.ok(!/\shidden(?=[\s=>])/.test(card.html), `${card.name}: a slot is hidden on the Team page; an empty slot is left out there`);
    for (const name of ['name', 'role', 'photo']) assert.ok(slot(name), `${card.name}: no data-f="${name}"`);
    const person = byName.get(card.name);
    assert.ok(person, `${card.name} is on the page and in no team file`);
    checked++;
    const where = (what) => `${card.name}: ${what}`;
    // the title: the person's own job title, else the name of the position; never empty
    assert.equal(text(slot('role').html), titleOf(person), where('title'));
    assert.notEqual(titleOf(person), '', where('has no title'));
    assert.equal(slot('bio') ? text(slot('bio').html) : undefined, person.bio?.replace(/\s+/g, ' '), where('bio'));
    const chips = slot('interests');
    assert.deepEqual(chips ? openTags(chips.html, 'li').map((m) => text(element(chips.html, m))) : [], person.interests ?? [], where('interests'));
    assert.equal(slot('years') ? text(slot('years').html) : '', yearsLabel(person), where('years'));
    for (const gone of ['now', 'website', 'linkedin']) assert.equal(slot(gone), null, where(`still has data-f="${gone}"`));

    // the picture: the photo, or two initials
    const picture = slot('photo').html;
    if (person.photo) {
      photos++;
      const img = openTags(picture, 'img')[0];
      assert.ok(img, where('has a photo and shows none'));
      // an empty alt is written as the bare attribute
      assert.ok(has(img[0], 'alt') && (attr(img[0], 'alt') ?? '') === '', where('the photo stands beside the name: its alt must be there and empty'));
      assert.equal(slot('initial'), null, where('shows initials over a photo'));
      // the file of this person and no other: Astro keeps the name of the source file
      assert.match(attr(img[0], 'src') ?? '', new RegExp(`/${person.id}\\.[^/]+$`), where('shows the photo of another file'));
    } else {
      assert.equal(openTags(picture, 'img').length, 0, where('shows a picture it does not have'));
      assert.equal(text(slot('initial')?.html ?? ''), initials(person.name), where('initials'));
    }

    // the links: the filled ones, in order, each named after the person
    const links = LINKS.map(([key, label]) => ({ key, label, href: linkHref(key, person[key]) })).filter((l) => l.href);
    const row = slot('links');
    const got = row ? openTags(row.html, 'a') : [];
    assert.deepEqual(got.map((m) => attr(m[0], 'data-f')), links.map((l) => l.key), where('links'));
    got.forEach((m, i) => {
      const { key, label, href } = links[i];
      assert.equal(attr(m[0], 'href'), href, where(`${key} link`));
      assert.equal(text(element(row.html, m)), label, where(`${key} link text`));
      assert.equal(attr(m[0], 'aria-label'), linkName(key, label, person.name), where(`${key} link name`));
      if (key === 'email') assert.equal(attr(m[0], 'target'), undefined, where('an email link opens no tab'));
      else {
        assert.equal(attr(m[0], 'target'), '_blank', where(`${key} link opens a new tab`));
        assert.match(attr(m[0], 'rel') ?? '', /\bnoopener\b/, where(`${key} link rel`));
      }
    });
  }
  assert.equal(checked, byName.size, 'a person of the team files is not on the page, or two share a name');
  t.diagnostic(`team: ${checked} cards checked field by field against the team files, ${photos} with a photo`);
});

test('page: no script in the markup of the page body, and no string written as markup', () => {
  const { main } = teamPage();
  assert.ok(!/\son[a-z]+\s*=/.test(main.replace(/<script\b[\s\S]*?<\/script>/g, '')), 'an inline event handler (on...=) is in the Team page');
  for (const f of ['src/pages/team.astro', 'src/components/TeamCard.astro', 'src/components/ui/Avatar.astro']) {
    assert.ok(!/set:html/.test(readFileSync(here(`../../${f}`), 'utf8')), `${f} writes a string as markup (set:html)`);
  }
});

// ------------------------------------------------------------------------------ 3. the preview on /members

test('members: the preview card has every slot the portal fills, empty ones hidden', () => {
  const html = built('members/index.html');
  const start = html.indexOf('id="m-preview"');
  assert.ok(start >= 0, '/members has no #m-preview');
  const preview = html.slice(start, html.indexOf('</aside>', start));
  const card = element(preview, openTags(preview, 'article').find((m) => has(m[0], 'data-person')));
  for (const name of HOOKS) assert.ok(hook(card, name), `the preview card has no data-f="${name}"`);
  // what is empty at the start is in the markup and hidden; the name, the title and the picture show
  for (const name of ['bio', 'interests', 'links', 'email', 'orcid', 'scholar', 'github', 'years']) {
    assert.ok(has(hook(card, name).tag, 'hidden'), `data-f="${name}" of the preview card must start hidden`);
  }
  for (const name of ['name', 'role', 'photo', 'initial']) assert.ok(!has(hook(card, name).tag, 'hidden'), `data-f="${name}" of the preview card is hidden`);
  assert.equal(text(hook(card, 'initial').html), initials(text(hook(card, 'name').html)), 'the initials of the placeholder name');
  // a link of the preview has no address until the member types one
  for (const [key] of LINKS) assert.equal(attr(hook(card, key).tag, 'href'), undefined, `the preview's ${key} link has an address before anything is typed`);
  // what left the card has no slot, and a former member has a card like everybody: no separate line
  for (const gone of ['now', 'website', 'linkedin']) assert.equal(hook(card, gone), null, `the preview card still has data-f="${gone}"`);
  assert.ok(!/m-preview-alumni|data-alumni=/.test(html), '/members still has the line for a former member');
});
