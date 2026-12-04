# Members sync

`scripts/members_sync.py`, run by `.github/workflows/members-sync.yml`, copies what the members portal published from Firestore into the repo: approved member cards, news posts, the facts the pages share, the texts of the home and Research pages, and the answers of the admins about publications. The site never reads Firebase at runtime: git stays the published truth.

The job is five files in `scripts/`: `portal_rest.py` (reading Firestore over REST, decoding, writing files; shared), `members_sync.py` (the entry point and the cards), `sync_news.py` (the news posts), `sync_site.py` (the shared facts and the page texts) and `sync_pubs.py` (the answers about publications). One run fetches every collection first, then plans every kind in memory, then writes: a request that fails ends the run with nothing changed. A kind that a guard refuses writes nothing and makes the run red; the other kinds are carried out, committed and deployed. Right after it, the same workflow runs `scripts/publications.py --apply-only`, which carries the answers out (below).

## What it does with cards

1. Reads the world-readable `published` collection over the Firestore REST API (no credentials; the project id comes from `src/data/firebase-config.json`).
2. Re-validates every card against the card contract: types, limits, the list of positions, slug `^[a-z0-9]+(-[a-z0-9]+)*$` (at most 48 characters), year range. The contract is 11 fields: `name` (1-80), `role` (0-80, a job title of the person's own, empty for most), `group` (the position: `pi`, `postdoc`, `phd`, `msc`, `undergrad`, `staff`, `visitor` or `alumni`), `bio`, `interests`, `email`, `orcid`, `scholar`, `github`, `yearJoined`, `photoRev`. A photo must be a JPEG, square, 256-1024 px, at most 262144 bytes, and hash to its `photoRev`.
   A card written before the trim of 2026-12 also holds `alumni`, `website`, `linkedin`, `yearLeft` and `currentPosition`. The sync does not read them, whatever they hold, and never writes them: such a card gives the same file as a trimmed one.
3. Writes `src/content/team/<slug>.md` and `src/assets/team/<slug>.jpg`. Unchanged cards give byte-identical files, so a quiet run commits nothing.
4. Commits to `main` as `github-actions[bot]` and calls `deploy.yml` on the new tip.

Ownership: a file with a `uid` in its front matter was written by the sync. It is rewritten when its card changes and deleted (with its photo) when the card is no longer published. A file without `uid` is hand-written and is never deleted; a published card with the same slug takes it over.

## What it does with news posts

1. Reads the world-readable `news_published` collection (the published copy of a post; the working copies in `news`, drafts included, are readable by admins only and the job never asks for them).
2. Re-validates every post: `title` (one line, 1-120), `date` (`YYYY-MM-DD`, a real day of the calendar, 2000-2099), `summary` (one line, 0-300), `tags` (one line, 0-160, comma-separated), `body` (1-20000, not only white space), `v` equal to 1, `rev` (16 hex), and `slug` `<day>-<words>` (`^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*$`, at most 80 characters). No control characters anywhere. The list of documents it accepts and refuses is `tests/shared/news-documents.json`.
3. Writes `src/content/news/<slug>.md`: front matter only, in the order `title`, `date`, `tags`, `summary`, `text`, `post`, `rev`, each value as one line of JSON, and no body. `text` is the text of the post, `post` the id of its document. There is never a `slug` key: Astro would take it as the id of the entry, and the address of a post is the name of its file.
4. The page of such a post does not pass its text through Markdown. `src/lib/richtext.ts` reads it into paragraphs, lists, bold, italics and links, and `src/components/ui/RichText.astro` writes them; everything else stays the characters that were typed. So a tag, a script or a picture typed into a post is shown as text, and no text can stop the build. A link may lead to `https:`, `http:`, `mailto:` or a path of this site.

Ownership: a file with `post` in its front matter was written by the sync. It is rewritten when its document changes and deleted when the post is no longer published. A file without `post` is hand-written Markdown and is never deleted; a published post with the same slug takes it over. Only files directly in `src/content/news/` with a slug for a name are looked at.

## What it does with the shared facts

1. Reads the one document `site/facts` (world-readable; an admin saves it in the Site tab, "Shared facts"). A document that was never saved does not exist: nothing happens then.
2. Re-validates it with the limits of the form (`src/lib/sitecontent.ts`, `FACTS_MAX`): the name of the lab (40), the title of the home page (70, and it must contain the name), the description (200), five menu labels (20 each), the PI's name and academic title (60 each) and email, 1-6 address lines (80 each), town and country (60), 1-4 institutes and 0-8 funders (a name of 80, a short name of 40, a link that is an `http(s)` address with a host name), the "Join us" switch with its heading (60) and text (300), and up to 40 names of lab authors on one comma-separated line. The list of documents it accepts and refuses is `tests/shared/facts-documents.json`.
3. Writes `src/data/site/facts.json`: the fifteen facts, tidied, with `v` and `rev`, keys sorted, no time of any kind, so the same document always gives the same bytes.
4. The site reads that file when it is built: `src/site.config.ts` lays it over the repository's own values field by field (`withFacts`). A field that does not pass its check keeps the repository's value; the menu keeps its addresses and takes only the labels. A missing or unreadable file changes nothing.

The file belongs to the job as a whole. It is never deleted, also when the document is gone: to go back to the repository's values, delete the file by hand in a commit and the document in the Firebase console. A document that fails its check leaves the file as it was and ends the run with a red `flag-skipped` job (`warning: Skipped site document site/facts: <reason>`).

## What it does with the page texts

The document `site/texts` (the Site tab, "Page texts") is handled like the facts, as the second site document: checked, written to `src/data/site/texts.json`, read by the site through `src/site.texts.ts` (`withTexts`), never deleted, and flagged when it fails its check.

1. The eight texts and their limits (`TEXTS_MAX` in `src/lib/sitecontent.ts`): the title (60) and the tagline (200) of the home page, the mission heading (110) and text (700), the title (60) and the lead (500) of the Research page, exactly three questions (a title of 40, a text of 125 to 600 visible characters, 2 to 5 species), and 3 to 12 study systems (a common name of 40, a Latin name or none). Every text is one paragraph.
2. Italics mean the Latin name of a species, and nothing else. A Latin name is two words, `Genus species`. A star may only mark one (`*Hordeum spontaneum*`); any other star refuses the document. The names in italics are the species of the questions, the Latin names of the systems and the marked names; a heading, a question title or a common name may not contain one of them, because those are written without italics. The pages then set every one of these names in italics wherever it stands in a text (`pieces()` in `src/lib/richtext.ts`), so a name is never in italics in one place and upright in another.
3. The list of documents the job accepts and refuses is `tests/shared/texts-documents.json`. When the site reads the file, a field that fails alone keeps the repository's text; if the fields then do not fit together, nothing of the file is used.

## What it does with the answers about publications

The list of the Publications page is refreshed once a day by another job (`publications.yml`, `scripts/publications.py`). What that job cannot decide, an admin answers in the Site tab, "Publications"; every answer is one document of the world-readable collection `pub_decisions`.

1. An answer is `{v, kind, ref, title, decidedAt}`. `kind` is `accept` ("ours": a waiting paper goes onto the list), `reject` ("not ours": it is left out for good), `add` (a paper named by its DOI goes onto the list) or `hide` (a listed paper is not shown). `ref` names the paper: `doi:<doi>` or `oa:<OpenAlex id>` for `accept` and `reject`, `doi:<doi>` for `add`, `t:<title key>` for `hide` (the title in lower case with everything but a-z and 0-9 dropped). `title` is a label for the people who read the list of answers, at most 300 characters on one line. The id of the document is a letter (`p` for `accept` and `reject`, `a` for `add`, `h` for `hide`) and the first 20 hex of the SHA-256 of `ref`: "ours" and "not ours" share the letter, so a paper has one answer at a time.
2. The job re-validates every answer: the patterns of the rules (`validDecision`), a DOI in lower case and without white space, no control character, and an id that belongs to the kind and the reference. The list of documents it accepts and refuses is `tests/shared/decision-documents.json`.
3. It writes `src/data/publications-decisions.json`: `{"v": 1, "accept": [...], "reject": [...], "add": [...], "hide": [...]}`, the references of each kind, sorted, with no label and no time, so the same answers always give the same bytes. A document that fails its check is left out with a warning, and the answer the file held under its id stays.
4. Guard: up to two answers may be taken back in one run without a question, the last ones included (an empty `pub_decisions` over a file of one or two answers is accepted, as for the news posts, decided 2026-12-03: an admin must be able to undo an answer from the portal alone, and all a wrong project could do this way is show two hidden papers again until the next good run). More than two need `allow_shrink`. An answer that changes from "ours" to "not ours" is no removal.

Then the answers are carried out, in the same workflow run (`python3 scripts/publications.py --apply-only`; it reads no source unless a DOI was added):

- A paper of `src/data/publications-pending.json` that was answered `accept` goes into `src/data/publications.json`; one answered `reject` leaves the waiting file. The daily job never asks about a rejected paper again while the answer exists.
- A DOI of `add` that is not on the list is looked up, at most three DOIs a run: OpenAlex (`works/doi:<doi>`), then the registry of the DOI (`doi.org` with `Accept: application/vnd.citationstyles.csl+json`), with a generic client name and no contact address. Found: the paper goes onto the list (a paper of this year or the last is news that day, like any new paper). Not found: the DOI is listed under `unresolved` in the waiting file with the reason, and the daily job asks again; the hourly run does not. A source that does not answer records nothing, and the next hour asks again. A DOI that turns out to be a listed paper is stored on that record, or named as listed.
- A paper that the site's own tests would refuse is never added by itself, whatever was answered: a record without an author, a title or a year, or an author list that spells the PI's name in a way `pi.spellings` of `src/site.config.ts` does not hold. It stays waiting (or unresolved) with that reason, for the owner of the site. Without this, such a record would make the check before the commit fail every hour.
- `hide` is carried out by the site, not by a script: `visibleRecords()` of `src/lib/publications.ts` leaves the hidden records out when the pages are built (the Publications page, its totals, the news rows). The record stays in `publications.json`, so "Show again" loses nothing.
- Nothing ever leaves `publications.json` through an answer. Taking "ours" back after the paper went on does not remove it: hide it.

The Site tab reads `/members/papers.json`, built with the site: the waiting papers (their authors with the lab members marked), the unresolved DOIs, every record of the list by its title key, and the answers that build was made with. It compares those with the answers in the database to say "at the next update" or "on the list".

## Running it by hand

GitHub: Actions, "Sync team cards from the members portal", Run workflow. Inputs:

- `dry_run`: report what would change, write and commit nothing.
- `allow_shrink`: accept the removal of more than two cards in one run, or of the last card; for news posts and for answers about publications, the removal of more than two in one run (one or two go without it, an empty collection included). It holds for every kind in that run, so look at all of them before ticking it.

Locally (from the repo root):

- `python3 scripts/members_sync.py --dry-run` reports only.
- `--fixture DIR` reads saved REST responses instead of the network (`tests/sync/fixtures/`). A folder of saved responses covers the kinds it holds a first page of (`published.json`, `news_published.json`, `pub_decisions.json`); the cards are always read, and a site document is read when its file is there (`site.facts.json`, `site.texts.json`).
- `--base-url http://127.0.0.1:8180` aims it at the Firestore emulator (the port is in `firebase.json`). The project id still comes from `src/data/firebase-config.json`: for the emulator put `{ "projectId": "demo-members" }` there for the run and bring the real file back with `git restore src/data/firebase-config.json`. Never commit the temporary one.
- `--allow-shrink` accepts more than two removals, and an empty `published` or `news_published` collection. `--repo DIR` targets another tree (the tests use a temporary one). Against an emulator that holds no cards it deletes every synced team file of the tree: bring them back with `git checkout -- src/content/team src/assets/team`.
- `python3 scripts/publications.py --apply-only --dry-run` reports what the answers of `src/data/publications-decisions.json` would change; `--fixture DIR` answers a DOI from saved files (`doi-openalex.<doi>.json`, `doi-csl.<doi>.json`, the DOI with every run of other characters as `_`; a DOI without a file is one nobody knows).

Tests: `python3 -m unittest discover -s tests/sync -v` (the cards in `test_members_sync.py`, the news in `test_news_sync.py`, the facts and the page texts in `test_site_sync.py`, the answers in `test_pubs_sync.py`), `python3 -m unittest discover -s tests/publications -v` (`test_apply.py` for carrying the answers out), `node --test tests/site/richtext.test.mjs` for the text of a post, `node --test tests/site/sitecontent.test.mjs` for how the site reads the facts file and the texts file, and `node --test tests/site/publications.test.mjs` for the hidden papers.

## Annotations

Every path ends in an annotation in the run log and the job summary.

- `notice: members portal not configured`: `src/data/firebase-config.json` does not exist. Nothing was done; exit 0. The file is in the repository since go-live (2026-11-24), so this notice now means it was removed.
- `notice: Fetched N published card(s): ...` or `..., no changes`: a normal run. With `Dry run` in front, nothing was written. `notice: Fetched N published news post(s): ...` is the same line for the news.
- `warning: Skipped card <uid>: <reason>`: that card failed validation (or shares a slug, or its photo failed). Its previous file stays; the other cards are processed. The run ends with a red `flag-skipped` job so it gets looked at. `warning: Skipped news post <id>: <reason>` is the same for one post.
- `error: Members sync failed: ...`: Firestore or the network failed after three tries; exit 1, nothing written, of either kind.
- `error: Firestore returned 0 published cards while N synced file(s) exist`: the cards are refused; exit 1. Only `allow_shrink` accepts it. The same line with `news posts` refuses the news, but only when more than two synced posts exist: an admin can take the last one or two posts down from the portal alone (decided 2026-12-03; a wrong project could remove at most two files this way, and the next good run writes them back).
- `error: N synced cards would be removed (limit 2)`: the cards are refused; exit 1. Only `allow_shrink` accepts it. The same line with `news posts` refuses the news.

- `notice: Fetched N answer(s) about publications: ...` or `..., no changes`, `warning: Skipped answer about a publication <id>: <reason>`, and `error: N answers about publications would be dropped (limit 2)` (or `Firestore returned 0 answers about publications while the file holds N`): the same three for the answers.
- From the step that carries the answers out: `notice: Answers about publications carried out: ...` or `No answer about publications to carry out (N waiting)`; `warning: A DOI an admin added could not be looked up, a source did not answer` (nothing recorded, asked again next hour); `error: Answers about publications not carried out` (the list file could not be read: nothing of the publications was written, the rest of the sync is committed, and the run is red).

A refused kind writes nothing. The other kinds are carried out: the job commits and deploys them, and the `flag-skipped` job then turns the run red ("kind(s) of document refused by a guard").

## When a run is red

- **Skipped card.** Read the reason in the warning. Usual causes: a field over its limit, a photo that is not square or does not match `photoRev`, two members with one slug. The member fixes the card and an admin approves it again; the next run picks it up. Nothing needs reverting, the old file was kept.
- **Refused shrink.** Check `published` (for news: `news_published`) in the Firebase console. If the cards were unpublished on purpose, rerun with `allow_shrink`. If not, restore them there. Zero cards with files present means the last card was taken down, the collection was emptied, or the project id is wrong: the job never empties the Team page by itself, so it stays red every hour until someone looks. If the last card was taken down on purpose, rerun once with `allow_shrink`; do not use it before looking.
- **Unreachable Firestore.** A Google outage or a wrong `projectId`. Rerun later; nothing was written. A 4xx is not retried.
- **Push rejected.** The job rebases and pushes once more. If that fails, rerun. The concurrency group `main-writer`, shared with the publications job, keeps the two bots from pushing at the same moment; a person pushing in the same second can still cause it.

## Scheduling

The workflow is scheduled every hour (`schedule: - cron: '17 * * * *'`, since 2026-12-03) and runs by hand ("Run workflow"). GitHub starts a scheduled run when it has room, not at the minute: in this repository the four-hour schedule of the old publications job ran about three times a day in November 2026, and in the first thirteen hours after the hourly schedule went onto `main` (2026-12-03 19:46 UTC to 2026-12-04 08:48 UTC) GitHub started no scheduled run at all, of this job or of the daily publications job. Until the schedule is seen to fire, a change saved in the portal reaches the site when somebody starts the job by hand. To see which runs were scheduled: `gh run list --workflow members-sync.yml --event schedule`. GitHub also pauses the schedule of a repository that had no activity for 60 days: the Actions page then shows a notice with a button to switch it back on.

A scheduled run has no inputs: it writes, and it never passes `--allow-shrink`.

## The check before the commit

When the sync changed a file, the job installs the dependencies, builds the site and runs the Node tests of the README's command block on the result. Only a green check is committed and deployed; a red one leaves `main` and the site as they were, and the run is red. The input `check` of a manual run forces the check even when nothing changed (to see that it still passes on GitHub's machine).

