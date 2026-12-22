# Content guide for the Hübner Lab website

Almost everything the site says is edited in the members portal, <https://hubner-lab.github.io/members>,
with a Google sign-in and no GitHub account. This guide says what is edited where, when a change
reaches the site, and what still needs the owner of the site. The details of every form are in
`docs/members-admin.md`.

## What is edited where

| What | Where | Who |
|---|---|---|
| The name of the lab, the menu labels, the PI's name, title and email, the address, the institutes, the funders, the "Join Us" button, extra bold author names | portal, "Site" tab, Shared facts | an admin |
| The texts of the home page and of the Research page | portal, "Site" tab, Page texts | an admin |
| Publications: papers that wait for "ours / not ours", a paper added by its DOI, a paper that should not be shown | portal, "Site" tab, Publications | an admin |
| A person's own card on the Team page | portal, "My card" | every lab member, then an admin approves |
| People who do not keep a card themselves (alumni and others) | portal, "Admin queue", People without an account | an admin |
| The citation counts and new papers | nobody: a job reads the PI's ORCID record and OpenAlex once a day | |
| Pictures, the map, the addresses of the pages, the list of admins | files and consoles | the owner of the site (see the end of this guide) |

An admin is a person whose address is on the admin list of the portal's database. The owner of
the site adds one (`docs/members-admin.md`, "Who is an admin").

## When a change reaches the site

Nothing typed in the portal changes the site at once. A saved form is a document in the portal's
database; a job on GitHub ("Sync team cards from the members portal") copies it into this
repository, checks that the site still builds, and publishes the site again.

- The job is scheduled every hour. GitHub starts scheduled jobs when it has room for them, which
  can be much later than the hour, so "within the hour" is the usual case and not a promise.
- To publish at once: the admin queue and the Publications section of the "Site" tab
  have a link ("Publish now", "Update now") that opens the job on GitHub; press **Run workflow**
  there. One run publishes everything that waits, of every kind. This needs a GitHub account
  with write access to the repository.
- The portal says where a change stands ("waiting for the site", "on the site") and warns when
  something has waited more than 90 minutes.
- After the job, a browser may show the old page for up to ten minutes: reload with Ctrl+Shift+R.

## New papers

When the publications job lists a paper of this year or the last for the first time, it records
the day. The "Latest" list of the home page shows the six papers that arrived last and, while
these are fewer than six, the most recent of the other papers. There is nothing to write.

## Gallery

An admin adds photos in the "Site" tab of `/members`, section Gallery (`docs/members-admin.md`). The
Gallery page shows them newest first; a click opens the large view.

## Team members

Members write their own cards.

1. The member signs in at `/members` with Google, fills in the card (name, position, a short
   text, interests, links, a photo) and presses **Submit for approval**.
2. An admin opens the **Admin queue** tab and approves the card, or asks for changes.
3. The card is on the Team page after the next update of the site.

- **Alumni** is a position like the others: the member, or an admin with "Edit", chooses it in
  the list "Position". The person then stands in the Alumni group, without a year.
- **People without an account** (alumni, and anyone who will not keep a card) are kept by an
  admin in the group of that name in the admin queue: add a person or adopt an existing entry,
  fill in the record, publish it.
