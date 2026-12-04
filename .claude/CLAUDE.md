## Git / Deployment

- **One repository, two remote names.** `hubnerlab` and `origin` both point to `git@github.com:hubner-lab/hubner-lab.github.io.git`. `origin` is an alias of `hubnerlab`; it exists because the lanes tool lands through a remote of that name.
- Never add a remote that points anywhere else (the retired private repository included).
- All commits push to that repository: `git push hubnerlab main`
- A push to `main` triggers the GitHub Actions deploy to the live site (`hubner-lab.github.io`)
- Two bots also commit to `main` (`publications.yml` once a day, `members-sync.yml` every hour): run `git pull --ff-only hubnerlab main` before committing.
- **Start the update job without asking (standing yes, 2026-12-04).** Whenever something saved in the members portal has to reach the site (a published post, saved facts or texts, an approved card, an answer about publications), or a new step of the job has to be seen on GitHub, run `gh workflow run members-sync.yml --repo hubner-lab/hubner-lab.github.io --ref main` yourself, wait for the run, and read the bot's commit and the live page. Do not ask first and do not hand the step to me. First read the public documents from outside and say in the report what the run published; a run publishes everything saved since the last one. The yes does not cover `allow_shrink`: that input still asks first.

## Active Obsidian Project
- Project: HubnerLabWebSite
- File: ~/Orthidian/projects/HubnerLabWebSite/HubnerLabWebSite.md

## Browser / Playwright Hygiene
- Always run `playwright-cli close` after every task that uses it (with the same `-s=<name>` when the session was named).
- Never leave Chromium running after inspection/screenshot is done.
- After any playwright work, verify: `ps aux | grep ms-playwright | grep -v grep` — kill stragglers with `pkill -f "ms-playwright/chromium"`.
- **In a lane, or while lanes run in other worktrees: never `pkill`.** Stop only what you started: `playwright-cli -s=<your lane> close`, or the pid you launched.

## Dev Server Hygiene
- Run **one** dev server instance at a time (`pnpm dev`, default port 4321). Port 4321 belongs to the main checkout; a lane uses its own port.
- If multiple instances needed for A/B testing: kill all when done (`pkill -f "astro.mjs"`).
- Before starting: `ps aux | grep astro | grep -v grep` — kill any stale instances first.
- **In a lane, or while lanes run in other worktrees: never `pkill`.** Stop only the dev server and the emulators you started, by pid.
