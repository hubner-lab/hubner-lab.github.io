// The "Publications" section of the Site tab. The list of the Publications page is refreshed by
// a job (scripts/publications.py); what the job cannot decide, an admin answers here:
//   - a paper that waits: "ours" puts it onto the list, "not ours" leaves it out for good;
//   - a paper the job does not find: its DOI is added by hand;
//   - a paper of the list that should not be shown: it is left out of the page, and kept.
// Every answer is one public document (`pub_decisions`). The update job copies the answers into
// the repository and carries them out, so nothing here changes the site at once. The section
// reads two things: the answers in the database, and /members/papers.json, which is what the
// built site knows (the waiting papers, the list, and the answers it was built with). Every
// string that came from the database or a file goes into the page as text.
import { formatDay } from '../lib/feed';
import { button, h } from './dom';
import { DECISION_KINDS, findTerms, hideRef, isDecisionRef, parseDoi, type DecisionKind } from './siteLimits';
import type { SiteContext } from './site';
import {
  deleteDecision, loadDecisions, loadPapersInfo, saveDecision, type DecisionRow, type ListedPaper, type PapersInfo, type WaitingPaper,
} from './siteStore';

const KIND_LABEL: Record<DecisionKind, string> = { accept: 'Ours', reject: 'Not ours', add: 'Added by DOI', hide: 'Not shown' };
type Part = 'waiting' | 'add' | 'listed' | 'answers';
const NEXT = 'at the next update of the site, within the hour';

/** "Ours" and "not ours" are one answer about one paper: the two kinds stand for each other here. */
const sameAnswer = (a: DecisionKind, b: DecisionKind) => a === b || (a !== 'add' && a !== 'hide' && b !== 'add' && b !== 'hide');

