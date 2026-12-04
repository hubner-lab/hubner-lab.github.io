# Members portal: admin guide

For the two admins of the lab website. A member writes their own card at `/members`; nothing is public until an admin approves it. For a person who has no account, former members first, an admin keeps the card as a record ("People without an account" below). The site never reads Firebase: a job copies approved cards and published records into this repository, and the Team page is built from those files (`docs/members-sync.md`).

## Who is an admin

- The Firestore document `config/access`, field `admins`: an array of sign-in addresses, all lowercase. It can be edited only in the Firebase console; the portal has no screen for it.
- You are treated as an admin when your signed-in address is verified and is in that list. Google is the only sign-in, and a Google sign-in is verified.
- The admin addresses are kept out of this repository on purpose. Do not write them into a file, a commit message or an issue.
- "Publish now" needs write access to the GitHub repository for both admins.

## What a card holds

A card is short. The member's form asks for:

- **Name** and **Position**, both required. The positions are Postdoc, PhD Student, MSc Student, Undergraduate Student, Staff, Visitor and Alumni. The card is titled with the position.
- **Job title**, only for Staff and Visitor, and for a card that already has one. It is printed in place of the position ("Research Programmer"). Left empty, the card is titled by the position.
- **Short text**, **Research interests** and **Year joined**, all optional. Alumni are not asked for the year, and none is stored for them.
- **Links**: Email, Google Scholar, ORCID, GitHub. A member may paste the whole link of their page; the form cuts it down to the address or the id the card stores.
- **Photo**, with a square crop.

Alumni is a position like the others: a member who has left chooses it, or you choose it in "Edit". Nothing is asked about when they left or where they are now.

## The queue

Open `https://hubner-lab.github.io/members`, sign in, and choose the tab "Admin queue". The tab appears only for an admin. It has two groups: "Members' cards", the queue described here, and "People without an account", described further down.

In the queue, pending cards come first, then the most recently changed. Open a row to see:

- The account behind the card: its address, the sign-in provider and whether the address is verified. This is the only check on who wrote the card, so read it before approving. "NOT verified" should not appear any more: it marked an email-and-password account, and that sign-in was removed in December 2026.
- What would change: every field against the copy that is live, or the whole card when nothing is published yet.
- The photo.

## What you can do

- **Approve** publishes the card as it is now, with its photo. If the member changed the card after you opened the row, the approval stops and the list reloads: read it again. On a card that is already approved the button reads "Re-publish".
- **Request changes** needs a note. The member sees the note on their page; the live card, if there is one, stays as it is.
- **Edit** changes any field before you approve. Only here can a card get the position "Principal Investigator", a pinned order (0-9999; pinned people come first inside their position) and a slug. The job title is always there in this form, for any position.
- **Unpublish** takes the card off the Team page at the next update and puts it back to draft. The member can submit it again.
- **Reject and delete** removes the card, its photo and any live copy. It cannot be undone.

A member can also take their own live card down. Every later edit by a member needs your approval again; until then the live card stays unchanged.

A row's head shows the name and the title the Team page prints. The list of changes calls the two fields "Position" and "Job title".

### Cards written before December 2026

The card used to hold five more fields: a tick "I have left the lab", Website, LinkedIn, the year left and the current position. A card written with that form still stores them. Nothing needs doing by hand: the member's form no longer shows them, and the first thing an admin does to such a card (Approve, Re-publish, Edit, Request changes or Unpublish) removes them. The Team page never shows them. A member who ticked "I have left the lab" in the old form is not moved to Alumni by it: choose the position Alumni in "Edit".

## People without an account

Some people will not sign in: former members first, and anyone else who does not keep their own card. An admin keeps a record for them in the second group of the tab. A record is a card with no account behind it. Nobody approves it: an admin writes it and publishes it.

Publish a record only with the person's consent. A published record is public and stays in the repository's public history, as a member's card does.

