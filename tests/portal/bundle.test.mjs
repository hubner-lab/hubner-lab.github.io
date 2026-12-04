// Run after `pnpm build`: node tests/portal/bundle.test.mjs
// 1. The Firebase SDK is only reachable from the /members page, never from another page.
// 2. /members is noindex and is connected: it does not say "not configured".
// 3. The emulator branch is dead code in a normal build.
// 4. /members/handwritten.json lists the entries still written by hand, for the admin tab to adopt,
//    and every photo it names is in the build with the bytes of its source file.
// 5. src/data/firebase-config.json holds the four public values of the web app and nothing else,
//    and only /members loads them.
// 6. /members/site.json tells the Site tab which news addresses are in use, which posts are
//    still written by hand (with their text) and which the sync wrote; together they are the
//    posts of the News page. /members has the Site tab and the element its preview copies.
// 7. /members/papers.json tells the Site tab which papers wait for an answer, which DOIs were
//    not found, what the list holds and which answers the site was built with; the Publications
//    page shows the list without the papers an admin hid.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
const astroDir = path.join(dist, '_astro');

// Strings that only the Firebase SDK contains.
const SDK_MARKERS = ['firestore.googleapis.com', 'identitytoolkit.googleapis.com', 'FirebaseError'];

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );

const html = (rel) => readFileSync(path.join(dist, rel), 'utf8');
const jsFiles = existsSync(astroDir) ? walk(astroDir).filter((f) => f.endsWith('.js')) : [];
const text = new Map(jsFiles.map((f) => [f, readFileSync(f, 'utf8')]));

/** Every JS file reachable from a page: its module scripts, then their static and dynamic imports. */
function reachable(page) {
  const seen = new Set();
  const queue = [...html(page).matchAll(/(?:src|href)="(\/_astro\/[^"]+\.js)"/g)].map((m) => path.join(dist, m[1]));
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f) || !text.has(f)) continue;
    seen.add(f);
    for (const m of text.get(f).matchAll(/(?:from|import)\s*\(?\s*["'](\.\/[^"']+\.js)["']/g)) {
      queue.push(path.join(path.dirname(f), m[1]));
    }
  }
  return seen;
}

const pages = walk(dist).filter((f) => f.endsWith('.html')).map((f) => path.relative(dist, f));
const sdkFiles = jsFiles.filter((f) => SDK_MARKERS.some((m) => text.get(f).includes(m)));

test_sdk_only_in_members: {
  assert.ok(sdkFiles.length > 0, 'the Firebase SDK is not in the build at all: /members lost its script');
  const members = reachable('members/index.html');
  for (const f of sdkFiles) {
    assert.ok(members.has(f), `${path.relative(dist, f)} contains the Firebase SDK but /members does not load it`);
  }
  for (const page of pages.filter((p) => p !== 'members/index.html')) {
    const leaked = [...reachable(page)].filter((f) => sdkFiles.includes(f));
    assert.deepEqual(leaked.map((f) => path.relative(dist, f)), [], `${page} loads the Firebase SDK`);
  }
}

test_members_page: {
  const m = html('members/index.html');
  assert.match(m, /<meta name="robots" content="noindex"\s*\/?>/, '/members is missing the noindex tag');
  assert.ok(!m.includes('The members portal is not configured yet'), '/members says it is not configured: src/data/firebase-config.json was not read');
  assert.ok(/\sid="m-loading"/.test(m), '/members has no loading note, which a connected page shows until its script has run');
  assert.ok(!m.includes('data-test-signin'), 'emulator test buttons are in a normal build');
  // Google is the only sign-in: the page asks for no password and has no sign-in form of its own.
  assert.ok(!/type="password"/.test(m) && !m.includes('m-emailform'), '/members has a password sign-in form');
  assert.match(m, /id="m-google"/, '/members lost its Google sign-in button');
  for (const p of pages.filter((p) => p !== 'members/index.html')) {
    assert.ok(!/name="robots" content="noindex"/.test(html(p)), `${p} is noindex`);
  }
}

test_emulator_dead: {
  for (const f of jsFiles) {
    for (const needle of ['demo-members', 'demo-api-key', 'test-member', '127.0.0.1']) {
      assert.ok(!text.get(f).includes(needle), `${path.relative(dist, f)} contains emulator code (${needle})`);
    }
  }
}