The two matching edits are in place since 2026-11-15: the publications job (`publications.yml`, in the place of the Scholar job since 2026-12) shares the concurrency group `main-writer`, and both bots deploy the tip of `main` (`ref: main`), never a pinned commit, so neither can publish a tree that lacks the other's commit.

## The daily publications job

`publications.yml` runs `scripts/publications.py` once a day (`cron: '41 3 * * *'`) and by hand, with the inputs `dry_run` (report only) and `seed` (the first run of a list: add every new paper, without a first-seen day). It reads the PI's ORCID record and the PI's works in OpenAlex, three requests at most, with a generic client name, no key and no contact address, and both before anything is written.

- A listed paper it can match takes its citation count from OpenAlex and has an empty DOI, OpenAlex id, venue or link filled; its title and authors are never rewritten. A listed preprint becomes its article when the article appears. Nothing else ever leaves the list.
- A new paper goes onto the list by itself when it is in the ORCID record, when a lab member other than the PI is among its authors, or when an admin answered "ours". Every other new paper goes into `src/data/publications-pending.json` and waits for an answer in the Site tab; so do more than five new papers that arrive in one run.
- After its merge it carries the answers out as the hourly step does, and asks again for the DOIs an admin added that nobody knew.
- A source that is down or refuses (403, 429) leaves every file as it is: a warning, a green run. An answer of the wrong shape, an empty one or a count that does not add up: an error, a red run, no file touched.
- It writes `publications.json`, `publications-pending.json` and `publications-seen.json` (the day each paper was first seen: a paper of this year or the last is news on that day), commits them and deploys. Unlike the hourly job it does not build and test before its commit; a paper the site's tests would refuse is held back by the script itself (`why_not_listable`).
- Tests: `python3 -m unittest discover -s tests/publications -v`; `tests/publications/fixtures/real/` holds the answers of the two sources as they were on 2026-12-03.