- **Move all into records**, above the list "Entries still written by hand", does this for every entry at once. It first checks each entry and fetches each photo, without writing anything, and shows who will be moved and who is left out and why. "Move N people into records" then writes them one by one: each person becomes a published record with the photo and the text of the file, whole or not at all. The page lists what happened to each. The people are on the Team page already, so the page does not change; after the next update their files belong to the portal, and each person can be edited, unpublished or deleted here. A person who was not moved stays in the list: press the button again, or use "Adopt". An entry whose file says `grad` is always left out, because the portal does not offer that position: adopt it and choose one.
- **Adopt**, under "Entries still written by hand", turns an entry that is a file in this repository into a record. The form opens filled in from the file, with the photo of the file already in place, and the file name stays the same, so the published record replaces the file and the person is not listed twice. Until you publish, the Team page keeps showing the file.
- **Add a person** starts an empty record for someone who is not on the Team page. The file name is derived from the name and shown under it. It can be changed under "More details" until the first save and never after. When it equals the file name of a hand-written entry, the form says so: publishing the record replaces that entry.
- The form asks first for the name, the position, the job title and the photo, with the square crop members have. The short text, the interests, the year joined, the links and the pinned order are under "More details". The position must be chosen; for someone who has left the lab it is Alumni. The job title stays empty unless the person has a title of their own. An entry whose file says `grad` (Graduate Student) opens without a position, because the portal does not offer that one: choose PhD Student or MSc Student.
- **Save** stores the record and leaves the Team page as it is. **Save and publish** also publishes it, and the Team page shows it after the next update, like an approved card.
- The badge of a record says where it stands: "not published", "published", or "changes not published" when you saved changes that are not on the Team page yet. "Publish" or "Publish changes" in the row publishes what is stored.
- **Unpublish** takes the person off the Team page at the next update. The record stays, not published.
- **Delete record** removes the record and its photo. If it was published, the person leaves the Team page at the next update. A hand-written entry that the record replaced does not come back by itself; the file is in the repository's history. Deleting a person also takes the bold off their name in the lists of the Publications page: the bold comes from the names of the people on the Team page. To keep it, add the name, spelled as the papers spell it, to `labAuthors` in `src/site.config.ts`.

## What the Team page shows

The Team page has two groups, each with its count: "Current members" and "Alumni". Both are grids of the same card.

- **Current members** are everyone whose position is not Alumni. The principal investigator comes first, then postdocs, PhD and graduate students, MSc students, staff, undergraduates and visitors. Inside a position, pinned people come first in the order of their numbers, then the others by the year they joined, then by name.
- **Alumni** are everyone whose position is Alumni: pinned people first, then by name.
- A card shows the photo, the name, the title, the short text in full, the research interests, the links that are filled in (Email, ORCID, Scholar, GitHub) and, from the year joined, "Since 2023". A field that is empty is left out. A person without a photo gets a block with two initials, the first letter of the first and of the last word of the name. The member's page shows the same card as a preview while they type.
- The title of a card is the name of the position: Principal Investigator, Postdoc, PhD Student, Graduate Student, MSc Student, Undergraduate Student, Staff, Visitor, Alumni. When a job title of the person's own is stored, the card prints that in its place. An alumni card says "Alumni" and does not print the year joined; nothing is shown about when the person left or where they are now.

## When a person with a record signs in

A person you keep a record for may sign in one day and submit their own card. When you approve a card that would get the file name of a record, the row says so and the portal asks: "Replace the record kept for <name> with this member's own card?"

- **OK** deletes the record and publishes the member's card in its place, in one step. The person is never listed twice and never missing.
- **Cancel** approves nothing. If this is another person with the same name, open "Edit" on the card, type a different slug, and approve again.
- If the member spells their name differently from the record, the portal cannot see that it is the same person. Before approving, open "Edit" on the card and type the record's file name into "Slug". The question then appears.
- The update job counts each replaced record as a removed card. Three or more replacements between two updates stop it with "N synced cards would be removed"; run it by hand with `allow_shrink` ticked ("When the sync job is red" below).

## The slug

The slug is the card's file name in the repository (`src/content/team/<slug>.md`). It is derived from the name at the first approval and never changes afterwards.

- A card whose slug equals the file of a hand-written entry replaces that entry. This is how the people already on the Team page move to the portal: `sariel-hubner`, `dana-sisou`, and so on.
- A record gets its slug when it is created and shows it as "File name on the site". An adopted entry keeps the name of its file, which is why the record replaces the file.
- If the member spells their name differently from the existing file name, the slug differs and the person appears twice. Before the first approval, open "Edit" and type the existing file name (without `.md`) into "Slug".
- Two published cards can never share a slug; the portal refuses the second one. A member's card that replaces a record takes the record's slug, because the record is deleted in the same step.

## When the Team page updates

Approving a card does not change the site by itself. The job "Sync team cards from the members portal" copies approved cards into the repository and deploys the site.

