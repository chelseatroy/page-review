# page-review

Readers sign in with GitHub, point at any part of a page (select some text, or use the **+** beside a paragraph, figure or demo) and leave a comment. A comment can be:

- **kudos**, from preset buttons like "This clicked for me" or "Love this visual",
- **feedback**, from preset buttons like "Wordy", "Too fast, skipped a step" or "Hard to read (colors, contrast, font size)",
- **a note**, with or without buttons.

The author sees every comment from every site on one dashboard, grouped by page and by the paragraph or figure they point at, with the busiest spots first. Select a group and press **Make an issue** to open a GitHub issue that quotes them and @-mentions the commenters. GitHub then notifies them when the issue is closed, and their comments show **Fixed ✓** on the page.

Readers install nothing. Each site loads one script.

## Adding it to a site

Put this right before `</body>` in the site's layout:

```html
<script src="https://page-review.chelseatroy.workers.dev/review.js" defer
        data-repo="chelseatroy/your-repo"></script>
```

- `data-repo` is the repo the site is built from. If you leave it out, it's guessed from the GitHub Pages address (`chelseatroy.github.io/your-repo/` becomes `chelseatroy/your-repo`).
- `data-page="path+hash"` is for sites that show each page at its own `#hash`, like *Algorithms, Frame by Frame*. Without it, every `#hash` counts as the same page.
- `data-root` is a CSS selector for the part of the page people comment on. It defaults to `main`.
- `data-blocks` adds selectors for things people can point at as a whole, like `".card, .demo"`. Paragraphs, list items, headings, figures, images, SVGs, tables, code, iframes, and the book's walkthroughs, prediction cards, quizzes and Python cells already work.

The site's origin has to be in `ALLOWED_ORIGINS` in `worker/wrangler.jsonc`. `https://chelseatroy.github.io` covers every GitHub Pages site under that account.

