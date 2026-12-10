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
- `data-page="path+hash"` is for sites that show each page at its own `#hash`, like *Algorithms in Motion*. Without it, every `#hash` counts as the same page.
- `data-root` is a CSS selector for the part of the page people comment on. It defaults to `main`.
- `data-blocks` adds selectors for things people can point at as a whole, like `".card, .demo"`. Paragraphs, list items, headings, figures, images, SVGs, tables, code, iframes, and the book's walkthroughs, prediction cards, quizzes and Python cells already work.

The site's origin has to be in `ALLOWED_ORIGINS` in `worker/wrangler.jsonc`. `https://chelseatroy.github.io` covers every GitHub Pages site under that account.

## How it works

- `worker/public/review.js` is the script that pages load. It draws highlights with the browser's CSS Custom Highlight API, so it never rewrites the page's HTML. Its panel lives in a shadow root, so its styles and the page's styles stay apart. It saves a quote of the selected text, plus the 40 characters on either side, so it can find the spot again after the page is edited. If the text changes too much, the comment is still listed, marked as no longer highlightable.
- `worker/public/dashboard.html` is the owner's dashboard, at `/dashboard`.
- `worker/src/index.js` is a Cloudflare Worker with a D1 database. It handles the GitHub sign-in, stores comments, and opens and checks issues. Its header comment lists every endpoint.
- `worker/src/presets.js` holds the kudos and feedback buttons. Edit that file to change them.
- `worker/migrations/` holds the database tables. To change a table, add a new numbered `.sql` file instead of editing an old one.

### Who sees what

- Anyone with a GitHub account can comment. The site sees only their public name and picture; it asks GitHub for no other permissions.
- **Reviewers see each other's comments** is a switch on the dashboard. When it's off, each reviewer sees only their own.
- The owner (`OWNER_LOGIN`) sees everything on the dashboard, and on the page gets a **Heat map** that colors each paragraph by how many people flagged it.
- On the dashboard's **People** tab the owner can delete all of one person's comments, and block them from leaving more. Blocking can be undone.
- Signing in to the dashboard also asks GitHub for permission to open issues in public repos. That token is stored encrypted, and is used only to open issues and check whether they're closed (once an hour, and when you press **Check issues**).

## Setting it up

1. **A GitHub OAuth app.** On GitHub, go to Settings → Developer settings → OAuth Apps → New OAuth App:
   - Application name: `page-review`
   - Homepage URL: `https://page-review.chelseatroy.workers.dev/`
   - Authorization callback URL: `https://page-review.chelseatroy.workers.dev/auth/callback`

   Then generate a client secret.
2. **The database.** From `worker/`, run `npx wrangler d1 create page-review` and put the `database_id` it prints into `wrangler.jsonc`.
3. **Deploy.** From `worker/`, run `npm run deploy`. That applies the migrations and deploys the Worker.
4. **The secrets.** Run `npx wrangler secret put GITHUB_CLIENT_ID` and `npx wrangler secret put GITHUB_CLIENT_SECRET`, pasting each value when asked. You can also set them in the Cloudflare dashboard under Workers → page-review → Settings → Variables and Secrets.

After that, pushing a change under `worker/` to `main` deploys it through `.github/workflows/deploy.yml`, once the repo has the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. Those are the same kind of secrets the python-exercises backend uses. Until they're added, the workflow skips deploying.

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