export function mountPapers(root: HTMLElement, ctx: SiteContext) {
  let answers: DecisionRow[] = [];
  let info: PapersInfo | null = null;
  let busy = false;
  /** What stands in the search box and in the DOI box: kept when the section is drawn again. */
  let query = '';
  let doiText = '';
  /** One line under the heading of the part an action just changed. */
  let flash: { part: Part; text: string; failed: boolean } | null = null;

  async function refresh() {
    try {
      [answers, info] = await Promise.all([loadDecisions(ctx.db), loadPapersInfo(ctx.papersUrl)]);
      render();
    } catch (e) {
      ctx.onError(e);
    }
  }

  /** Run one action on the database, say what it did, and read everything again. */
  async function run(part: Part, action: () => Promise<string>) {
    if (busy) return;
    busy = true;
    flash = null;
    root.setAttribute('aria-busy', 'true');
    try {
      flash = { part, text: await action(), failed: false };
    } catch (e) {
      ctx.onError(e);
      flash = { part, text: ctx.describe(e) ?? 'Something went wrong. Try again.', failed: true };
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      await refresh();
    }
  }

  const answerFor = (kinds: DecisionKind[], ref: string) => answers.find((a) => kinds.includes(a.kind) && a.ref === ref);
  /** The record of the list that a reference names, as the built site knows it. */
  function listedBy(ref: string): ListedPaper | undefined {
    if (info === null) return undefined;
    if (ref.startsWith('doi:')) return info.listed.find((p) => p.doi === ref.slice(4));
    if (ref.startsWith('oa:')) return info.listed.find((p) => p.openalex === ref.slice(3));
    return info.listed.find((p) => `t:${p.key}` === ref);
  }
  /** The site was built with this answer. */
  const onSite = (a: DecisionRow) => info !== null && info.decisions[a.kind].includes(a.ref);
  const said = (part: Part) =>
    flash?.part === part && h('p', { class: flash.failed ? 'm-err' : 'm-flash', role: flash.failed ? 'alert' : 'status' }, flash.text);
  const undo = (a: DecisionRow, question: string, done: string, part: Part, label = 'Take the answer back') =>
    button(label, 'm-link', () => {
      if (question !== '' && !confirm(question)) return;
      void run(part, async () => {
        await deleteDecision(ctx.db, a.id);
        return done;
      });
    });

  // ---------------------------------------------------------------- the head

  function head() {
    const late = answers.filter((a) => !onSite(a) && a.decidedAt !== null && Date.now() - a.decidedAt.toMillis() > ctx.waitWarnMs);
    // An answer the site was built with and the database no longer holds was taken back.
    const gone = info === null ? 0 : DECISION_KINDS.reduce(
      (n, kind) => n + info!.decisions[kind].filter((ref) => !answers.some((a) => a.ref === ref && sameAnswer(a.kind, kind))).length, 0);
    return h('div', { class: 'mb-6' },
      h('p', { class: 'm-small' },
        'The list of the Publications page is refreshed once a day from the ORCID record of the principal investigator and from OpenAlex. ',
        `A paper the job cannot place by itself waits here for an answer. An answer is carried out ${NEXT}. `,
        h('a', { class: 'm-link', href: ctx.syncWorkflow, target: '_blank', rel: 'noopener noreferrer' }, 'Update now'),
        ' opens the update job on GitHub; press "Run workflow" there to skip the wait.'),
      late.length > 0 && h('div', { class: 'm-note m-error mt-4', role: 'alert' },
        h('strong', {}, `${late.length} ${late.length > 1 ? 'answers have' : 'answer has'} waited more than 90 minutes for the site.`),
        h('span', {}, 'The update job may have failed. Open it with "Update now" and check the last run.')),
      gone > 2 && h('div', { class: 'm-note m-error mt-4', role: 'alert' },
        h('strong', {}, `${gone} answers were taken back since the site was last updated.`),
        h('span', {}, 'By itself the update job takes back two in one run at most, so it will stop. Open it with "Update now" and run it by hand with "allow_shrink" ticked.')),
    );
  }

  // ---------------------------------------------------------------- papers that wait

  function waitingEl(w: WaitingPaper) {
    const answer = answerFor(['accept', 'reject'], w.ref) ?? answerFor(['add'], w.ref);
    const names: Array<Node | string> = w.authors.flatMap((a, i) => [i > 0 ? ', ' : '', a.lab ? h('strong', {}, a.name) : a.name]);
    const answerable = isDecisionRef('accept', w.ref);
    let state: Array<Node | string>;
    if (answer === undefined) {
      state = answerable
        ? [button('Ours, add it', 'm-btn m-btn-primary', () => void run('waiting', async () => {
          await saveDecision(ctx.db, 'accept', w.ref, w.title);
          return `Answered "ours": "${w.title}" goes onto the list ${NEXT}.`;
        })),
        button('Not ours', 'm-btn', () => void run('waiting', async () => {
          await saveDecision(ctx.db, 'reject', w.ref, w.title);
          return `Answered "not ours": "${w.title}" leaves this list ${NEXT}, and the job does not ask about it again.`;
        }))]
        : [h('span', { class: 'm-small' }, 'This paper cannot be answered from here. Tell the owner of the site.')];
    } else {
      const text = answer.kind === 'reject'
        ? `You answered "not ours". It leaves this list ${NEXT}.`
        : onSite(answer)
          ? 'You answered "ours", and the update job could not put it onto the list: the reason is above.'
          : `You answered "ours". It goes onto the list ${NEXT}.`;
      state = [h('span', { class: 'm-small' }, text), undo(answer, '', `The answer was taken back: "${w.title}" waits again.`, 'waiting')];
    }
    return h('div', { class: 'm-row m-paper', 'data-waiting': w.ref },
      h('p', { class: 'm-papertitle' }, w.title, ' ', h('span', { class: 'm-req' }, [String(w.year), w.venue].filter(Boolean).join(' · '))),
      names.length > 0 && h('p', { class: 'm-small' }, ...names),
      h('p', { class: 'm-small' }, `It waits because ${w.reason}.`),
      w.url !== '' && h('p', { class: 'm-small' }, h('a', { class: 'm-link', href: w.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open the paper')),
      h('div', { class: 'm-actions' }, ...state));
  }

  function waitingPart(papers: WaitingPaper[]) {
    return h('div', { class: 'm-part' },
      h('h3', { class: 'm-subhead' }, 'Waiting for an answer'),
      said('waiting'),
      papers.length === 0 && h('p', { class: 'm-small' }, 'No paper waits for an answer.'),
      ...papers.map(waitingEl),
      papers.length > 0 && h('p', { class: 'm-hint' }, 'Names in bold are lab members. "Not ours" is also the answer for a paper that is on the list already under another title.'));
  }

  // ---------------------------------------------------------------- a DOI added by hand

  function addPart() {
    const input = h('input', {
      class: 'm-input', type: 'text', placeholder: '10.1111/eva.12367', autocomplete: 'off', spellcheck: 'false', inputmode: 'url', 'aria-label': 'DOI of the paper', 'data-doi': true,
    });
    input.value = doiText;
    const err = h('span', { class: 'm-err', role: 'alert', hidden: true });
    const fail = (message: string) => {
      err.textContent = message;
      err.toggleAttribute('hidden', message === '');
      input.setAttribute('aria-invalid', message === '' ? 'false' : 'true');
    };
    const add = () => {
      const doi = parseDoi(input.value);
      if (doi === null) {
        fail('This is not a DOI. A DOI starts with "10." and has a stroke in it, for example 10.1111/eva.12367. The address of the paper at doi.org works as well.');
        return;
      }
      const ref = `doi:${doi}`;
      const listed = listedBy(ref);
      if (listed) {
        fail(`This paper is on the list already: "${listed.title}" (${listed.year}).`);
        return;
      }
      if (answerFor(['add'], ref)) {
        fail('This DOI was added already: it is among the answers below.');
        return;
      }
      const waits = info?.waiting.find((w) => w.ref === ref);
      void run('add', async () => {
        await saveDecision(ctx.db, 'add', ref, waits?.title ?? doi);
        doiText = '';
        return waits
          ? `"${waits.title}" waits above: it goes onto the list ${NEXT}.`
          : `Added. The update job looks the DOI up and puts its paper onto the list ${NEXT}.`;
      });
    };
    input.addEventListener('input', () => {
      doiText = input.value;
      fail('');
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      add();
    });
    return h('div', { class: 'm-part' },
      h('h3', { class: 'm-subhead' }, 'Add a paper by its DOI'),
      h('p', { class: 'm-small' }, 'For a paper the daily refresh does not find. The update job asks OpenAlex, then the registry of the DOI, for its title, authors, year and journal.'),
      said('add'),
      h('div', { class: 'm-doirow' }, input, button('Add', 'm-btn', add)),
      err);
  }

  // ---------------------------------------------------------------- the list

  function listedPart(listed: ListedPaper[], siteHides: string[]) {
    const out = new Map(answers.filter((a) => a.kind === 'hide').map((a) => [a.ref, a]));
    const total = h('p', { class: 'm-hint' });
    const isOut = (p: ListedPaper) => out.has(`t:${p.key}`);
    // A paper that is not shown stands first, so that "Show again" is found without a search.
    const rows = [...listed.filter(isOut), ...listed.filter((p) => !isOut(p))].map((p) => {
      const ref = hideRef(p.key);
      const answer = ref === null ? undefined : out.get(ref);
      const siteHidesIt = ref !== null && siteHides.includes(ref);
      const note = answer && !siteHidesIt ? `The site still shows it: it goes ${NEXT}.` : !answer && siteHidesIt ? `Shown again ${NEXT}.` : '';
      let action: Node | null = null;
      if (answer) {
        action = h('span', { class: 'm-paperdo' }, h('span', { class: 'm-badge' }, 'Not shown'),
          undo(answer, '', `"${p.title}" is shown again ${NEXT}.`, 'listed', 'Show again'));
      } else if (ref !== null) {
        action = button('Hide', 'm-link', () => void run('listed', async () => {
          await saveDecision(ctx.db, 'hide', ref, p.title);
          return `"${p.title}" leaves the Publications page ${NEXT}. It stays in the list file: "Show again" brings it back.`;
        }));
      }
      return h('li', { class: 'm-paperline', 'data-key': p.key, 'data-text': p.find },
        h('span', { class: 'm-papername' }, p.title, ' ', h('span', { class: 'm-req' }, [String(p.year), p.who].filter(Boolean).join(' · ')),
          note !== '' && h('span', { class: 'm-hint m-paperstate' }, note)),
        action);
    });
    const count = () => {
      const terms = findTerms(query);
      let shown = 0;
      for (const row of rows) {
        const text = row.getAttribute('data-text') ?? '';
        const hit = terms.every((term) => text.includes(term));
        row.toggleAttribute('hidden', !hit);
        if (hit) shown += 1;
      }
      const notShown = out.size > 0 ? `, ${[...out.keys()].filter((ref) => listedBy(ref)).length} not shown on the page` : '';
      total.textContent = terms.length > 0 ? `${shown} of ${rows.length} papers match.` : `${rows.length} papers${notShown}.`;
    };
    const search = h('input', { class: 'm-input', type: 'search', placeholder: 'A word of the title, an author, a year', autocomplete: 'off', 'aria-label': 'Find a paper of the list', 'data-find': true });
    search.value = query;
    search.addEventListener('input', () => {
      query = search.value;
      count();
    });
    count();
    return h('div', { class: 'm-part' },
      h('h3', { class: 'm-subhead' }, 'Papers on the list'),
      h('p', { class: 'm-small' }, '"Hide" takes a paper off the Publications page, the home page and the totals. Nothing is deleted: the paper stays in the list file, and "Show again" brings it back.'),
      said('listed'),
      h('div', { class: 'm-doirow' }, search),
      total,
      h('ul', { class: 'm-paperlist' }, ...rows));
  }

  // ---------------------------------------------------------------- the answers given so far

  function answerEl(a: DecisionRow) {
    const listed = listedBy(a.ref);
    const waits = info?.waiting.some((w) => w.ref === a.ref) ?? false;
    const unresolved = a.kind === 'add' ? info?.unresolved.find((u) => `doi:${u.doi}` === a.ref) : undefined;
    let state: string;
    let question: string;
    let done = 'The answer was taken back.';
    if (a.kind === 'hide') {
      state = 'No paper of the list has this title any more, so this answer does nothing.';
      question = '';
    } else if (listed && a.kind !== 'reject') {
      state = 'The paper is on the list.';
      question = 'Take this answer back? The paper is on the list and stays there. To take it off the page, use "Hide" in the list above.';
    } else if (a.kind === 'reject') {
      state = waits ? `The paper leaves the waiting list ${NEXT}.` : 'The paper is left out, and the job does not ask about it again.';
      question = waits ? '' : 'Take this answer back? The paper comes back to the waiting list with the next daily refresh of the publications.';
      if (!waits) done = 'The answer was taken back. The paper comes back to the waiting list with the next daily refresh.';
    } else if (a.kind === 'accept') {
      state = waits && onSite(a) ? 'The update job could not put the paper onto the list: its reason is in the waiting list above.' : `The paper goes onto the list ${NEXT}.`;
      question = '';
    } else if (unresolved) {
      state = `Not on the list: ${unresolved.reason}. The job asks again once a day; take the answer back to stop it.`;
      question = '';
    } else {
      state = waits ? `The paper waits above and goes onto the list ${NEXT}.` : `The update job looks the DOI up ${NEXT}.`;
      question = '';
    }
    const day = a.decidedAt === null ? '' : formatDay(a.decidedAt.toDate().toISOString().slice(0, 10));
    // The paper by its title once the site knows it; until then by the label of the answer, which for an added DOI is the DOI.
    const name = listed?.title ?? (a.title || a.ref);
    const doi = a.kind === 'add' && name !== a.ref.slice(4) ? a.ref.slice(4) : '';
    return h('div', { class: 'm-row m-paper', 'data-answer': a.id },
      h('p', { class: 'm-papertitle' },
        h('span', { class: 'm-badge' }, KIND_LABEL[a.kind]), ' ', name, ' ', h('span', { class: 'm-req' }, [doi, day].filter(Boolean).join(' · '))),
      h('div', { class: 'm-actions' }, h('span', { class: 'm-small' }, state), undo(a, question, done, 'answers')));
  }

  function answersPart() {
    // A paper that is not shown has its "Show again" in the list; it is repeated here only when the list no longer has it.
    const rows = answers.filter((a) => a.kind !== 'hide' || !listedBy(a.ref));
    return h('div', { class: 'm-part' },
      h('h3', { class: 'm-subhead' }, 'Answers'),
      said('answers'),
      rows.length === 0 && h('p', { class: 'm-small' }, 'No answer was given yet.'),
      ...rows.map(answerEl));
  }

  function render() {
    const parts: Array<HTMLElement | false> = info === null
      ? [head(), h('p', { class: 'm-small' }, 'The site\'s own list of papers could not be read, so only the answers are shown. Reload the page.'), answersPart()]
      : [head(), waitingPart(info.waiting), addPart(), listedPart(info.listed, info.decisions.hide), answersPart()];
    // replaceChildren would write a `false` as the word: only elements go in.
    root.replaceChildren(...parts.filter((part): part is HTMLElement => part !== false));
    root.classList.add('m-papers');
  }

  return { refresh, hasUnsaved: () => doiText.trim() !== '' };
}
