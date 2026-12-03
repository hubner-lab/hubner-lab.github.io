// The News section of the Site tab: the list of posts, the form of a post with its preview, and
// the posts still written by hand in the repository. Every string that came from the database or
// a file goes in as text; the preview is built from the nodes of src/lib/richtext.ts, the parser
// the page of a post uses, so the preview and the page cannot drift apart.
import { Timestamp, type Firestore } from 'firebase/firestore/lite';
import { formatDay } from '../lib/feed';
import { parseBlocks, type Block, type Inline } from '../lib/richtext';
import { button, h } from './dom';
import {
  isNewsDay, isNewsSlug, NEWS_KEYS, NEWS_MAX, NEWS_STATE_LABEL, NEWS_YEARS, newsContent, newsSlug, newsState, normalizeBody,
  validateNews, type NewsKey, type NewsState, type NewsValues,
} from './siteLimits';
import {
  adoptNews, deleteNews, loadNews, loadSiteInfo, publishNews, saveNews, StalePostError, unpublishNews, valuesOf,
  type HandwrittenPost, type NewsRow, type SiteInfo,
} from './siteStore';

export interface SiteContext {
  db: Firestore;
  /** The address of /members/site.json. */
  siteUrl: string;
  /** The page of the update job on GitHub. */
  syncWorkflow: string;
  /** How long a published change may wait for the site before the tab warns. */
  waitWarnMs: number;
  onError: (e: unknown) => void;
  /** The sentence `onError` shows for this error, so a form can repeat it next to its buttons. */
  describe: (e: unknown) => string | null;
  /** An empty element with the look of a post's text (Prose), to copy for a preview. */
  prose: Element | null;
}

const NEW = ' new';   // never an id: an id has no space
const BADGE: Record<NewsState, string> = { draft: '', published: 'm-approved', changed: 'm-pending', unpublished: '' };
const LABELS: Record<NewsKey, string> = { title: 'Title', date: 'Day', summary: 'Summary', tags: 'Tags', body: 'Text' };

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const dayLabel = (day: string) => (isNewsDay(day) ? formatDay(day) : day || 'no day');

// ---------------------------------------------------------------- the preview

function inlineNodes(nodes: Inline[]): Array<Node | string> {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text': return node.text;
      case 'break': return h('br');
      case 'strong': return h('strong', {}, ...inlineNodes(node.children));
      case 'em': return h('em', {}, ...inlineNodes(node.children));
      // In the preview a link opens beside the form, so that following it does not lose the form.
      case 'link': return h('a', { href: node.href, target: '_blank', rel: 'noopener noreferrer' }, ...inlineNodes(node.children));
    }
  });
}

/** The paragraphs and lists of a text as elements: what RichText.astro writes on the page. */
export function blockNodes(blocks: Block[]): Node[] {
  return blocks.map((block) => {
    if (block.type === 'p') return h('p', {}, ...inlineNodes(block.children));
    const items = block.items.map((item) => h('li', {}, ...inlineNodes(item)));
    return block.type === 'ul' ? h('ul', {}, ...items) : h('ol', { start: block.start === 1 ? undefined : String(block.start) }, ...items);
  });
}

// ---------------------------------------------------------------- the section