test_handwritten_list: {
  const list = JSON.parse(readFileSync(path.join(dist, 'members/handwritten.json'), 'utf8'));
  const synced = JSON.parse(readFileSync(path.join(dist, 'members/synced.json'), 'utf8'));
  assert.ok(Array.isArray(list), '/members/handwritten.json is not a list');
  const slugs = new Set();
  let photos = 0;
  for (const h of list) {
    assert.match(h.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, `handwritten.json: bad slug ${JSON.stringify(h.slug)}`);
    assert.ok(typeof h.name === 'string' && h.name.trim(), `handwritten.json: ${h.slug} has no name`);
    assert.match(String(h.group), /^[a-z]+$/, `handwritten.json: ${h.slug} has no position`);
    // A job title is there only for a person who has one of their own.
    assert.ok(!('role' in h) || (typeof h.role === 'string' && h.role.trim() !== ''), `handwritten.json: ${h.slug} has an empty or wrong role`);
    for (const gone of ['alumni', 'website', 'linkedin', 'yearLeft', 'currentPosition']) {
      assert.ok(!(gone in h), `handwritten.json: ${h.slug} carries ${gone}, which left the card`);
    }
    assert.ok(!('uid' in h), `handwritten.json: ${h.slug} is a synced entry`);
    assert.ok(!slugs.has(h.slug), `handwritten.json: ${h.slug} is listed twice`);
    slugs.add(h.slug);
    assert.ok(!('hasPhoto' in h), `handwritten.json: ${h.slug} carries hasPhoto; the photo is named by its address`);
    // The admin tab hands the bytes at this address to the database and the sync writes them
    // back as src/assets/team/<slug>.jpg: any difference would change the photo file.
    const source = fileURLToPath(new URL(`../../src/assets/team/${h.slug}.jpg`, import.meta.url));
    if (h.photo === undefined) {
      assert.ok(!existsSync(source), `handwritten.json: ${h.slug} has a photo file but names no photo`);
    } else {
      assert.match(h.photo, /^\/_astro\/[^/?#]+\.jpg$/, `handwritten.json: ${h.slug} names a photo outside the build: ${h.photo}`);
      const built = path.join(dist, h.photo);
      assert.ok(existsSync(built), `handwritten.json: ${h.photo} is not in the build`);
      assert.ok(readFileSync(built).equals(readFileSync(source)), `handwritten.json: ${h.photo} does not have the bytes of src/assets/team/${h.slug}.jpg`);
      photos += 1;
    }
  }
  assert.ok(list.length === 0 || photos > 0, 'handwritten.json names no photo at all');
  // Every person on the Team page is either hand-written or synced, never both and never neither.
  // A person there, a current member or a former one, is a card with `data-person`.
  const people = (html('team/index.html').match(/<[a-z0-9]+\b[^>]*\sdata-person(?=[\s=>])/g) ?? []).length;
  assert.ok(people > 0, 'the Team page marks no person with data-person');
  assert.equal(list.length + Object.keys(synced).length, people, 'handwritten.json and synced.json do not add up to the Team page');
}

test_config: {
  // The web app's config is public by design. A service account file, or anything else, is not:
  // the file may hold these four values and nothing more.
  const config = JSON.parse(readFileSync(new URL('../../src/data/firebase-config.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(config).sort(), ['apiKey', 'appId', 'authDomain', 'projectId'], 'firebase-config.json: other keys than the four public ones');
  for (const [key, value] of Object.entries(config)) {
    assert.ok(typeof value === 'string' && value !== '' && value === value.trim(), `firebase-config.json: ${key} is not a plain, non-empty string`);
  }
  assert.match(config.projectId, /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'firebase-config.json: projectId is not a project id');
  assert.equal(config.authDomain, `${config.projectId}.firebaseapp.com`, 'firebase-config.json: authDomain is not the domain of that project');
  // It travels with the portal's script only.
  const holders = jsFiles.filter((f) => text.get(f).includes(config.apiKey));
  assert.ok(holders.length > 0, 'the config is in no script of the build: /members cannot connect');
  const members = reachable('members/index.html');
  for (const f of holders) {
    assert.ok(members.has(f), `${path.relative(dist, f)} holds the config but /members does not load it`);
  }
  for (const page of pages.filter((p) => p !== 'members/index.html')) {
    const leaked = [...reachable(page)].filter((f) => holders.includes(f));
    assert.deepEqual(leaked.map((f) => path.relative(dist, f)), [], `${page} loads the portal's config`);
  }
}

test_site_json: {
  const site = JSON.parse(readFileSync(path.join(dist, 'members/site.json'), 'utf8'));
  assert.deepEqual(Object.keys(site).sort(), ['facts', 'news', 'texts', 'v'], '/members/site.json: other keys than v, news, facts and texts');
  assert.equal(site.v, 1);
  const { slugs, handwritten, synced } = site.news;
  assert.deepEqual(Object.keys(site.news).sort(), ['handwritten', 'slugs', 'synced'], '/members/site.json: news has other keys');
  assert.ok(Array.isArray(slugs) && Array.isArray(handwritten) && synced && typeof synced === 'object' && !Array.isArray(synced));
  // The addresses in use are the post pages of the build, no more and no fewer.
  const built = readdirSync(path.join(dist, 'news'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual([...slugs].sort(), built, '/members/site.json: news.slugs is not the list of built post pages');
  for (const post of handwritten) {
    assert.deepEqual(Object.keys(post).sort(), ['date', 'slug', 'summary', 'tags', 'text', 'title'], `site.json: ${post.slug} has other keys`);
    assert.ok(slugs.includes(post.slug), `site.json: the hand-written ${post.slug} is not among the addresses`);
    for (const key of ['title', 'date', 'summary', 'tags', 'text']) assert.equal(typeof post[key], 'string', `site.json: ${post.slug}.${key}`);
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/, `site.json: ${post.slug} has no day`);
    assert.ok(post.title.trim() !== '' && post.text.trim() !== '', `site.json: ${post.slug} has no title or no text`);
    // its file has no `post` key: that is what makes it hand-written
    const file = readFileSync(new URL(`../../src/content/news/${post.slug}.md`, import.meta.url), 'utf8');
    assert.ok(!/^post:/m.test(file.split('\n---')[0]), `site.json: ${post.slug} is listed as hand-written but its file is a synced one`);
  }
  for (const [id, rev] of Object.entries(synced)) {
    assert.match(id, /^[A-Za-z0-9_-]{1,64}$/, `site.json: bad post id ${JSON.stringify(id)}`);
    assert.match(rev, /^[0-9a-f]{16}$/, `site.json: ${id} has no rev`);
  }
  // Every post is hand-written or synced, never both and never neither.
  assert.equal(handwritten.length + Object.keys(synced).length, slugs.length, 'site.json: hand-written and synced posts do not add up to the posts of the site');

  // The shared facts the pages show now, in the shape of the document the form saves, and the
  // rev of the file they came from: that of src/data/site/facts.json, or "" without one.
  assert.deepEqual(Object.keys(site.facts).sort(), ['live', 'rev'], '/members/site.json: facts has other keys');
  assert.deepEqual(Object.keys(site.facts.live).sort(), [
    'address', 'affiliations', 'city', 'description', 'funders', 'joinEnabled', 'joinText', 'joinTitle', 'labAuthors',
    'name', 'nav', 'piEmail', 'piName', 'piTitle', 'title',
  ], '/members/site.json: facts.live is not the fifteen facts');
  const factsFile = new URL('../../src/data/site/facts.json', import.meta.url);
  assert.equal(site.facts.rev, existsSync(factsFile) ? JSON.parse(readFileSync(factsFile, 'utf8')).rev : '', '/members/site.json: facts.rev is not the rev of the facts file');
  // what the form calls live is what a page shows: the name in the bar of the home page, the PI's address on Contact
  assert.ok(html('index.html').includes(`>${site.facts.live.name}<`), 'the home page does not show the name site.json calls live');
  assert.ok(html('contact/index.html').includes(`mailto:${site.facts.live.piEmail}`), 'the Contact page does not show the email site.json calls live');

  // The same for the texts of the home and Research pages.
  assert.deepEqual(Object.keys(site.texts).sort(), ['live', 'rev'], '/members/site.json: texts has other keys');
  assert.deepEqual(Object.keys(site.texts.live).sort(), ['heroTag', 'heroTitle', 'missionText', 'missionTitle', 'questions', 'researchLead', 'researchTitle', 'systems'], '/members/site.json: texts.live is not the eight texts');
  const textsFile = new URL('../../src/data/site/texts.json', import.meta.url);
  assert.equal(site.texts.rev, existsSync(textsFile) ? JSON.parse(readFileSync(textsFile, 'utf8')).rev : '', '/members/site.json: texts.rev is not the rev of the texts file');
  const escaped = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  assert.ok(html('index.html').includes(`>${escaped(site.texts.live.heroTitle)}</h1>`), 'the home page does not show the title site.json calls live');
  assert.ok(html('research/index.html').includes(`>${escaped(site.texts.live.researchTitle)}</h1>`), 'the Research page does not show the title site.json calls live');

  const m = html('members/index.html');
  assert.match(m, /id="m-tab-site"[^>]*>Site</, '/members has no Site tab');
  assert.match(m, /id="m-site" hidden/, '/members has no hidden #m-site for the tab to fill');
  assert.match(m, /<div id="m-prose" hidden><div class="prose"[^>]*><\/div><\/div>/, '/members lost the empty Prose element the news preview copies');
  // The tab is built by the script for an admin: no draft, no form of it is in the page itself.
  assert.ok(!m.includes('m-newsform') && !m.includes('class="m-facts"'), '/members carries a form of the Site tab in its markup');
}

test_papers_json: {
  const { searchFold, titleKey } = await import('../../src/lib/publications.ts');
  const data = (name) => JSON.parse(readFileSync(new URL(`../../src/data/${name}`, import.meta.url), 'utf8'));
  const papers = JSON.parse(readFileSync(path.join(dist, 'members/papers.json'), 'utf8'));
  assert.deepEqual(Object.keys(papers).sort(), ['decisions', 'listed', 'unresolved', 'v', 'waiting'], '/members/papers.json: other keys');
  assert.equal(papers.v, 1);

  // The list: every record of the file, a hidden one included, by the key of its title.
  const records = data('publications.json');
  assert.equal(papers.listed.length, records.length, 'papers.json: listed is not every record of the list');
  papers.listed.forEach((p, i) => {
    assert.deepEqual(Object.keys(p).sort(), ['doi', 'find', 'key', 'openalex', 'title', 'who', 'year'], `papers.json: listed[${i}] has other keys`);
    // the text the tab's search box looks in, and the name beside the title
    assert.equal(p.find, searchFold(`${records[i].title} ${records[i].authors} ${records[i].year}`), `papers.json: the search text of "${p.title}"`);
    assert.ok(records[i].authors.startsWith(p.who.replace(/ et al\.$/, '')), `papers.json: "${p.who}" is not the first author of "${p.title}"`);
    assert.equal(p.title, records[i].title);
    assert.equal(p.key, titleKey(records[i].title), `papers.json: the key of "${p.title}"`);
    assert.equal(p.year, records[i].year);
    assert.ok(p.doi === '' || /^10\.\d{4,9}\/\S+$/.test(p.doi), `papers.json: "${p.title}" has a DOI that is none`);
    assert.equal(p.openalex, records[i].openalex ?? '');
  });

  // The papers that wait and the DOIs that were not found: those of the waiting file.
  const pending = data('publications-pending.json');
  assert.deepEqual(papers.waiting.map((w) => w.ref), pending.papers.map((w) => w.ref), 'papers.json: waiting is not the waiting file');
  for (const w of papers.waiting) {
    assert.deepEqual(Object.keys(w).sort(), ['authors', 'reason', 'ref', 'title', 'url', 'venue', 'year'], `papers.json: ${w.ref} has other keys`);
    assert.match(w.ref, /^(doi:10\.|oa:W)/, `papers.json: ${w.ref} is no reference an answer can name`);
    assert.ok(typeof w.title === 'string' && w.title !== '' && Number.isInteger(w.year) && typeof w.reason === 'string' && w.reason !== '', `papers.json: ${w.ref} lacks a title, a year or a reason`);
    assert.ok(w.url === '' || /^https?:\/\//.test(w.url), `papers.json: ${w.ref} has a link that is no web address`);
    assert.ok(Array.isArray(w.authors) && w.authors.every((a) => typeof a.name === 'string' && a.name !== '' && typeof a.lab === 'boolean'), `papers.json: the authors of ${w.ref}`);
  }
  assert.deepEqual(papers.unresolved, pending.unresolved, 'papers.json: unresolved is not that of the waiting file');

  // The answers the site was built with, and what they do to the page.
  const decisions = data('publications-decisions.json');
  assert.deepEqual(papers.decisions, { accept: decisions.accept, reject: decisions.reject, add: decisions.add, hide: decisions.hide }, 'papers.json: decisions is not the answers file');
  const hidden = new Set(decisions.hide);
  const shown = papers.listed.filter((p) => !hidden.has(`t:${p.key}`)).length;
  const rows = (html('publications/index.html').match(/<li\b[^>]*\sdata-pub(?=[\s=>])/g) ?? []).length;
  assert.equal(rows, shown, 'the Publications page does not show the list without the papers an admin hid');

  // The section is built by the script for an admin: nothing of it is in the page itself.
  const m = html('members/index.html');
  assert.ok(!m.includes('data-waiting') && !m.includes('data-answer'), '/members carries the Publications section in its markup');
  // The script of /members shares no file with the script of the Publications page: that page
  // keeps its script in its own markup and loads none.
  assert.ok(!/<script[^>]+src=/.test(html('publications/index.html')), 'the Publications page loads a script file: the portal took a module of it into a shared file');
}

console.log(`portal bundle ok: SDK in ${sdkFiles.length} file(s), all reachable only from /members`);