- The job is scheduled every hour, at 17 minutes past. GitHub starts a scheduled job when it has room, which can be hours later, and in the first night after the schedule was set up (2026-12-03) it started none. So "within the hour", here and in the portal, is the plan and not a promise: when something should be on the site now, start the job by hand as described next.
- "Publish now" in the queue opens that job on GitHub; press "Run workflow" there to skip the wait. A minute or two later the card is live. This needs write access to the repository.
- Before it commits, the job builds the site and runs the site's tests on what it fetched. If that fails it commits nothing and the run is red: the site stays as it was.
- If an approved card has waited more than 90 minutes, the queue shows a warning: open the job and look at its last run.
- After a change, a browser may show the old page for up to ten minutes (GitHub Pages lets it keep a copy that long): reload with Ctrl+Shift+R.
- The member's page says "Approved and live" once the site has the card.

## The Site tab: news

An admin has a third tab, "Site", with four sections: the news of the lab, the shared facts, the page texts and the publications. The first is the news.

- **New post** opens the form: title, day, summary (the line under the title in the lists and in the feed), tags, and the text. The preview beside the form shows the text as the site will set it.
- The text is plain writing with a few marks: an empty line starts a new paragraph, a new line inside a paragraph is a line break, a line that starts with `- ` or `1. ` is a list item, `**bold**`, `*italics*`, a link as `[words](https://…)` or just the address (also `mailto:` and a path of this site such as `/team/`). Anything else, a tag or a picture included, is shown as the characters that were typed. A backslash before `*` or `[` writes that character itself. Pictures are not possible.
- **Save draft** keeps the post for the admins only. **Save and publish** makes it public: the site shows it after its next update, within the hour. The address of a post (`/news/<day>-<title>/`) is set at the first publish and never changes, also when the title or the day changes later.
- A published post can be edited and saved without publishing: the list then says "Changes not published", and the site keeps the published version until "Save and publish".
- **Unpublish** takes the post off the site and keeps it in the portal; publishing it again uses the same address. **Delete** removes it for good.
- The list says where a post stands: "Draft", "Published" (with "on the site" or "waiting for the site"), "Changes not published", "Unpublished". A post that has waited more than 90 minutes for the site raises the same warning as a card.
- **Written by hand** lists the posts that are still files in the repository. "Move into the portal" turns one into a published post under the same address, so it can be edited in the form from then on; nothing changes for a reader.
- Taking a post down needs nothing else: the update job removes up to two posts in one run by itself, the last one included. Only when three or more disappear at once does it stop and ask for a run by hand with `allow_shrink` ticked, because that is also what a wrong or emptied database looks like.

The limits of a post: title 120 characters, summary 300, tags 160, text 20000, a day between 2000 and 2099.

## The Site tab: shared facts

The second section of the "Site" tab holds what the pages share: the name of the lab, the title and the description of the site, the five menu labels, the PI's name, academic title and email, the postal address and the town, the institutes and the funders (a name, a short name, a link), the "Join us" band with its switch, and the names of lab members who are not on the Team page (printed in bold on the Publications page).

- There is no draft here. The form starts from what was saved last, or from what the site shows; the box "What a save changes on the site" lists every difference against the live site as you type, and **Save and publish** makes it public. The site follows at its next update, within the hour.
- "Put back what the site shows" fills the form with the live values again.
- The title of the home page must contain the name of the lab. The menu keeps its five addresses; only the words change.
- What a change does not move: the moving dot strip of the home page, the picture a shared link shows and the map of the Contact page are drawn pictures and keep the old name until the site's owner draws them again; a few sentences (the lead of the Team page, the descriptions of the pages for search engines) name the institutes in their own words.
- The admin list is not part of the form: it stays in the Firebase console ("Who is an admin").

## The Site tab: page texts

The third section of the "Site" tab holds the texts of two pages. Home page: the title over the wheat field, the tagline under it, the mission heading and its paragraph. Research page: the title and the lead, the three questions (a title, a text, and the species shown as small labels), and the study systems (a common name and, where the lab gives one, a Latin name).

- Like the shared facts it has no draft: the form starts from what was saved last, "What a save changes on the site" lists every difference, and **Save and publish** makes it public within the hour.
- Italics on these pages mean the Latin name of a species, and nothing else. A name is in italics when it is a species of a question, the Latin name of a study system, or marked in a text with stars (`*Hordeum spontaneum*`). It is then set in italics wherever it stands, also where it is not marked. The box "How the texts are set" shows the result as you type.
- A Latin name is two words: the genus with a capital and the species (`Triticum dicoccoides`). A subspecies or an author cannot be part of it.
- A heading, the title of a question and a common name are written without italics, so they cannot contain a name that is in italics elsewhere; the form says which one.
- Every text is one paragraph. The three questions keep their pictures by place: the first card shows the tree, the second the seedling, the third the ears of wheat. The number of questions is three; the study systems are three to twelve, in the order of the form.

## The Site tab: publications

