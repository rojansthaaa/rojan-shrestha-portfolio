# Rojan Shrestha — Photography Portfolio

A static site. `index.html` fetches `content/site.json` at load time and
renders the nav, home photo, work list, about text, and contact info from
it. Photos live as real files under `images/`, referenced by path from
`content/site.json` — nothing is embedded as base64. Two pieces also carry
interactive 3D scans (`.glb` files under `models/`), rendered with
Google's `<model-viewer>`.

**Live at: https://rojanshrestha.com**, published by Cloudflare Pages: the
project `rojanshrestha` is connected to this repository and builds the website
on Cloudflare's machines after every push to `main` (about a minute), then
serves it from Cloudflare's servers, including one in Kathmandu. It is also at
https://rojanshrestha.pages.dev. GitHub only stores the files; nothing waits on
GitHub Actions.

- Cloudflare's build settings: build command `bash tools/cloudflare_build.sh`,
  build output directory `dist`, production branch `main`.
- `tools/cloudflare_build.sh` copies the files in git to `dist/` (a
  `git archive`, so nothing private), rebuilds the pages, `content/seo.json`
  and the sitemap (`tools/build_seo.py`), writes the photo credits into the
  photos (`tools/photo_rights.py`) and tells Bing which pages changed
  (`tools/indexnow.py`). It never changes the repository. Python 3 standard
  library only.
- `functions/signin/` is the apps' sign-in service (below), a Pages Function.
- Never deploy the working folder by hand (`wrangler pages deploy .`): it
  holds private files that are not in git.

Until the domain's nameservers point at Cloudflare, rojanshrestha.com is still
served by GitHub Pages (the `CNAME` file; leave it in place until the move is
finished). The old workflows (`publish.yml`, `indexnow.yml`) still run there
when GitHub's runners are available; with uploads already processed by the
upload app they only rebuild the pages.

## Signing in to the apps

The upload app and the edit panel have no keys to paste: the owner signs in
with GitHub.

- **Sign in with GitHub** goes to GitHub's own sign-in page (password and
  two-step code), which always asks which account to use. Only the account
  `rojansthaaa` is let in; any other account is refused and the key GitHub gave
  it is cancelled at once.
- The key is a GitHub App user token: it works only where the GitHub App
  *Rojan Shrestha website* is installed (this repository only), with Contents:
  read and write only, and it can't change workflow files. It ends
  after 8 hours, when the tab closes (it is kept in `sessionStorage`), or at
  once with **Sign out**, which cancels it at GitHub.
- GitHub needs the app's client secret to hand out a key, and that must never
  be in a web page, so a small service on Cloudflare does that one step:
  `functions/signin/[[path]].js`, a Pages Function of the project
  rojanshrestha, at https://rojanshrestha.pages.dev/signin/ (and
  rojanshrestha.com/signin/ once the domain is on Cloudflare). Its client secret is set
  in the Cloudflare dashboard (the project's Settings → Variables and Secrets,
  `CLIENT_SECRET`, type Secret); the client ID is in the file. It stores
  nothing. It signs each sign-in's `state` and binds it to the PKCE challenge,
  so a script elsewhere on the website can't skip GitHub's account question.
- The browser side is `apps/signin.js`, shared by both apps.
- The edit panel's preview shows the website inside the panel; there, the
  website runs no scripts from other sites (no Google Analytics, no 3D viewer
  from unpkg.com: a note stands in for the 3D scan), so nothing from outside
  runs next to the signed-in editor.
- If a sign-in ends while the edit panel has unsaved changes, they are kept
  for the same tab (photos in IndexedDB, each checked against its SHA-256
  fingerprint) and come back after signing in again.

## The upload app

**https://rojanshrestha.com/upload/** adds a new story, more photos to a story,
single photographs or tearsheets, from a Mac or a phone. It works on its own:
it makes the website's files on the device and saves them into this repository
through GitHub's API, and Cloudflare publishes them (a minute or two).

- **Sign in with GitHub** (see above).
- **As an app:** in Safari on a Mac, *File → Add to Dock*; on an iPhone,
  *Share → Add to Home Screen*.
- **Everything `tools/ingest.py` did is done on the device:** the 1600px JPG
  copies (tearsheets at higher quality; the camera's location data is left
  out), how light each photo is, the file names and numbers, the addresses of
  new stories, and the records in `content/stories.json`, `singles.json` and
  `tearsheet.json`. A story also gets its `story.txt` and `captions.txt` in
  `stories/<section>/<folder>/`. The result is exactly what `ingest.py` makes,
  so running it again changes nothing. No originals are stored.
- Everything goes into one commit (`Upload: …`). If something else was saved
  meanwhile, the commit is made again on top of it, so nothing is lost.
- A tearsheet from a publication that isn't on the About page yet can carry
  its website, and it is added to `about.outletLinks` automatically.
- The app is `upload/index.html` and `upload/app.js`. It is not in the sitemap
  and asks search engines not to index it.

## The edit panel

**https://rojanshrestha.com/edit/** changes what is already on the website,
from a Mac or a phone, signed in the same way as the upload app (one sign-in
in a tab serves both; the two apps link to each other at the top).

- **What it changes:** the home photo and its description; the About and
  Contact text (bio, facts, worked with, workshops, publication links, email,
  phone, role, social links, rights note); every story (title, text, Google
  description, section, design, captions, photo order by dragging, cover,
  photos replaced, added or removed, or the whole story deleted); the Singles
  and Tearsheet pages.
