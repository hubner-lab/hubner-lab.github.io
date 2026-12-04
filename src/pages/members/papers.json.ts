import type { APIRoute } from 'astro';
import decisions from '../../data/publications-decisions.json';
import pending from '../../data/publications-pending.json';
import records from '../../data/publications.json';
import { loadLabMatcher } from '../../lib/sources';
import { decisionsOf, paperLink, pendingOf, searchFold, splitAuthors, titleKey, type PublicationRecord } from '../../lib/publications';

// What the built site knows about its publications, for the Site tab of /members:
//   waiting     the papers the publications job did not list by itself, each with the reference
//               an answer names it by, its authors (a lab member marked) and the reason it waits;
//   unresolved  the DOIs an admin added that the job could not turn into a paper, with the reason;
//   listed      every record of the list, a hidden one included, by the key of its title, with
//               the DOI and the OpenAlex id the job knows it by, its first author (`who`) and
//               the text the tab's search box looks in (`find`: title, authors and year, folded
//               as the search of the Publications page folds them);
//   decisions   the answers this build was made with: the tab compares them with the answers
//               in the database to tell "answered" from "on the site".
// Nothing here is new information: the list, the waiting file and the answers are files of the
// public repository. The names and the search text are worked out here, at build time, so that
// the script of /members does not load the publications library: a module shared with the
// script of the Publications page would become a file of its own, and that public page would
// load two files more.
/** The stored link of a waiting paper as it is, when it is a web address: the tab links to it. */
function webAddress(url: string): string {
  try {
    const link = new URL(url.trim());
    return link.protocol === 'https:' || link.protocol === 'http:' ? link.href : '';
  } catch {
    return '';
  }
}

export const GET: APIRoute = async () => {
  const isLab = await loadLabMatcher();
  const waits = pendingOf(pending);
  const body = {
    v: 1,
    waiting: waits.papers.map((paper) => ({
      ref: paper.ref,
      year: paper.year,
      title: paper.title,
      authors: splitAuthors(paper.authors).map((name) => ({ name, lab: isLab(name) })),
      venue: paper.venue,
      url: webAddress(paper.url),
      reason: paper.reason,
    })),
    unresolved: waits.unresolved,
    listed: (records as PublicationRecord[]).map((record) => {
      const authors = splitAuthors(record.authors);
      return {
        key: titleKey(record.title),
        year: record.year,
        title: record.title,
        who: authors.length > 1 ? `${authors[0]} et al.` : authors[0] ?? '',
        find: searchFold(`${record.title} ${record.authors} ${record.year}`),
        doi: paperLink(record.url, record.doi)?.doi ?? '',
        openalex: record.openalex ?? '',
      };
    }),
    decisions: decisionsOf(decisions),
  };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
};
