# Rojan Shrestha — Photography Portfolio

A static site. `index.html` fetches `content/site.json` at load time and
renders the nav, home photo, work list, about text, and contact info from
it. Photos live as real files under `images/`, referenced by path from
`content/site.json` — nothing is embedded as base64. Two pieces also carry
interactive 3D scans (`.glb` files under `models/`), rendered with
Google's `<model-viewer>`.

**Live at: https://rojanshrestha.com** — served by GitHub Pages (Settings
→ Pages), which auto-rebuilds on every push to `main`. The `CNAME` file
at the repo root is what GitHub uses to route the custom domain; leave it
in place. The repo is public, which GitHub Pages requires for free
hosting.

The site is also mirrored at
https://rojan-shrestha-portfolio.pages.dev (Cloudflare Pages) as a second
host — that one does *not* auto-deploy on push; it's updated manually via
`npx wrangler pages deploy .` after a change, kept mainly as a fallback
since Netlify (the original host) hit a free-tier usage cap early on.

## The upload app

**https://rojanshrestha.com/upload/** adds a new story, more photos to a story,
single photographs or tearsheets, from a Mac or a phone. It works on its own:
it saves the photos into this repository through GitHub's API, and the Action
below publishes them (2–3 minutes).

- **First time on each device:** make a key on GitHub (Settings → Developer
  settings → Fine-grained tokens → Generate new token; repository access: only
  `rojan-shrestha-portfolio`; permissions: Contents → Read and write) and paste
  it into the app. The key stays in that device's browser only. Delete the key
  on GitHub to stop a device.
- **As an app:** in Safari on a Mac, *File → Add to Dock*; on an iPhone,
  *Share → Add to Home Screen*.
- Photos are made smaller on the device (longest side 2400px, tearsheets
  3200px) before they are sent; the Action then makes the website's 1600px
  copies.
- A tearsheet from a publication that isn't on the About page yet can carry
  its website, and it is added to `about.outletLinks` automatically.
- The app is `upload/index.html` and `upload/app.js`. It is not in the sitemap
  and asks search engines not to index it.

The Cloudflare mirror is not updated by uploads (see above); deploy it by hand
when it matters.

## Adding stories and photos (no code)

Drop a folder of photos (plus an optional `story.txt`) into `stories/projects/`
or `stories/editorial/`, or photos into `singles/`, on GitHub. A GitHub Action
shrinks the photos, adds them to the site and rebuilds everything. The steps are
in `stories/README.md` and `singles/README.md`. The scripts behind it are
`tools/ingest.py` and `tools/build_seo.py`.

## Editing content

There's no admin panel — edit `content/site.json` directly (artist info,
about text, contact details, social links, piece titles) and add/remove
files under `images/` or `models/`. Commit and push, and the live site at
rojanshrestha.com rebuilds automatically within about a minute:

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
images/                real photo files, organized per piece
models/                3D scans (.glb), for pieces that have one
CNAME                  custom domain for GitHub Pages — do not remove
```

`index_1.html` and `Works/` (in the parent folder, git-ignored) are the
old single-file version and the original full-resolution source photos —
kept locally for reference, not part of the deployed site.

## DNS

`rojanshrestha.com` points at GitHub Pages via four A records on `@`
(185.199.108–111.153) — see GitHub's docs if these ever need to be
re-added at the registrar. `www.rojanshrestha.com` is not currently
configured; add a CNAME for `www` → `rojansthaaa.github.io` at the
registrar if that variant should also resolve.
