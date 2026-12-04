// The Site tab, for admins: what the public pages say, edited in forms. Each section is a form of
// its own. An edit is a public document in the database; the hourly update job checks it again
// and writes it into the repository, and the site is built from there (docs/members-sync.md).
import { h } from './dom';
import { mountFacts } from './siteFacts';
import { mountNews, type SiteContext } from './siteNews';
import { mountPapers } from './sitePapers';
import { mountTexts } from './siteTexts';

export type { SiteContext };

export function mountSite(root: HTMLElement, ctx: SiteContext) {
  const newsRoot = h('div');
  const factsRoot = h('div');
  const textsRoot = h('div');
  const papersRoot = h('div');
  root.replaceChildren(
    h('section', { class: 'm-group' }, h('h2', { class: 'm-grouphead' }, 'News'), newsRoot),
    h('section', { class: 'm-group' },
      h('h2', { class: 'm-grouphead' }, 'Shared facts'),
      h('p', { class: 'm-small' }, 'The names, the address, the menu and the institutes that the pages share. A save is public: there is no draft here.'),
      factsRoot),
    h('section', { class: 'm-group' },
      h('h2', { class: 'm-grouphead' }, 'Page texts'),
      h('p', { class: 'm-small' }, 'The texts of the home page and of the Research page. A save is public: there is no draft here.'),
      textsRoot),
    h('section', { class: 'm-group' }, h('h2', { class: 'm-grouphead' }, 'Publications'), papersRoot),
  );
  const news = mountNews(newsRoot, ctx);
  const facts = mountFacts(factsRoot, ctx);
  const texts = mountTexts(textsRoot, ctx);
  const papers = mountPapers(papersRoot, ctx);
  const sections = [news, facts, texts, papers];
  return {
    /** Reload the sections. A section that holds typed input keeps it and is left as it is. */
    refresh: async () => {
      await Promise.all(sections.map((section) => (section.hasUnsaved() ? null : section.refresh())));
    },
    /** A form of the tab holds input that is not stored. */
    hasUnsaved: () => sections.some((section) => section.hasUnsaved()),
  };
}
