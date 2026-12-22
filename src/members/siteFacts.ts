// The "Shared facts" section of the Site tab: the names, the address, the menu labels, the
// institutes and the "Join Us" button that every page reads from the site's configuration.
// There is no draft here. The form starts from what was saved last (or from what the site shows),
// lists what would change on the site, and a save is public at once: the update job writes it
// into the repository within the hour. Every string goes into the page as text.
import {
  checkFacts, FACTS_MAX, NAV_COUNT, normalizeFacts, type Facts, type FactsErrors, type FactsKey, type FactsOrg,
} from '../lib/sitecontent';
import { button, h } from './dom';
import type { SiteContext } from './site';
import { loadFacts, loadSiteInfo, saveFacts, type SiteInfo } from './siteStore';

/** The addresses of the five menu entries: they are the site's, and the form shows them beside the labels. */
const NAV_PAGES = ['/research/', '/team/', '/publications/', '/gallery/', '/contact/'];

const LABELS: Record<FactsKey, string> = {
  name: 'Name of the lab', title: 'Title of the home page', description: 'Description of the site', nav: 'Menu',
  piName: 'Principal investigator', piTitle: 'Academic title', piEmail: 'Email', address: 'Address', city: 'Town and country',
  affiliations: 'Institutes', funders: 'Funders', joinEnabled: '"Join Us" button', joinTitle: 'Words of the button', joinText: 'Text above the button',
  labAuthors: 'Lab members not on the Team page',
};

const orgText = (o: FactsOrg) => [o.name, o.short && `(${o.short})`, o.url].filter(Boolean).join(' ');
/** A fact as one line of text, for the list of changes. */
function shown(key: FactsKey, f: Facts): string {
  switch (key) {
    case 'nav': return f.nav.join(' · ');
    case 'address': return f.address.join(', ');
    case 'affiliations': case 'funders': return f[key].map(orgText).join('; ') || '(none)';
    case 'joinEnabled': return f.joinEnabled ? 'shown' : 'hidden';
    case 'labAuthors': return f.labAuthors || '(none)';
    default: return f[key];
  }
}

/** The facts that differ between two documents: `[label, before, after]` each. */
export function factsChanges(before: Facts, after: Facts): Array<[string, string, string]> {
  return (Object.keys(LABELS) as FactsKey[])
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => [LABELS[k], shown(k, before), shown(k, after)]);
}

