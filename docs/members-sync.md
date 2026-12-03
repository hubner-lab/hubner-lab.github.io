# Members sync

`scripts/members_sync.py`, run by `.github/workflows/members-sync.yml`, copies what the members portal published from Firestore into the repo: approved member cards, news posts, the facts the pages share, and the texts of the home and Research pages. The site never reads Firebase at runtime: git stays the published truth.

The job is four files in `scripts/`: `portal_rest.py` (reading Firestore over REST, decoding, writing files; shared), `members_sync.py` (the entry point and the cards), `sync_news.py` (the news posts) and `sync_site.py` (the shared facts and the page texts). One run fetches every collection first, then plans every kind in memory, then writes: a request that fails ends the run with nothing changed. A kind that a guard refuses writes nothing and makes the run red; the other kind is carried out, committed and deployed.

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

## Running it by hand

GitHub: Actions, "Sync team cards from the members portal", Run workflow. Inputs:

- `dry_run`: report what would change, write and commit nothing.
- `allow_shrink`: accept the removal of more than two cards in one run, or of the last card; for news posts, the removal of more than two in one run (one or two go without it, an empty `news_published` included). It holds for both kinds in that run.

Locally (from the repo root):

- `python3 scripts/members_sync.py --dry-run` reports only.
- `--fixture DIR` reads saved REST responses instead of the network (`tests/sync/fixtures/`). A folder of saved responses covers the kinds it holds a first page of (`published.json`, `news_published.json`); the cards are always read, and a site document is read when its file is there (`site.facts.json`, `site.texts.json`).
- `--base-url http://127.0.0.1:8180` aims it at the Firestore emulator (the port is in `firebase.json`). The project id still comes from `src/data/firebase-config.json`: for the emulator put `{ "projectId": "demo-members" }` there for the run and bring the real file back with `git restore src/data/firebase-config.json`. Never commit the temporary one.
- `--allow-shrink` accepts more than two removals, and an empty `published` or `news_published` collection. `--repo DIR` targets another tree (the tests use a temporary one).

Tests: `python3 -m unittest discover -s tests/sync -v` (the cards in `test_members_sync.py`, the news in `test_news_sync.py`, the facts and the page texts in `test_site_sync.py`), `node --test tests/site/richtext.test.mjs` for the text of a post, and `node --test tests/site/sitecontent.test.mjs` for how the site reads the facts file and the texts file.

## Annotations

Every path ends in an annotation in the run log and the job summary.

- `notice: members portal not configured`: `src/data/firebase-config.json` does not exist. Nothing was done; exit 0. The file is in the repository since go-live (2026-11-24), so this notice now means it was removed.
- `notice: Fetched N published card(s): ...` or `..., no changes`: a normal run. With `Dry run` in front, nothing was written. `notice: Fetched N published news post(s): ...` is the same line for the news.
- `warning: Skipped card <uid>: <reason>`: that card failed validation (or shares a slug, or its photo failed). Its previous file stays; the other cards are processed. The run ends with a red `flag-skipped` job so it gets looked at. `warning: Skipped news post <id>: <reason>` is the same for one post.
- `error: Members sync failed: ...`: Firestore or the network failed after three tries; exit 1, nothing written, of either kind.
- `error: Firestore returned 0 published cards while N synced file(s) exist`: the cards are refused; exit 1. Only `allow_shrink` accepts it. The same line with `news posts` refuses the news, but only when more than two synced posts exist: an admin can take the last one or two posts down from the portal alone (decided 2026-12-03; a wrong project could remove at most two files this way, and the next good run writes them back).
- `error: N synced cards would be removed (limit 2)`: the cards are refused; exit 1. Only `allow_shrink` accepts it. The same line with `news posts` refuses the news.

A refused kind writes nothing. The other kind is carried out: the job commits and deploys it, and the `flag-skipped` job then turns the run red ("kind(s) of document refused by a guard").

## When a run is red

- **Skipped card.** Read the reason in the warning. Usual causes: a field over its limit, a photo that is not square or does not match `photoRev`, two members with one slug. The member fixes the card and an admin approves it again; the next run picks it up. Nothing needs reverting, the old file was kept.
- **Refused shrink.** Check `published` (for news: `news_published`) in the Firebase console. If the cards were unpublished on purpose, rerun with `allow_shrink`. If not, restore them there. Zero cards with files present means the last card was taken down, the collection was emptied, or the project id is wrong: the job never empties the Team page by itself, so it stays red every hour until someone looks. If the last card was taken down on purpose, rerun once with `allow_shrink`; do not use it before looking.
- **Unreachable Firestore.** A Google outage or a wrong `projectId`. Rerun later; nothing was written. A 4xx is not retried.
- **Push rejected.** The job rebases and pushes once more. If that fails, rerun. The concurrency group `main-writer`, shared with the publications job, keeps the two bots from pushing at the same moment; a person pushing in the same second can still cause it.

## Scheduling

The workflow runs every hour (`schedule: - cron: '17 * * * *'`, since 2026-12-03) and by hand ("Run workflow"). GitHub starts a scheduled run late when it is busy, and pauses the schedule of a repository that had no activity for 60 days: the Actions page then shows a notice with a button to switch it back on.

A scheduled run has no inputs: it writes, and it never passes `--allow-shrink`.

## The check before the commit

When the sync changed a file, the job installs the dependencies, builds the site and runs the Node tests of the README's command block on the result. Only a green check is committed and deployed; a red one leaves `main` and the site as they were, and the run is red. The input `check` of a manual run forces the check even when nothing changed (to see that it still passes on GitHub's machine).

The two matching edits are in place since 2026-11-15: the publications job (`publications.yml`, in the place of the Scholar job since 2026-12) shares the concurrency group `main-writer`, and both bots deploy the tip of `main` (`ref: main`), never a pinned commit, so neither can publish a tree that lacks the other's commit.