If you run your own copy of the tool (see [Setting up your own copy](#setting-up-your-own-copy)), use your copy's address in place of `page-review.chelseatroy.workers.dev`.

## Leaving a review

You need a GitHub account. Nothing to install, and no special link: go to the ordinary page on the site, the same address everyone reads. Any page of a site that has the script line (see [Adding it to a site](#adding-it-to-a-site)) can be reviewed; sites without it show no button.

1. On any page of the site, click **✎ Review this page** in the bottom-right corner. A panel opens on the right (on a phone, it slides up from the bottom).
2. Click **Sign in with GitHub** and approve. GitHub brings you back to the same page, signed in. You stay signed in on that site until you click **Sign out**.
3. Point at what you want to comment on, in one of two ways:
   - **Select some text.** A **💬 Comment** button appears beside it. Click it.
   - **Point at a whole paragraph, figure, animation or demo.** Move the mouse over it and click the **+** that appears at its left edge. On a phone, tap the thing first to make its **+** appear.
4. In the panel, tap any **Kudos** buttons (like "This clicked for me") and any **Feedback** buttons (like "Wordy" or "Too fast, skipped a step") that fit. Tap a button again to un-tap it. Add a note in **Anything else?** if you like. You need at least one button or a note.
5. Click **Save**.

What else you can do:

- **See comments on this page.** They're listed under the form, in the order they appear on the page. Click one to scroll to its spot, which lights up. Highlighted text on the page is amber for feedback and green for kudos; whole paragraphs and figures get a dashed outline. Click highlighted text to find its comment in the list.
- **Delete your own comment** with the **Delete** link under it.
- **Keep reading while reviewing.** The **–** button hides the panel but keeps highlights and the **+** buttons on; the corner button (now **✎ Reviewing**) brings the panel back. The **×** button turns review mode off. Review mode stays on as you move between pages in that browser tab, until you turn it off.
- **Follow up on what happened.** A comment marked **In issue #12** has been turned into a GitHub issue; click the badge to see it. You were @-mentioned there, so GitHub notifies you when it's closed. After that the comment shows **Fixed ✓**.
- If a comment says **This part of the page has changed**, the author edited that spot since the comment was left. The comment is still kept and listed.

Whether you see other reviewers' comments, or only your own, is up to the site's author.

**Finishing a chapter.** On a book that releases chapters for review, like *Algorithms, Frame by Frame*, the panel also asks what you're reviewing for: **accuracy** (is it correct?), **pedagogy** (does it teach well?) or both. When you've finished, click **I've reviewed this chapter**. The book's contents page counts you. The tool remembers your choice for the next chapter, and **Undo** takes your review back.

## Releasing a book's chapters

The tool can keep a status for each chapter of a book: **draft** or **ready for review**. A chapter is a draft until the owner releases it. The book's own code decides what to do with the status; *Algorithms, Frame by Frame* hides drafts from everyone but the owner and shows the owner a **Release for review** button (see `docs/assets/book.js` in that repo).

- `GET /api/book?site=owner/repo` gives each chapter's status, and how many people have reviewed it: in all, for accuracy, and for pedagogy. The owner also sees who. The owner's own reviews and blocked people aren't counted.
- `POST /api/book/status` with `{ site, page, status }` releases a chapter (`"review"`) or takes it back (`"draft"`). Only the owner can do this. Reviews are kept if a chapter goes back to being a draft.
- `review.js` sends the page a `page-review:change` event when someone signs in or out, or finishes a review.

Hiding a draft this way keeps it off the site. If the book's repo is public, its files can still be read there.

## Using the dashboard

The dashboard is where the site's author sees every comment from every site that uses this copy of the tool. Only the GitHub account set as `OWNER_LOGIN` in `worker/wrangler.jsonc` can open it.

1. Go to https://page-review.chelseatroy.workers.dev/dashboard (or `/dashboard` on your own copy's address).
2. Click **Sign in with GitHub**. GitHub asks for permission to open issues in your public repositories; approve it, since **Make an issue** needs it. (If you ever skipped that, a yellow notice on the dashboard has a button to sign in again and allow it.)

What's on it:

- **Feedback tab.** Comments grouped by page, and within a page by the paragraph or figure they point at, busiest first. The number on each group is how many comments it has. The row of buttons above counts each kind of feedback; click one or more to show only those. **Site**, **Status** and the search box narrow things further. **Status** starts on **Not in an issue yet**, which is your to-do list.
- **see it on the page ↗** opens the page with that comment's spot highlighted and the panel open. It does this by adding `?prv_focus=<comment id>` to the page's address. The issues the tool makes use the same kind of link, so you never need to build one by hand.
- **Making an issue.** Tick the comments to act on, or tick a group's box to take the whole group. A bar at the bottom says how many comments and people you've picked; click **Make an issue**. Check the repo and title, edit the body if you like, and leave **Mention the commenters** ticked so GitHub tells them when it's fixed. Click **Create issue**. When the issue is closed (for example by a commit that says `fixes #12`), the comments become **Fixed ✓**. The tool checks once an hour; **Check issues** checks right away. An issue closed as "not planned" shows **Closed** instead.
- **Deleting many comments at once.** On the Feedback or Kudos tab, tick comments, a group's box, or the box beside a page's title to take every comment on that page. Click **Delete selected** in the bar at the bottom and confirm. Use it to clear a chapter once its fixes are in. To delete only one person's comments, pick them in the **Person** filter first; the page's box then takes just theirs. Changing tabs or filters drops anything you can no longer see from your selection, so you only ever delete what's on screen.
- **Kudos tab.** The same view for kudos, so you can see what's working.
- **People tab.** Everyone who has signed in, with how many comments each has left. **Delete all their comments** removes every comment from one person; **Block** stops them leaving new ones (and **Unblock** undoes it).
- **Reviewers see each other's comments.** Untick this so each reviewer sees only their own comments. You always see everything.
- On the site itself, signed in as the owner, the panel has a **Heat map** switch that colors each paragraph and figure by how many people flagged it, and an **All comments ↗** link back to the dashboard.

## How it works

- `worker/public/review.js` is the script that pages load. It draws highlights with the browser's CSS Custom Highlight API, so it never rewrites the page's HTML. Its panel lives in a shadow root, so its styles and the page's styles stay apart. It saves a quote of the selected text, plus the 40 characters on either side, so it can find the spot again after the page is edited. If the text changes too much, the comment is still listed, marked as no longer highlightable.
- `worker/public/dashboard.html` is the owner's dashboard, at `/dashboard` (see [Using the dashboard](#using-the-dashboard)).
- `worker/secret` saves a value from the clipboard as one of the Worker's GitHub secrets (see step 6 below).
- `worker/src/index.js` is a Cloudflare Worker with a D1 database. It handles the GitHub sign-in, stores comments, and opens and checks issues. Its header comment lists every endpoint.
- `worker/src/presets.js` holds the kudos and feedback buttons. Edit that file to change them.
- `worker/migrations/` holds the database tables. To change a table, add a new numbered `.sql` file instead of editing an old one.

### Who sees what

- Anyone with a GitHub account can comment. The site sees only their public name and picture; it asks GitHub for no other permissions.
- **Reviewers see each other's comments** is a switch on the dashboard. When it's off, each reviewer sees only their own.
- The owner (`OWNER_LOGIN`) sees everything on the dashboard, and on the page gets a **Heat map** that colors each paragraph by how many people flagged it.
- On the dashboard's **People** tab the owner can delete all of one person's comments, and block them from leaving more. Blocking can be undone.
- Signing in to the dashboard also asks GitHub for permission to open issues in public repos. That token is stored encrypted, and is used only to open issues and check whether they're closed (once an hour, and when you press **Check issues**).

## Setting up your own copy

This copy of the tool belongs to `chelseatroy`: its dashboard opens only for that account, and only sites under `https://chelseatroy.github.io` can use it. To review your own sites and have your own dashboard, run your own copy. It's free on Cloudflare's free plan. You'll need a Cloudflare account and Node.js.

1. **Get the code.** Fork this repo on GitHub and clone your fork.
2. **Make it yours.** In `worker/wrangler.jsonc`, set `OWNER_LOGIN` to your GitHub username and `ALLOWED_ORIGINS` to your site's origin, like `https://yourname.github.io`. Separate several origins with commas.
3. **Log in to Cloudflare.** From `worker/`, run `npm install`, then `npx wrangler login` and approve in the browser window it opens.
4. **Make the database and deploy.** From `worker/`, run `npx wrangler d1 create page-review` and put the `database_id` it prints into `wrangler.jsonc`. Then run `npm run deploy`. It prints your copy's address, like `https://page-review.yourname.workers.dev`.
5. **Register a GitHub OAuth app.** Go to https://github.com/settings/developers, choose **OAuth Apps** in the left sidebar, and click **New OAuth app**. Fill in:
   - **Application name:** anything; readers see it when they sign in. For example `yourname-page-review`.
   - **Homepage URL:** your copy's address, like `https://page-review.yourname.workers.dev/`
   - **Authorization callback URL** (GitHub may call it **Redirect URI**): your copy's address followed by `/auth/callback`, like `https://page-review.yourname.workers.dev/auth/callback`
   - **Expire user access tokens:** leave it **unchecked**. The dashboard keeps your token to open issues and check them hourly, and doesn't renew expired ones.
   - **Enable Device Flow:** leave it unchecked.

   Click **Register application**. The next page shows the **Client ID**. Click **Generate a new client secret**; GitHub shows the secret only once, so do step 6 right away.
6. **Give the tool the client ID and secret.** On a Mac, copy the Client ID and run `worker/secret ID`, then copy the client secret and run `worker/secret SECRET`. Each should end with "✨ Success!". The script reads the clipboard, so the values never appear on screen. On other systems, run `npx wrangler secret put GITHUB_CLIENT_ID` and then `npx wrangler secret put GITHUB_CLIENT_SECRET` from `worker/`, pasting each value when asked. (You can also add both in the Cloudflare dashboard, under your Worker's **Settings → Variables and Secrets**. Deploys keep them either way, because `wrangler.jsonc` sets `keep_vars`.)
7. **Add it to your site** as in [Adding it to a site](#adding-it-to-a-site), using your copy's address, and open your dashboard at your copy's address plus `/dashboard`.

To deploy automatically when you push changes under `worker/` to `main`, add `CLOUDFLARE_API_TOKEN` (a Cloudflare API token from the "Edit Cloudflare Workers" template, plus D1 Write) and `CLOUDFLARE_ACCOUNT_ID` as repository secrets. `.github/workflows/deploy.yml` then runs on every such push. Until they are added, it skips deploying. Without them, deploy from `worker/` with `npm run deploy`.

Issues in repos that belong to an organization, like `MPCS-51042/materials`, can only be opened if the organization allows the OAuth app. GitHub asks the org owner about this the first time.

## Trying changes locally

From `worker/`, run:

```
npm install
npx wrangler d1 migrations apply page-review --local
printf 'DEV_AUTH=1\nALLOWED_ORIGINS=http://localhost:4100\n' > .dev.vars
npx wrangler dev
```

Serve a site on port 4100 with its script tag pointing at `http://localhost:8787/review.js`. With `DEV_AUTH=1`, `http://localhost:8787/auth/dev?login=anyone&return=<page URL>` signs you in as anyone, without GitHub. Use `login=chelseatroy` to be the owner. Issues aren't really opened locally; they get made-up numbers. `/auth/dev` works only on localhost, and only with `DEV_AUTH=1`.

## License

All of this tool's code carries a creative commons ShareAlike license (CC by-SA).

There are basically four terms you can mix and match in a license:

- Attribution (credit the creator—almost all licenses automatically carry this term)
- ShareAlike (anything using this must carry the same license as this does)
- NonCommercial (don’t sell anything using this)
- NoDerivs (don’t adapt, modify, or remix this)

You can quote my stuff and then sell it (multiple people do it), but when you do, please credit me, and your work automatically can also be remixed and sold.

The exact version is CC BY-SA 4.0. The full legal text is in [LICENSE](LICENSE).
