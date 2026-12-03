// The Site tab, for admins: what the public pages say, edited in forms. Each section is a form of
// its own. An edit is a public document in the database; the hourly update job checks it again
// and writes it into the repository, and the site is built from there (docs/members-sync.md).
import { h } from './dom';
import { mountNews, type SiteContext } from './siteNews';

export type { SiteContext };

export function mountSite(root: HTMLElement, ctx: SiteContext) {
  const newsRoot = h('div');
  root.replaceChildren(
    h('section', { class: 'm-group' }, h('h2', { class: 'm-grouphead' }, 'News'), newsRoot),
  );
  const news = mountNews(newsRoot, ctx);
  return {
    refresh: () => news.refresh(),
    /** A form of the tab holds input that is not stored. */
    hasUnsaved: () => news.hasUnsaved(),
  };
}
