# Members sync

`scripts/members_sync.py`, run by `.github/workflows/members-sync.yml`, copies approved member cards from Firestore into the repo. The site never reads Firebase at runtime: git stays the published truth.

## What it does

1. Reads the world-readable `published` collection over the Firestore REST API (no credentials; the project id comes from `src/data/firebase-config.json`).
2. Re-validates every card against the card contract: types, limits, the list of positions, slug `^[a-z0-9]+(-[a-z0-9]+)*$` (at most 48 characters), year range. The contract is 11 fields: `name` (1-80), `role` (0-80, a job title of the person's own, empty for most), `group` (the position: `pi`, `postdoc`, `phd`, `msc`, `undergrad`, `staff`, `visitor` or `alumni`), `bio`, `interests`, `email`, `orcid`, `scholar`, `github`, `yearJoined`, `photoRev`. A photo must be a JPEG, square, 256-1024 px, at most 262144 bytes, and hash to its `photoRev`.
   A card written before the trim of 2026-12 also holds `alumni`, `website`, `linkedin`, `yearLeft` and `currentPosition`. The sync does not read them, whatever they hold, and never writes them: such a card gives the same file as a trimmed one.
3. Writes `src/content/team/<slug>.md` and `src/assets/team/<slug>.jpg`. Unchanged cards give byte-identical files, so a quiet run commits nothing.
4. Commits to `main` as `github-actions[bot]` and calls `deploy.yml` on the new tip.

Ownership: a file with a `uid` in its front matter was written by the sync. It is rewritten when its card changes and deleted (with its photo) when the card is no longer published. A file without `uid` is hand-written and is never deleted; a published card with the same slug takes it over.

## Running it by hand

GitHub: Actions, "Sync team cards from the members portal", Run workflow. Inputs:

- `dry_run`: report what would change, write and commit nothing.
- `allow_shrink`: accept the removal of more than two cards in one run, or of the last card.

Locally (from the repo root):

- `python3 scripts/members_sync.py --dry-run` reports only.
- `--fixture DIR` reads saved REST responses instead of the network (`tests/sync/fixtures/`).
- `--base-url http://127.0.0.1:8180` aims it at the Firestore emulator (the port is in `firebase.json`). The project id still comes from `src/data/firebase-config.json`: for the emulator put `{ "projectId": "demo-members" }` there for the run and bring the real file back with `git restore src/data/firebase-config.json`. Never commit the temporary one.
- `--allow-shrink` accepts more than two removals, and an empty `published` collection. `--repo DIR` targets another tree (the tests use a temporary one).

Tests: `python3 -m unittest discover -s tests/sync -v`.

## Annotations

Every path ends in an annotation in the run log and the job summary.

- `notice: members portal not configured`: `src/data/firebase-config.json` does not exist. Nothing was done; exit 0. The file is in the repository since go-live (2026-11-24), so this notice now means it was removed.
- `notice: Fetched N published card(s): ...` or `..., no changes`: a normal run. With `Dry run` in front, nothing was written.
- `warning: Skipped card <uid>: <reason>`: that card failed validation (or shares a slug, or its photo failed). Its previous file stays; the other cards are processed. The run ends with a red `flag-skipped` job so it gets looked at.
- `error: Members sync failed: ...`: Firestore or the network failed after three tries; exit 1.
- `error: Firestore returned 0 published cards while N synced file(s) exist`: refused; exit 1. Only `allow_shrink` accepts it.
- `error: N synced cards would be removed (limit 2)`: refused; exit 1. Only `allow_shrink` accepts it.

## When a run is red

- **Skipped card.** Read the reason in the warning. Usual causes: a field over its limit, a photo that is not square or does not match `photoRev`, two members with one slug. The member fixes the card and an admin approves it again; the next run picks it up. Nothing needs reverting, the old file was kept.
- **Refused shrink.** Check `published` in the Firebase console. If the cards were unpublished on purpose, rerun with `allow_shrink`. If not, restore them there. Zero cards with files present means the last card was taken down, the collection was emptied, or the project id is wrong: the job never empties the Team page by itself, so it stays red every hour until someone looks. If the last card was taken down on purpose, rerun once with `allow_shrink`; do not use it before looking.
- **Unreachable Firestore.** A Google outage or a wrong `projectId`. Rerun later; nothing was written. A 4xx is not retried.
- **Push rejected.** The job rebases and pushes once more. If that fails, rerun. The concurrency group `main-writer`, shared with the Scholar job, keeps the two bots from pushing at the same moment; a person pushing in the same second can still cause it.

## Scheduling

The workflow runs every hour (`schedule: - cron: '17 * * * *'`, since 2026-12-03) and by hand ("Run workflow"). GitHub starts a scheduled run late when it is busy, and pauses the schedule of a repository that had no activity for 60 days: the Actions page then shows a notice with a button to switch it back on.

A scheduled run has no inputs: it writes, and it never passes `--allow-shrink`.

## The check before the commit

When the sync changed a file, the job installs the dependencies, builds the site and runs the Node tests of the README's command block on the result. Only a green check is committed and deployed; a red one leaves `main` and the site as they were, and the run is red. The input `check` of a manual run forces the check even when nothing changed (to see that it still passes on GitHub's machine).

The two matching edits are in place since 2026-11-15: the Scholar job shares the concurrency group `main-writer`, and both bots deploy the tip of `main` (`ref: main`), never a pinned commit, so neither can publish a tree that lacks the other's commit.