export function mountNews(root: HTMLElement, ctx: SiteContext) {
  let rows: NewsRow[] = [];
  let info: SiteInfo | null = null;
  /** The post whose form is open: an id, NEW, or none. One form at a time. */
  let openId: string | null = null;
  /** The open form holds input that is not stored. */
  let dirty = false;
  let busy = false;
  /** One line on the row an action just changed. */
  let flash: { id: string; text: string } | null = null;

  async function refresh() {
    try {
      [rows, info] = await Promise.all([loadNews(ctx.db), loadSiteInfo(ctx.siteUrl)]);
      if (openId !== null && openId !== NEW && !rows.some((r) => r.id === openId)) openId = null;
      render();
    } catch (e) {
      ctx.onError(e);
    }
  }

  /** Every address in use but the post's own: the files of the site and the other posts here. */
  const taken = (id: string | null) =>
    new Set([...(info?.news.slugs ?? []), ...rows.filter((r) => r.id !== id).map((r) => str(r.post.slug)).filter(Boolean)]);

  const stateOf = (r: NewsRow) => newsState(r.post.status, r.rev, r.published ? str(r.published.rev) : null);
  /** Published, and the site does not show this version yet. */
  const waiting = (r: NewsRow) => !!r.published && info !== null && info.news.synced[r.id] !== r.published.rev;
  /** No longer published, and the site still shows it. */
  const lingering = (r: NewsRow) => !r.published && info !== null && Object.hasOwn(info.news.synced, r.id);

  /** Run one action on the database, then reload the list. A failure leaves the form as it is. */
  async function run(action: () => Promise<void>, say: (message: string) => void) {
    if (busy) return;
    busy = true;
    flash = null;
    say('');
    root.setAttribute('aria-busy', 'true');
    let reload = true;
    try {
      await action();
    } catch (e) {
      if (e instanceof StalePostError) {
        dirty = false;
        alert('This post was changed or deleted by somebody else after you opened it. The list was reloaded: open the post again.');
      } else {
        reload = false;
        ctx.onError(e);
        say(ctx.describe(e) ?? 'Something went wrong. Try again.');
      }
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      if (reload) await refresh();
    }
  }

  function openForm(id: string | null) {
    if (dirty && !confirm('Discard what you typed in the open form?')) return;
    dirty = false;
    flash = null;
    openId = id;
    render();
  }

  function head() {
    const late = rows.filter(
      (r) => waiting(r) && r.published!.publishedAt instanceof Timestamp && Date.now() - r.published!.publishedAt.toMillis() > ctx.waitWarnMs,
    );
    return h(
      'div', { class: 'mb-6' },
      h('p', { class: 'm-small' },
        'Write a post, keep it as a draft while you work on it, and publish it when it is ready. A published post reaches the site by itself within the hour. ',
        h('a', { class: 'm-link', href: ctx.syncWorkflow, target: '_blank', rel: 'noopener noreferrer' }, 'Publish now'),
        ' opens the update job on GitHub; press "Run workflow" there to skip the wait.'),
      late.length > 0 && h('div', { class: 'm-note m-error mt-4', role: 'alert' },
        h('strong', {}, `${late.length} published ${late.length > 1 ? 'posts have' : 'post has'} waited more than 90 minutes for the site.`),
        h('span', {}, 'The update job may have failed. Open it with "Publish now" and check the last run.')),
    );
  }

  function render() {
    const adopted = new Set(rows.map((r) => str(r.post.slug)).filter(Boolean));
    const byHand = (info?.news.handwritten ?? []).filter((p) => !adopted.has(p.slug));
    // replaceChildren would write a `false` as the word: only elements go in.
    const parts: Array<HTMLElement | false> = [
      head(),
      h('div', { class: 'm-add' },
        openId === NEW
          ? h('div', { class: 'm-row m-newsrow' }, h('p', { class: 'm-rowhead m-hwhead' }, h('span', { class: 'm-rowname' }, 'New post')), postForm(null))
          : button('New post', 'm-btn', () => openForm(NEW))),
      h('div', { class: 'mt-6' },
        rows.length === 0 && h('p', { class: 'm-small' }, 'No posts in the portal yet.'),
        ...rows.map(rowEl)),
      info === null && h('p', { class: 'm-small mt-6' }, 'The site\'s own list of posts could not be read, so a post cannot be given an address now. Reload the page.'),
      byHand.length > 0 && h('div', { class: 'm-hw' },
        h('h3', { class: 'm-subhead' }, 'Written by hand'),
        h('p', { class: 'm-small' }, 'Posts that are files in the repository. Move one into the portal to edit it here; its address stays the same.'),
        ...byHand.map(handwrittenEl)),
    ];
    root.replaceChildren(...parts.filter((part): part is HTMLElement => part !== false));
    if (flash) root.querySelector(`[data-post="${CSS.escape(flash.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function rowEl(r: NewsRow) {
    const state = stateOf(r);
    const isOpen = openId === r.id;
    const where = state === 'draft' ? '' : waiting(r) ? ' · waiting for the site' : lingering(r) ? ' · still on the site until its next update' : r.published ? ' · on the site' : '';
    const summary = h('button', { type: 'button', class: 'm-rowhead', 'aria-expanded': String(isOpen) },
      h('span', { class: 'm-rowname' }, str(r.post.title) || '(no title)', ' ', h('span', { class: 'm-req' }, `${dayLabel(str(r.post.date))}${where}`)),
      h('span', { class: `m-badge ${BADGE[state]}` }, NEWS_STATE_LABEL[state]));
    summary.addEventListener('click', () => openForm(isOpen ? null : r.id));
    const wrap = h('div', { class: `m-row${isOpen ? ' m-newsrow' : ''}`, 'data-post': r.id }, summary);
    if (flash?.id === r.id) wrap.append(h('p', { class: 'm-flash', role: 'status' }, flash.text));
    if (isOpen) wrap.append(postForm(r));
    return wrap;
  }

  /** The form of a post. `r` is null for a post that does not exist yet. */
  function postForm(r: NewsRow | null): HTMLElement {
    const state: NewsState | null = r ? stateOf(r) : null;
    const stored: NewsValues = r ? valuesOf(r.post) : { title: '', date: today(), summary: '', tags: '', body: '' };
    const seen = r && r.post.updatedAt instanceof Timestamp ? r.post.updatedAt : null;
    const slug = r ? str(r.post.slug) : '';

    const controls = {
      title: h('input', { class: 'm-input', type: 'text', name: 'title', maxlength: String(NEWS_MAX.title), autocomplete: 'off' }),
      date: h('input', { class: 'm-input', type: 'date', name: 'date', min: `${NEWS_YEARS[0]}-01-01`, max: `${NEWS_YEARS[1]}-12-31` }),
      summary: h('input', { class: 'm-input', type: 'text', name: 'summary', maxlength: String(NEWS_MAX.summary), autocomplete: 'off' }),
      tags: h('input', { class: 'm-input', type: 'text', name: 'tags', maxlength: String(NEWS_MAX.tags), placeholder: 'field work, wild barley', autocomplete: 'off' }),
      body: h('textarea', { class: 'm-input m-text', name: 'body', maxlength: String(NEWS_MAX.body), rows: '14' }),
    };
    for (const k of NEWS_KEYS) controls[k].value = stored[k];
    const counts = { title: h('span', { class: 'm-count' }), summary: h('span', { class: 'm-count' }), tags: h('span', { class: 'm-count' }), body: h('span', { class: 'm-count' }) };
    const errs = Object.fromEntries(NEWS_KEYS.map((k) => [k, h('span', { class: 'm-err', hidden: true })])) as Record<NewsKey, HTMLElement>;

    const read = (): NewsValues => newsContent(Object.fromEntries(NEWS_KEYS.map((k) => [k, controls[k].value])) as NewsValues);

    const preview = (ctx.prose?.cloneNode(false) as HTMLElement | undefined) ?? h('div');
    const address = h('p', { class: 'm-hint' });
    const paint = () => {
      const v = read();
      for (const k of ['title', 'summary', 'tags', 'body'] as const) counts[k].textContent = `${[...v[k]].length} / ${NEWS_MAX[k]}`;
      const blocks = parseBlocks(normalizeBody(controls.body.value));
      preview.replaceChildren(...(blocks.length > 0 ? blockNodes(blocks) : [h('p', { class: 'm-hint' }, 'The text of the post appears here as the site will show it.')]));
      if (slug) address.textContent = `Address: /news/${slug}/ (set at the first publish; it does not change).`;
      else if (isNewsDay(v.date) && v.title !== '') address.textContent = `Address at the first publish: /news/${newsSlug(v.date, v.title, taken(r?.id ?? null))}/. It does not change afterwards.`;
      else address.textContent = 'The address of the post is made from its day and its title at the first publish, and does not change afterwards.';
    };

    const showErrors = (errors: Partial<Record<NewsKey, string>>) => {
      for (const k of NEWS_KEYS) {
        errs[k].textContent = errors[k] ?? '';
        errs[k].toggleAttribute('hidden', !errors[k]);
        controls[k].setAttribute('aria-invalid', errors[k] ? 'true' : 'false');
      }
      const first = NEWS_KEYS.find((k) => errors[k]);
      if (first) controls[first].focus();
      return first === undefined;
    };

    const result = h('p', { class: 'm-small', role: 'status', hidden: true });
    const say = (message: string) => {
      result.textContent = message;
      result.toggleAttribute('hidden', message === '');
    };

    const store = (publish: boolean) => {
      const content = read();
      if (!showErrors(validateNews(content, { publish }))) return;
      if (publish && !slug && info === null) {
        say('The site\'s own list of posts could not be read, so the post cannot be given an address now. Reload the page and publish again.');
        return;
      }
      void run(async () => {
        const id = publish
          ? await publishNews(ctx.db, r?.id ?? null, seen, content, () => newsSlug(content.date, content.title, taken(r?.id ?? null)))
          : await saveNews(ctx.db, r?.id ?? null, seen, content);
        dirty = false;
        openId = id;
        flash = {
          id,
          text: publish
            ? 'Published. The site shows it after its next update, within the hour.'
            : state === 'published' || state === 'changed'
              ? 'Saved. The site keeps showing the published version until you press "Save and publish".'
              : 'Saved. Nobody but the admins can see it.',
        };
      }, say);
    };

    // The update job never removes the last synced post by itself (an empty read is also what a
    // wrong project looks like): taking the only published post down needs one run by hand.
    const lastOne = !!r?.published && rows.filter((row) => row.published).length === 1;
    const byHandRun = ' It is the only published post of the portal, and the update job does not remove the last one by itself: open "Publish now", press "Run workflow" and tick allow_shrink.';

    const actions = h('div', { class: 'm-actions' },
      button(r ? 'Save' : 'Save draft', 'm-btn', () => store(false)),
      button('Save and publish', 'm-btn m-btn-primary', () => store(true)),
      r?.published ? button('Unpublish', 'm-link', () => {
        const lost = dirty ? ' What you typed and did not save is discarded.' : '';
        if (!confirm(`Take "${stored.title}" off the site? It disappears at the next site update. The post stays here and can be published again under the same address.${lastOne ? byHandRun : ''}${lost}`)) return;
        void run(async () => {
          await unpublishNews(ctx.db, r.id, seen);
          dirty = false;
          flash = { id: r.id, text: lastOne ? `Unpublished.${byHandRun}` : 'Unpublished. The site drops it at its next update.' };
        }, say);
      }) : null,
      r ? button('Delete', 'm-link', () => {
        const live = r.published ? ` It also disappears from the site at its next update.${lastOne ? byHandRun : ''}` : '';
        if (!confirm(`Delete "${stored.title}" for good?${live} This cannot be undone.`)) return;
        void run(async () => {
          await deleteNews(ctx.db, r.id);
          dirty = false;
          openId = null;
        }, say);
      }) : button('Cancel', 'm-link', () => openForm(null)),
    );

    const field = (k: NewsKey, hint: string, required = false) => h('label', { class: `m-label${k === 'date' ? ' m-year' : ''}` },
      h('span', {}, LABELS[k], required && ' ', required && h('span', { class: 'm-req' }, 'required')),
      controls[k],
      hint !== '' && h('span', { class: 'm-hint' }, hint),
      k !== 'date' && counts[k],
      errs[k]);

    const form = h('form', { class: 'm-rowbody m-newsform', novalidate: true },
      h('div', { class: 'm-newsfields' },
        field('title', '', true),
        field('date', 'The day the post is dated. The news is listed by it, newest first.', true),
        field('summary', 'One sentence. Shown under the title in the lists of the home and News pages, and in the feed.'),
        field('tags', 'Separated by commas.'),
        field('body', 'An empty line starts a new paragraph. A list: lines that start with "- " or with "1. ". **bold**, *italics*, a link as [words](https://…) or just the address. Pictures are not possible.'),
        address,
        actions,
        result),
      h('div', { class: 'm-newspreview' }, h('p', { class: 'caption mb-3' }, 'Preview'), preview));
    form.addEventListener('submit', (e) => e.preventDefault());
    form.addEventListener('input', () => {
      dirty = true;
      say('');
      paint();
    });
    paint();
    return form;
  }

  function handwrittenEl(p: HandwrittenPost) {
    const content = newsContent(p);
    const errors = validateNews(content, { publish: true });
    const why = !isNewsSlug(p.slug)
      ? 'Its file name is not a day followed by words (2026-04-08-some-words), so it cannot be moved from here.'
      : Object.keys(errors).length > 0
        ? `It cannot be moved from here: ${NEWS_KEYS.filter((k) => errors[k]).map((k) => `${LABELS[k]}: ${errors[k]}`).join(' ')}`
        : '';
    const result = h('p', { class: 'm-small', role: 'status', hidden: true });
    const say = (message: string) => {
      result.textContent = message;
      result.toggleAttribute('hidden', message === '');
    };
    return h('div', { class: 'm-row', 'data-handwritten': p.slug },
      h('div', { class: 'm-rowhead m-hwhead' },
        h('span', { class: 'm-rowname' }, p.title, ' ', h('span', { class: 'm-req' }, dayLabel(p.date))),
        h('span', { class: 'm-badge' }, 'File')),
      h('div', { class: 'm-rowbody' },
        why !== ''
          ? h('p', { class: 'm-small' }, why)
          : button('Move into the portal', 'm-btn', () => {
            if (dirty && !confirm('Discard what you typed in the open form?')) return;
            if (!confirm(`Move "${p.title}" into the portal? It stays published under the same address, and from then on it is edited here. Its text is kept as it is typed: a heading, a picture or a table written as Markdown would show as characters.`)) return;
            void run(async () => {
              const id = await adoptNews(ctx.db, p.slug, content);
              dirty = false;
              openId = null;
              flash = { id, text: 'Moved into the portal. The site takes it over at its next update; nothing changes for a reader.' };
            }, say);
          }),
        result));
  }

  return { refresh, hasUnsaved: () => dirty };
}
