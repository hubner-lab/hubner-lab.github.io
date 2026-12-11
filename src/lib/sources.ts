// What the pages read, loaded the same way everywhere: the papers with the lab members marked,
// and the newest of them. This file needs Astro, for the content collections; the work itself is
// in publications.ts and feed.ts, which do not.
import { getCollection } from 'astro:content';
import decisions from '../data/publications-decisions.json';
import records from '../data/publications.json';
import seen from '../data/publications-seen.json';
import { site } from '../site.config';
import { latest, type PaperItem } from './feed';
import { labMatcher, toPaper, visibleRecords, type Paper } from './publications';

/** The test for "this author is a lab member": anyone on the Team page, current or former, plus the names the config adds. */
export async function loadLabMatcher(): Promise<(author: string) => boolean> {
  const team = await getCollection('team');
  return labMatcher([...team.map((member) => member.data.name), ...site.labAuthors, ...site.pi.spellings]);
}

/**
 * The papers the pages show, in the order of src/data/publications.json: every record but those
 * an admin hid in the Site tab of /members (src/data/publications-decisions.json).
 */
export async function loadPapers(): Promise<Paper[]> {
  const isLab = await loadLabMatcher();
  return visibleRecords(records, decisions).map((record) => toPaper(record, isLab));
}

/** The rows of the "Latest" list on the home page. */
export async function loadLatest(count = 6): Promise<PaperItem[]> {
  return latest(await loadPapers(), seen, count);
}