export function mountFacts(root: HTMLElement, ctx: SiteContext) {
  let info: SiteInfo | null = null;
  let saved: { facts: Facts; rev: string } | null = null;
  let dirty = false;
  let busy = false;
  let flash = '';

  async function refresh() {
    try {
      [saved, info] = await Promise.all([loadFacts(ctx.db), loadSiteInfo(ctx.siteUrl)]);
      dirty = false;
      render();
    } catch (e) {
      ctx.onError(e);
    }
  }

  function render() {
    const live = info?.facts ?? null;
    if (live === null) {
      root.replaceChildren(h('p', { class: 'm-small' }, 'The values the site shows now could not be read, so the form cannot say what a save would change. Reload the page.'));
      return;
    }
    const start = saved?.facts ?? live.live;
    const waiting = saved !== null && saved.rev !== live.rev;

    // ---- controls
    const text = (max: number, extra: Record<string, string> = {}) =>
      h('input', { class: 'm-input', type: 'text', maxlength: String(max), autocomplete: 'off', ...extra });
    const c = {
      name: text(FACTS_MAX.name),
      title: text(FACTS_MAX.title),
      description: h('textarea', { class: 'm-input', maxlength: String(FACTS_MAX.description), rows: '2' }),
      nav: NAV_PAGES.map(() => text(FACTS_MAX.navLabel)),
      piName: text(FACTS_MAX.piName),
      piTitle: text(FACTS_MAX.piTitle),
      piEmail: text(120, { inputmode: 'email', spellcheck: 'false' }),
      address: h('textarea', { class: 'm-input', rows: String(FACTS_MAX.addressLines) }),
      city: text(FACTS_MAX.city),
      joinEnabled: h('input', { type: 'checkbox' }),
      joinTitle: text(FACTS_MAX.joinTitle),
      joinText: h('textarea', { class: 'm-input', maxlength: String(FACTS_MAX.joinText), rows: '3' }),
      labAuthors: h('textarea', { class: 'm-input', maxlength: String(FACTS_MAX.labAuthorsLine), rows: '2', placeholder: 'Jane Doe, John Roe' }),
    };

    /** A list of institutes or funders: a row of three fields each, added and removed by buttons. */
    function orgList(max: number, what: string) {
      const rowsEl = h('div', { class: 'm-orgs' });
      const add = button(`Add ${what}`, 'm-btn', () => {
        addRow({ name: '', short: '', url: '' });
        changed();
      });
      const sync = () => add.toggleAttribute('hidden', rowsEl.children.length >= max);
      function addRow(o: FactsOrg) {
        const row = h('div', { class: 'm-orgrow' },
          h('label', { class: 'm-label' }, h('span', {}, 'Name'), h('input', { class: 'm-input', type: 'text', 'data-org': 'name', maxlength: String(FACTS_MAX.orgName), autocomplete: 'off' })),
          h('label', { class: 'm-label' }, h('span', {}, 'Short name'), h('input', { class: 'm-input', type: 'text', 'data-org': 'short', maxlength: String(FACTS_MAX.orgShort), autocomplete: 'off' })),
          h('label', { class: 'm-label' }, h('span', {}, 'Link'), h('input', { class: 'm-input', type: 'text', 'data-org': 'url', maxlength: String(FACTS_MAX.orgUrl), placeholder: 'https://…', inputmode: 'url', spellcheck: 'false', autocomplete: 'off' })));
        row.append(button('Remove', 'm-link', () => {
          row.remove();
          sync();
          changed();
        }));
        for (const k of ['name', 'short', 'url'] as const) row.querySelector<HTMLInputElement>(`[data-org="${k}"]`)!.value = o[k];
        rowsEl.append(row);
        sync();
      }
      return {
        el: h('div', {}, rowsEl, add),
        read: (): FactsOrg[] => [...rowsEl.children].map((row) => ({
          name: row.querySelector<HTMLInputElement>('[data-org="name"]')!.value,
          short: row.querySelector<HTMLInputElement>('[data-org="short"]')!.value,
          url: row.querySelector<HTMLInputElement>('[data-org="url"]')!.value,
        })),
        write: (list: FactsOrg[]) => {
          rowsEl.replaceChildren();
          list.forEach(addRow);
          sync();
        },
      };
    }
    const affiliations = orgList(FACTS_MAX.affiliations, 'an institute');
    const funders = orgList(FACTS_MAX.funders, 'a funder');

    const read = (): Facts => normalizeFacts({
      name: c.name.value, title: c.title.value, description: c.description.value,
      nav: c.nav.map((input) => input.value),
      piName: c.piName.value, piTitle: c.piTitle.value, piEmail: c.piEmail.value,
      address: c.address.value.split('\n'), city: c.city.value,
      affiliations: affiliations.read(), funders: funders.read(),
      joinEnabled: c.joinEnabled.checked, joinTitle: c.joinTitle.value, joinText: c.joinText.value,
      labAuthors: c.labAuthors.value,
    });
    const write = (f: Facts) => {
      c.name.value = f.name;
      c.title.value = f.title;
      c.description.value = f.description;
      c.nav.forEach((input, i) => { input.value = f.nav[i] ?? ''; });
      c.piName.value = f.piName;
      c.piTitle.value = f.piTitle;
      c.piEmail.value = f.piEmail;
      c.address.value = f.address.join('\n');
      c.city.value = f.city;
      affiliations.write(f.affiliations);
      funders.write(f.funders);
      c.joinEnabled.checked = f.joinEnabled;
      c.joinTitle.value = f.joinTitle;
      c.joinText.value = f.joinText;
      c.labAuthors.value = f.labAuthors;
    };

    // ---- errors, the list of changes, the result
    const errs = Object.fromEntries((Object.keys(LABELS) as FactsKey[]).map((k) => [k, h('span', { class: 'm-err', 'data-err': k, hidden: true })])) as Record<FactsKey, HTMLElement>;
    const showErrors = (errors: FactsErrors) => {
      let first: HTMLElement | null = null;
      for (const k of Object.keys(LABELS) as FactsKey[]) {
        errs[k].textContent = errors[k] ?? '';
        errs[k].toggleAttribute('hidden', !errors[k]);
        if (errors[k] && !first) first = errs[k];
      }
      first?.scrollIntoView({ block: 'center' });
      return first === null;
    };

    const changesEl = h('ul', { class: 'm-diff' });
    const result = h('p', { class: 'm-small', role: 'status', hidden: flash === '' }, flash);
    const say = (message: string) => {
      result.textContent = message;
      result.toggleAttribute('hidden', message === '');
    };
    const save = button('Save and publish', 'm-btn m-btn-primary', () => {
      const facts = read();
      if (!showErrors(checkFacts(facts as unknown as Record<string, unknown>))) return;
      if (busy) return;
      busy = true;
      save.disabled = true;
      say('');
      saveFacts(ctx.db, facts).then(async () => {
        flash = 'Saved. The site shows it after its next update, within the hour.';
        await refresh();
      }).catch((e) => {
        ctx.onError(e);
        say(ctx.describe(e) ?? 'Something went wrong. Try again.');
      }).finally(() => {
        busy = false;
        save.disabled = false;
        flash = '';
      });
    });

    function paint() {
      const now = read();
      const changes = factsChanges(live!.live, now);
      changesEl.replaceChildren(...(changes.length > 0
        ? changes.map(([label, before, after]) => h('li', {}, h('strong', {}, `${label}: `), h('span', { class: 'm-old' }, before), ' → ', h('span', { class: 'm-new' }, after)))
        : [h('li', {}, 'Nothing: the form holds what the site shows.')]));
      // Nothing to save when the form holds what was saved last (or, with nothing saved, what the site shows).
      dirty = JSON.stringify(now) !== JSON.stringify(start);
      save.disabled = busy || !dirty;
    }
    function changed() {
      say('');
      showErrors({});   // a message stays only until the form is touched again
      paint();
    }

    const field = (k: FactsKey, control: HTMLElement, hint = '', label = LABELS[k]) =>
      h('label', { class: 'm-label' }, h('span', {}, label), control, hint !== '' && h('span', { class: 'm-hint' }, hint), errs[k]);
    const set = (legend: string, hint: string, ...kids: Array<Node | false>) =>
      h('fieldset', { class: 'm-links m-factset' }, h('legend', { class: 'm-subhead' }, legend), hint !== '' && h('p', { class: 'm-hint' }, hint), ...kids);

    const form = h('form', { class: 'm-facts', novalidate: true },
      h('p', { class: 'm-small' }, saved === null
        ? 'Nothing was saved here yet: the form holds what the site shows now.'
        : waiting
          ? 'The form holds what was saved last. The site does not show all of it yet: it follows at its next update, within the hour.'
          : 'The form holds what was saved last, and the site shows it.'),
      set('The lab', '',
        field('name', c.name, 'The wordmark in the bar and the end of every page title. Three pictures keep the old name until the site\'s owner draws them again: the moving dot strip of the home page, the picture a shared link shows, and the map of the Contact page.'),
        field('title', c.title, 'What a browser tab and a search result show for the home page. It must contain the name of the lab.'),
        field('description', c.description, 'One or two sentences for search engines and shared links, used by a page that has no description of its own.')),
      set('Menu', 'The words of the five menu entries. The addresses of the pages stay as they are.',
        ...c.nav.map((input, i) => h('label', { class: 'm-label' }, h('span', {}, 'Label for ', h('code', {}, NAV_PAGES[i])), input)),
        errs.nav),
      set('Principal investigator', 'Shown on the Contact page and in the footer. The email address is public.',
        field('piName', c.piName, '', 'Name'),
        field('piTitle', c.piTitle),
        field('piEmail', c.piEmail)),
      set('Address', '',
        field('address', c.address, `One line of the address per line, at most ${FACTS_MAX.addressLines} lines.`, 'Postal address'),
        field('city', c.city, 'Used where the full address would be too much.')),
      set('Institutes', `One to ${FACTS_MAX.affiliations}. The footer names them, by the short name where room is short. Some sentences of the pages (the lead of the Team page, the descriptions for search engines) name the institutes in their own words and do not follow this list.`,
        affiliations.el, errs.affiliations),
      set('Funders', `Up to ${FACTS_MAX.funders}, or none. Listed in the footer beside the institutes.`,
        funders.el, errs.funders),
      set('"Join Us" button', 'A short text and a button on the Contact page. The button opens an email to the PI.',
        h('label', { class: 'm-check' }, c.joinEnabled, h('span', {}, 'Show the text and the button')), errs.joinEnabled,
        field('joinTitle', c.joinTitle, '', 'Words of the button'),
        field('joinText', c.joinText, 'Shown on the Contact page, above the button.', 'Text above the button')),
      set('Lab members not on the Team page', '',
        field('labAuthors', c.labAuthors, `Full names, separated by commas, at most ${FACTS_MAX.labAuthors}. The Publications page prints these names in bold, like the people of the Team page.`, 'Names')),
      h('div', { class: 'm-changes' }, h('p', { class: 'caption mb-1' }, 'What a save changes on the site'), changesEl),
      h('div', { class: 'm-actions' }, save,
        button('Put back what the site shows', 'm-link', () => {
          write(live.live);
          changed();
        })),
      result);
    form.addEventListener('submit', (e) => e.preventDefault());
    form.addEventListener('input', changed);
    form.addEventListener('change', changed);

    write(start);
    paint();
    root.replaceChildren(form);
  }

  return { refresh, hasUnsaved: () => dirty };
}

// The menu of the site has NAV_COUNT entries; the form lists as many addresses.
if (NAV_PAGES.length !== NAV_COUNT) throw new Error('siteFacts.ts: NAV_PAGES does not match NAV_COUNT');