- The Team page has two groups, Current members and Alumni. A card shows the photo, the name,
  the position (or a job title of the person's own), the text, the interests, the links and
  "Since 2023". Whatever is not filled in is left out.

## Publications

The list looks after itself. Once a day a job reads the PI's ORCID record and OpenAlex: it
updates the citation counts, fills in DOIs, turns a preprint into its article when the article
appears, and adds new papers. Nothing ever leaves the list by itself.

What the job cannot decide is answered in the "Site" tab, **Publications**:

- **Waiting for an answer**: a new paper that is not in the ORCID record and has no other lab
  member among its authors. "Ours, add it" puts it onto the list; "Not ours" leaves it out for
  good.
- **Add a paper by its DOI**: for a paper the job does not find. Type the DOI or paste its
  address at doi.org.
- **Papers on the list**: "Hide" takes a paper off the Publications page, the home page and
  the totals; "Show again" brings it back. Nothing is deleted.
- **Answers**: what was answered so far; every answer can be taken back.

**Lab members in bold.** In an author list the page prints in bold everyone who is on the Team
page, current or former. A lab member who is not on the Team page gets bold when the name is
added under "Lab members not on the Team page" in the Shared facts, spelled as the papers spell
it.

The most reliable way to get a new paper onto the list without an answer is to add it to the
PI's ORCID record: the job trusts that record.

## Shared facts

"Site" tab, **Shared facts**: the name of the lab, the title and the description of the site,
the five menu labels, the PI's name, academic title and email, the postal address and the town,
the institutes and the funders (a name, a short name, a link), the "Join Us" text and button with their switch,
heading and text, and the extra names for bold on the Publications page.

- There is no draft. The box "What a save changes on the site" lists every difference against
  the live site while you type, and **Save and publish** makes it public.
- The title of the home page must contain the name of the lab. The menu keeps its five addresses;
  only the words change.
- Three pictures do not follow a changed name or address by themselves: the moving dot strip of
  the home page, the picture a shared link shows, and the map of the Contact page. Tell the
  owner of the site.

## Page texts

"Site" tab, **Page texts**: on the home page the title over the wheat field, the tagline, the
mission heading and its paragraph; on the Research page the title, the lead, the three questions
(a title, a text, the species) and the study systems (a common name and a Latin name).

- No draft here either: the form lists what a save changes, and the box "How the texts are set"
  shows the result.
- Italics mean the Latin name of a species and nothing else. A name is in italics when it is a
  species of a question, the Latin name of a study system, or marked in a text with stars
  (`*Hordeum spontaneum*`); it is then in italics wherever it stands.
- There are exactly three questions, each with its picture by place, and three to twelve study
  systems.

## What still needs the owner of the site

These are files of the repository or settings of a console, and need a GitHub account or the
Firebase console.

| What | Where |
|---|---|
| A new admin, or one fewer | the admin list in the Firebase console (`docs/members-admin.md`, "Who is an admin") |
| The pictures of the Research page | the three files in `src/assets/research/` |
| The hero video and its poster | `public/botanical/`, `src/assets/hero/` (`README.md`, "Pictures and video made by hand") |
| The map of the Contact page | `map` in `src/site.config.ts`, then `node scripts/contact-map.mjs` and a commit of the three files it writes |
| The picture a shared link shows | `public/og.jpg` (`README.md` says how to make it again) |
| The addresses of the pages, a new page | `nav` in `src/site.config.ts` and the files in `src/pages/` |
| A new spelling of the PI's name in author lists | `pi.spellings` in `src/site.config.ts`; a paper that needs it waits in the portal with that reason |
| Taking a paper off the new papers of the home page while it stays on the list | its day in `src/data/publications-seen.json` replaced by `null` |
| Removing a paper from the list for good | "Hide" in the portal is the way: a record deleted from `src/data/publications.json` by hand comes back with the next daily refresh when the sources still name the PI as its author |
| The starting values of the facts and the texts | `src/site.config.ts`, `src/site.texts.ts`: what a form saves is laid over them |
| A red run of the update job | `docs/members-admin.md`, "When the sync job is red" |

### A team entry as a file

A file in `src/content/team/` with a `uid:` line belongs to the portal: do not edit it, the next
update overwrites it. A file without `uid:` is written by hand and is never touched, unless a
card or record with the same file name is published later.

```markdown
---
name: Jane Doe
group: phd        # pi, postdoc, phd, grad, msc, staff, undergrad, visitor or alumni
order: 3          # optional: the place inside the position (lower = first)
interests: [wild barley, local adaptation]
email: jane@example.org
orcid: 0000-0001-2345-6789
scholar: GOOGLE_SCHOLAR_ID        # the value after "user=" in the profile link
github: janedoe
yearJoined: 2023
photo: ../../assets/team/jane-doe.jpg
---
Short text, one to three sentences.
```

Only `name` and `group` are required. `role: Research Programmer` is for a job title that the
name of the position does not say. A photo is a square JPG in `src/assets/team/` (the portal makes
640 x 640 px). A key the site does not know, or a photo file that is missing, stops the build,
and the previous version of the site stays online until it is fixed.

### Publishing a change of a file

A change pushed to the `main` branch on GitHub rebuilds and publishes the site in two to three
minutes. Two jobs also commit there (the publications job once a day, the update job every
hour): run `git pull --ff-only` first.

## File locations at a glance

| What | Where |
|---|---|
| Team members and their photos | the portal; files in `src/content/team/*.md`, `src/assets/team/*.jpg` |
| What an admin saved in Shared facts and Page texts | `src/data/site/facts.json`, `src/data/site/texts.json` (written by the update job) |
| The values those are laid over | `src/site.config.ts`, `src/site.texts.ts` |
| Publications | `src/data/publications.json` (written by the publications job) |
| Papers that wait, and DOIs that were not found | `src/data/publications-pending.json` |
| The answers of the admins about publications | `src/data/publications-decisions.json` (written by the update job) |
| The day each paper was first listed | `src/data/publications-seen.json` |
| The map picture | `src/assets/contact/`, drawn by `scripts/contact-map.mjs` |
| Research pictures | `src/assets/research/` |
| The picture a shared link shows | `public/og.jpg` |
| Guides | `docs/members-admin.md` (the portal for admins), `docs/members-sync.md` (the jobs), `README.md` (the code) |
