// The "Page texts" section of the Site tab: the texts of the home page (the hero and the
// mission) and of the Research page (its head, the three questions with their species, and the
// study systems). Like the shared facts it has no draft: the form starts from what was saved
// last, lists what would change on the site, and a save is public at once.
//
// The preview shows each text as the pages set it: a Latin name in italics, and nothing else.
// It uses pieces() of src/lib/richtext.ts with the names of the whole form, as the pages do, so
// a name that becomes a species chip here is seen in italics in every text at once.
import { pieces } from '../lib/richtext';
import {
  checkTexts, italicNames, normalizeTexts, TEXTS_MAX, type Question, type StudySystem, type Texts, type TextsErrors, type TextsKey,
} from '../lib/sitecontent';
import { button, h } from './dom';
import type { SiteContext } from './siteNews';
import { loadSiteInfo, loadTexts, saveTexts, type SiteInfo } from './siteStore';

const LABELS: Record<TextsKey, string> = {
  heroTitle: 'Home page: title', heroTag: 'Home page: tagline', missionTitle: 'Home page: mission heading', missionText: 'Home page: mission text',
  researchTitle: 'Research page: title', researchLead: 'Research page: lead', questions: 'Research page: the three questions', systems: 'Research page: study systems',
};

const questionText = (q: Question) => `${q.title}: ${q.text} [${q.species.join(', ')}]`;
const systemText = (s: StudySystem) => (s.latin ? `${s.name} (${s.latin})` : s.name);

/** The texts that differ between two documents: `[label, before, after]`; a question or a list by its entries. */
export function textsChanges(before: Texts, after: Texts): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  for (const key of ['heroTitle', 'heroTag', 'missionTitle', 'missionText', 'researchTitle', 'researchLead'] as const) {
    if (before[key] !== after[key]) out.push([LABELS[key], before[key], after[key]]);
  }
  after.questions.forEach((q, i) => {
    const old = before.questions[i];
    if (!old || questionText(old) !== questionText(q)) out.push([`Question ${i + 1}`, old ? questionText(old) : '(none)', questionText(q)]);
  });
  const a = before.systems.map(systemText).join(' · ');
  const b = after.systems.map(systemText).join(' · ');
  if (a !== b) out.push(['Study systems', a, b]);
  return out;
}