- **Preview** shows the real website with the unsaved changes (in a frame;
  `index.html` reads `parent.rsDraft` when it is inside `/edit/`, counts no
  visit in Google Analytics and loads no script from another site).
- **Saving** reads the content again at the newest commit and applies only
  what was changed here (a three-way merge), so an upload or another device's
  change is never undone. If the same thing changed in both places, the panel
  asks which to keep. Everything goes into one commit (`Edit: …`), and
  Cloudflare rebuilds the pages.
- **Stories made with the upload app** also keep their title, text and
  captions in `stories/<section>/<folder>/story.txt` and `captions.txt`
  (`ingest.py` reads them on every run), so the panel changes those too, and a
  change of section moves the folder.
- **Photos** are made on the device: 1600px JPG (tearsheets at higher
  quality), which also leaves out the camera's location data. A replaced photo
  gets a new name (`…_v2.jpg`) so no one is shown the old one from a cache;
  photo files nothing points at any more are deleted in the same commit.
- **Recent changes** lists the last edits and uploads; **Undo** on an edit
  makes a new commit that reverses it (later changes stay).
- The panel is `edit/index.html`, `edit/app.js` and
  `edit/manifest.webmanifest`. Like the upload app it is not linked from the
  site, not in the sitemap and asks search engines not to index it.

## Adding stories and photos (no code)

Drop a folder of photos (plus an optional `story.txt`) into `stories/projects/`
or `stories/editorial/`, or photos into `singles/`, on GitHub, then run
`python3 tools/ingest.py` (needs Pillow) and push: it shrinks the photos and
adds them to the content. The GitHub Action `publish.yml` does this too, when
GitHub's runners are available. The upload app is the everyday way. The steps
are in `stories/README.md` and `singles/README.md`.

## Editing content

The edit panel (above) covers the everyday changes. Everything can still be
edited by hand: `content/site.json` (artist info, about text, contact details,
social links, the hand-built pieces) and the files under `images/` or
`models/`. Commit and push, and Cloudflare rebuilds the live site within
about a minute:

```
git add -A
git commit -m "describe the change"
git push
```

The Work page has three sections, listed in `workCategories`: Projects,
Editorial and Tearsheet. Each piece has a `"category"` (`"projects"` or
`"editorial"`) that decides where its cover appears. Editorial and
Tearsheet show "coming soon" until they have content.

To add a tearsheet, put the screenshot under `images/tearsheet/` and add
an entry to the `tearsheet` array in `content/site.json`:

```
{ "publication": "BBC", "date": "March 2026",
  "image": "/images/tearsheet/rojan_shrestha_bbc_march_2026.jpg",
  "alt": "describe the page", "url": "https://link-to-the-article" }
```

`date`, `alt` and `url` are optional. The publication filter appears
automatically once there are two or more publications.

To add single photographs, put the files under `images/singles/` and add
entries to the `singles` array in `content/site.json`:

```
{ "image": "/images/singles/rojan_shrestha_single_name.jpg",
  "title": "optional caption", "alt": "describe the photo" }
```

Only `image` is required. Photos open large when clicked, and the section
shows "coming soon" until the array has entries. After adding photos, run
`python3 tools/build_seo.py` so Google gets the new page and sitemap.

To add a whole new piece, add an entry to the `pieces` array in
`content/site.json` with a `title` and an `images` array of paths, and
put the actual photo files at those paths under `images/`.

## SEO files (run after content changes)

The site is one page that draws itself in the browser, so a script writes a
real page for each route (`about.html`, `contact.html`, `work.html`,
`work/projects.html`, `piece/0.html` ...) with its own title, description,
canonical link, share tags and structured data, plus `content/seo.json` and
`sitemap.xml` (with every photo listed for Google Images). After editing
`content/site.json` or `index.html`, run:

```
python3 tools/build_seo.py
```

then commit everything it changed. Optional: add a `"metaDescription"` to a
piece in `content/site.json` to control the text Google shows for it.

## Local development

```
python3 -m http.server 8000
```
then open `http://localhost:8000`.

## Project structure

```
index.html            the site (fetches content/site.json)
content/site.json      all editable text content
upload/  edit/         the upload app and the edit panel (no server; GitHub's API)
apps/signin.js         Sign in with GitHub, for both apps
functions/signin/      the sign-in service (a Cloudflare Pages Function)
tools/cloudflare_build.sh   Cloudflare's build of the website
images/                real photo files, organized per piece
models/                3D scans (.glb), for pieces that have one
CNAME                  custom domain for GitHub Pages — keep until the move to Cloudflare is done
```

`index_1.html` and `Works/` (in the parent folder, git-ignored) are the
old single-file version and the original full-resolution source photos —
kept locally for reference, not part of the deployed site.

## DNS

The domain is registered at Namecheap. Moving it to Cloudflare: add
`rojanshrestha.com` to the Cloudflare account (Free plan), set the nameservers
at Namecheap to the two Cloudflare gives, then add `rojanshrestha.com` and
`www.rojanshrestha.com` as custom domains of the Pages project `rojanshrestha`.
Email for the domain was forwarded by Namecheap (MX `eforward*.registrar-servers.com`);
on Cloudflare that is Email Routing.

Before the move: `@` has GitHub Pages' A records (185.199.108–111.153) and
`www` is a CNAME to `rojansthaaa.github.io`.