The list of the Publications page looks after itself: once a day a job reads the PI's ORCID record and OpenAlex, updates the citation counts and adds new papers. The fourth section of the "Site" tab is for what the job cannot decide. Every answer is carried out at the next update of the site, within the hour ("Update now" opens the update job on GitHub).

- **Waiting for an answer.** A new paper that is not in the PI's ORCID record and has no other lab member among its authors waits here, with its authors (lab members in bold), the reason and a link. **Ours, add it** puts it onto the list; **Not ours** leaves it out, and the job does not ask about it again. "Not ours" is also the answer for a paper that is on the list already under another title. Until the site has updated, "Take the answer back" undoes the answer.
- **Add a paper by its DOI.** For a paper the daily refresh does not find. Type the DOI (`10.1111/eva.12367`) or paste its address at doi.org. The update job looks it up and puts the paper onto the list. A DOI nobody knows stays among the answers as "not on the list" with the reason, and the job asks again once a day: take the answer back to stop that.
- **Papers on the list.** Every paper, with a search box. **Hide** takes a paper off the Publications page, the news rows and the totals. Nothing is deleted: a paper that is not shown stands first in this list, and **Show again** brings it back as it was.
- **Answers.** What was answered so far, the latest first, each with where it stands and "Take the answer back". Taking "not ours" back brings the paper to the waiting list again with the next daily refresh. Taking "ours" or an added DOI back after the paper went onto the list does not remove the paper: nothing leaves the list by itself, so hide it instead.
- A paper that was answered "ours" and still waits has a reason that starts with "it cannot go onto the list by itself": its record names no author, or spells the PI's name in a way the site does not know. That one needs the owner of the site.
- Taking back more than two answers before the site has updated stops the update job, because that is also what a wrong or emptied database looks like. The section says so, and the job then needs one run by hand with `allow_shrink` ticked.

## A member without a Google account

The portal signs in with Google only (since December 2026; the email-and-password form was removed, and the Email/Password provider is switched off in the Firebase console). Any address can be made a Google account without Gmail, at <https://accounts.google.com/signup> ("Use your existing email"). For a person who will not sign in at all, keep a record: see "People without an account".

## When the sync job is red

The details are in `docs/members-sync.md`, "When a run is red". In short:

- **A red `flag-skipped` job**: one card failed the checks and was left out; everyone else was updated. The warning names the card and the reason. Fix the card with "Edit" or ask the member, approve again, run the job again.
- **"0 published cards while N synced file(s) exist"**: the job never empties the Team page by itself. If the last portal card was taken down on purpose, run the job by hand with `allow_shrink` ticked. If not, look at the `published` collection in the Firebase console before doing anything.
- **"N synced cards would be removed (limit 2)"**: the same question on a larger scale. Tick `allow_shrink` only when the removals are intended. A record replaced by the member's own card counts as a removal here, although the person stays on the page.
- **"Members sync failed"**: Firestore could not be reached. Nothing was written; run it again later.
- **"Skipped site document site/facts"** (or `site/texts`): the saved facts or page texts failed the job's check (the warning says which field). The site keeps what it had; save the form again with the field corrected.
- **"N answers about publications would be dropped (limit 2)"**: more than two answers were taken back in the Publications section since the last update. If that was intended, run the job by hand with `allow_shrink` ticked; it holds for the cards and the news in that run too, so look at the other messages first.
- **"Answers about publications not carried out"**: the step that puts accepted papers onto the list failed; the rest was published. Tell the owner of the site.
- The same three messages exist for news posts ("Skipped news post", "0 published news posts while N synced file(s) exist", "N synced news posts would be removed"). For news the last two only appear when three or more posts would go at once: one or two are removed without a question. A refusal of the news does not hold back the cards, and the other way round: the rest is published, and the run is red so that somebody looks.

A red run never damages the live site: the previous deployment stays in place.

## What is stored where

- Firebase (Spark plan, free): the working copies of the cards and photos, the published copies, the news posts (a working copy the admins see, and a public copy while the post is published), the shared facts and the page texts, the answers about publications (public, without the name of who answered), and the admin list. If the free daily quota is used up, only the portal and the sync pause; the public site is not affected.
- This repository: every published card as a file, and the photos. An approved card is public and stays in the repository's public history even after it is taken down.
- The security rules are in `firebase/firestore.rules`. The copy in the Firebase console (Firestore, Rules) is the one that is enforced: after changing the file, run its tests and paste it there again. The tests need the Firebase CLI and Java 21: `pnpm --dir tests/rules install`, then `firebase emulators:exec --only firestore --project demo-members "node --test tests/rules"`.