export function mountTexts(root: HTMLElement, ctx: SiteContext) {
  let info: SiteInfo | null = null;
  let saved: { texts: Texts; rev: string } | null = null;
  let dirty = false;
  let busy = false;
  let flash = '';

  async function refresh() {
    try {
      [saved, info] = await Promise.all([loadTexts(ctx.db), loadSiteInfo(ctx.siteUrl)]);
      dirty = false;
      render();
    } catch (e) {
      ctx.onError(e);
    }
  }

  function render() {
    const live = info?.texts ?? null;
    if (live === null) {
      root.replaceChildren(h('p', { class: 'm-small' }, 'The texts the site shows now could not be read, so the form cannot say what a save would change. Reload the page.'));
      return;
    }
    const start = saved?.texts ?? live.live;
    const waiting = saved !== null && saved.rev !== live.rev;

    const line = (max: number) => h('input', { class: 'm-input', type: 'text', maxlength: String(max), autocomplete: 'off' });
    const area = (max: number, rows: number) => h('textarea', { class: 'm-input', maxlength: String(max), rows: String(rows) });
    const c = {
      heroTitle: line(TEXTS_MAX.heroTitle),
      heroTag: area(TEXTS_MAX.heroTag, 2),
      missionTitle: line(TEXTS_MAX.missionTitle),
      missionText: area(TEXTS_MAX.missionText, 6),
      researchTitle: line(TEXTS_MAX.researchTitle),
      researchLead: area(TEXTS_MAX.researchLead, 4),
      questions: Array.from({ length: TEXTS_MAX.questions }, () => ({
        title: line(TEXTS_MAX.questionTitle),
        text: area(TEXTS_MAX.questionText, 6),
        species: h('input', { class: 'm-input', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Hordeum spontaneum, Helianthus annuus' }),
      })),
    };

    // The study systems: a row of two fields each, added at the end and removed where they stand.
    const rowsEl = h('div', { class: 'm-orgs' });
    const add = button('Add a study system', 'm-btn', () => {
      addSystem({ name: '', latin: '' });
      changed();
    });
    const syncAdd = () => add.toggleAttribute('hidden', rowsEl.children.length >= TEXTS_MAX.systems);
    function addSystem(s: StudySystem) {
      const row = h('div', { class: 'm-orgrow m-sysrow' },
        h('label', { class: 'm-label' }, h('span', {}, 'Common name'), h('input', { class: 'm-input', type: 'text', 'data-sys': 'name', maxlength: String(TEXTS_MAX.systemName), autocomplete: 'off' })),
        h('label', { class: 'm-label' }, h('span', {}, 'Latin name'), h('input', { class: 'm-input', type: 'text', 'data-sys': 'latin', maxlength: String(TEXTS_MAX.latin), autocomplete: 'off', spellcheck: 'false', placeholder: 'Genus species, or empty' })));
      row.append(button('Remove', 'm-link', () => {
        row.remove();
        syncAdd();
        changed();
      }));
      row.querySelector<HTMLInputElement>('[data-sys="name"]')!.value = s.name;
      row.querySelector<HTMLInputElement>('[data-sys="latin"]')!.value = s.latin;
      rowsEl.append(row);
      syncAdd();
    }

    const read = (): Texts => normalizeTexts({
      heroTitle: c.heroTitle.value, heroTag: c.heroTag.value, missionTitle: c.missionTitle.value, missionText: c.missionText.value,
      researchTitle: c.researchTitle.value, researchLead: c.researchLead.value,
      questions: c.questions.map((q) => ({ title: q.title.value, text: q.text.value, species: q.species.value.split(',') })),
      systems: [...rowsEl.children].map((row) => ({
        name: row.querySelector<HTMLInputElement>('[data-sys="name"]')!.value,
        latin: row.querySelector<HTMLInputElement>('[data-sys="latin"]')!.value,
      })),
    });
    const write = (t: Texts) => {
      c.heroTitle.value = t.heroTitle;
      c.heroTag.value = t.heroTag;
      c.missionTitle.value = t.missionTitle;
      c.missionText.value = t.missionText;
      c.researchTitle.value = t.researchTitle;
      c.researchLead.value = t.researchLead;
      c.questions.forEach((q, i) => {
        q.title.value = t.questions[i]?.title ?? '';
        q.text.value = t.questions[i]?.text ?? '';
        q.species.value = (t.questions[i]?.species ?? []).join(', ');
      });
      rowsEl.replaceChildren();
      t.systems.forEach(addSystem);
      syncAdd();
    };

    const errs = Object.fromEntries((Object.keys(LABELS) as TextsKey[]).map((k) => [k, h('span', { class: 'm-err', 'data-err': k, hidden: true })])) as Record<TextsKey, HTMLElement>;
    const showErrors = (errors: TextsErrors) => {
      let first: HTMLElement | null = null;
      for (const k of Object.keys(LABELS) as TextsKey[]) {
        errs[k].textContent = errors[k] ?? '';
        errs[k].toggleAttribute('hidden', !errors[k]);
        if (errors[k] && !first) first = errs[k];
      }
      first?.scrollIntoView({ block: 'center' });
      return first === null;
    };

    const changesEl = h('ul', { class: 'm-diff' });
    const previewEl = h('div', { class: 'm-textpreview' });
    const result = h('p', { class: 'm-small', role: 'status', hidden: flash === '' }, flash);
    const say = (message: string) => {
      result.textContent = message;
      result.toggleAttribute('hidden', message === '');
    };
    const save = button('Save and publish', 'm-btn m-btn-primary', () => {
      const texts = read();
      if (!showErrors(checkTexts(texts as unknown as Record<string, unknown>))) return;
      if (busy) return;
      busy = true;
      save.disabled = true;
      say('');
      saveTexts(ctx.db, texts).then(async () => {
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

    /** A text as the pages set it: the names of the whole form in <i>, the rest as text. */
    const set = (text: string, names: string[]) => pieces(text, names).map((p) => (p.latin ? h('i', {}, p.text) : p.text));

    function paint() {
      const now = read();
      const names = italicNames(now);
      previewEl.replaceChildren(
        h('p', { class: 'm-pvline' }, h('span', { class: 'm-req' }, 'Tagline '), ...set(now.heroTag, names)),
        h('p', { class: 'm-pvline' }, h('span', { class: 'm-req' }, 'Mission '), ...set(now.missionText, names)),
        h('p', { class: 'm-pvline' }, h('span', { class: 'm-req' }, 'Research lead '), ...set(now.researchLead, names)),
        ...now.questions.map((q, i) => h('p', { class: 'm-pvline' },
          h('span', { class: 'm-req' }, `Question ${i + 1} `), h('strong', {}, q.title), ' ', ...set(q.text, names),
          ' ', h('span', { class: 'm-req' }, 'Species: '), ...q.species.flatMap((name, k) => [k > 0 && ', ', h('i', {}, name)]))),
        h('p', { class: 'm-pvline' }, h('span', { class: 'm-req' }, 'Study systems '),
          ...now.systems.flatMap((s, k) => [k > 0 && ' · ', s.name, s.latin !== '' && ' (', s.latin !== '' && h('i', {}, s.latin), s.latin !== '' && ')'])),
      );
      const changes = textsChanges(live!.live, now);
      changesEl.replaceChildren(...(changes.length > 0
        ? changes.map(([label, before, after]) => h('li', {}, h('strong', {}, `${label}: `), h('span', { class: 'm-old' }, before), ' → ', h('span', { class: 'm-new' }, after)))
        : [h('li', {}, 'Nothing: the form holds what the site shows.')]));
      dirty = JSON.stringify(now) !== JSON.stringify(start);
      save.disabled = busy || !dirty;
    }
    function changed() {
      say('');
      showErrors({});   // a message stays only until the form is touched again
      paint();
    }

    const field = (label: string, control: HTMLElement, hint = '', err?: HTMLElement) =>
      h('label', { class: 'm-label' }, h('span', {}, label), control, hint !== '' && h('span', { class: 'm-hint' }, hint), err ?? false);
    const group = (legend: string, hint: string, ...kids: Array<Node | false>) =>
      h('fieldset', { class: 'm-links m-factset' }, h('legend', { class: 'm-subhead' }, legend), hint !== '' && h('p', { class: 'm-hint' }, hint), ...kids);
    const MARK = 'A Latin name is marked with stars, as *Hordeum spontaneum*, and is then set in italics.';

    const form = h('form', { class: 'm-facts', novalidate: true },
      h('p', { class: 'm-small' }, saved === null
        ? 'Nothing was saved here yet: the form holds what the site shows now.'
        : waiting
          ? 'The form holds what was saved last. The site does not show all of it yet: it follows at its next update, within the hour.'
          : 'The form holds what was saved last, and the site shows it.'),
      h('p', { class: 'm-small' },
        'Italics on these pages mean the Latin name of a species, and nothing else. A name is in italics when it is a species of a question, the Latin name of a study system, or marked in a text with stars; it is then in italics wherever it stands. A heading and a common name are written without italics, so they cannot hold such a name.'),
      group('Home page', '',
        field('Title over the wheat field', c.heroTitle, '', errs.heroTitle),
        field('Tagline under it', c.heroTag, MARK, errs.heroTag),
        field('Mission: heading', c.missionTitle, '', errs.missionTitle),
        field('Mission: text', c.missionText, `One paragraph. ${MARK}`, errs.missionText)),
      group('Research page: the head', '',
        field('Title', c.researchTitle, '', errs.researchTitle),
        field('Lead under the title', c.researchLead, `One paragraph. ${MARK}`, errs.researchLead)),
      group('Research page: the three questions', `Each question is a card with a picture. The pictures stay with their place: the first card shows the tree, the second the seedling, the third the ears of wheat.`,
        ...c.questions.flatMap((q, i) => [
          h('p', { class: 'caption' }, `Question ${i + 1}`),
          field('Title', q.title),
          field('Text', q.text, `One paragraph of ${TEXTS_MAX.questionTextMin} to ${TEXTS_MAX.questionText} characters. ${MARK}`),
          field('Species', q.species, `${TEXTS_MAX.speciesMin} to ${TEXTS_MAX.species} Latin names of two words, separated by commas. They are the small labels under the text.`),
        ]),
        errs.questions),
      group('Research page: study systems', `${TEXTS_MAX.systemsMin} to ${TEXTS_MAX.systems} species the lab works with, in the order they are shown. The Latin name may stay empty.`,
        rowsEl, h('div', {}, add), errs.systems),
      h('div', { class: 'm-changes' }, h('p', { class: 'caption mb-1' }, 'How the texts are set'), previewEl),
      h('div', { class: 'm-changes' }, h('p', { class: 'caption mb-1' }, 'What a save changes on the site'), changesEl),
      h('div', { class: 'm-actions' }, save,
        button('Put back what the site shows', 'm-link', () => {
          write(live.live);
          changed();
        })),
      result);
    form.addEventListener('submit', (e) => e.preventDefault());
    form.addEventListener('input', changed);

    write(start);
    paint();
    root.replaceChildren(form);
  }

  return { refresh, hasUnsaved: () => dirty };
}
