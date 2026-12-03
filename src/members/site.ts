// The Site tab, for admins: what the public pages say, edited in forms. Each section is a form of
// its own. An edit is a public document in the database; the hourly update job checks it again
// and writes it into the repository, and the site is built from there (docs/members-sync.md).
import { h } from './dom';
import { mountFacts } from './siteFacts';
import { mountNews, type SiteContext } from './siteNews';

export type { SiteContext };

export function mountSite(root: HTMLElement, ctx: SiteContext) {
  const newsRoot = h('div');
  const factsRoot = h('div');
  root.replaceChildren(
    h('section', { class: 'm-group' }, h('h2', { class: 'm-grouphead' }, 'News'), newsRoot),
    h('section', { class: 'm-group' },
      h('h2', { class: 'm-grouphead' }, 'Shared facts'),
      h('p', { class: 'm-small' }, 'The names, the address, the menu and the institutes that the pages share. A save is public: there is no draft here.'),
      factsRoot),
  );
  const news = mountNews(newsRoot, ctx);
  const facts = mountFacts(factsRoot, ctx);
  return {
    /** Reload the sections. A section that holds typed input keeps it and is left as it is. */
    refresh: async () => {
      await Promise.all([news.hasUnsaved() ? null : news.refresh(), facts.hasUnsaved() ? null : facts.refresh()]);
    },
    /** A form of the tab holds input that is not stored. */
    hasUnsaved: () => news.hasUnsaved() || facts.hasUnsaved(),
  };
}
