/* Edit panel for rojanshrestha.com
 *
 * Changes the website's text and photos: the About and contact details, the
 * home photo, every story (title, text, captions, photo order, cover, photos
 * replaced, added or removed), the Singles and the Tearsheet pages.
 *
 * Like the Upload app there is no server for the content: the browser talks to
 * GitHub's API itself. The owner signs in with GitHub (apps/signin.js); the key
 * that gives works only on this repository, only for his account, and ends after
 * 8 hours, when the tab closes, or with Sign out.
 *
 * The website's content lives in four files:
 *   content/site.json       hand-written content and the two hand-built stories
 *   content/stories.json    stories made with the Upload app
 *   content/singles.json    single photographs
 *   content/tearsheet.json  tearsheets
 * A story made with the Upload app also keeps its title and captions in
 * stories/<section>/<folder>/story.txt and captions.txt (tools/ingest.py reads
 * them on every publish), so those are changed too.
 *
 * Saving: the files are read again at the newest commit and only the things
 * changed here are applied to them (a three-way merge), so an upload or a
 * change from another device made meanwhile is never undone. If the same thing
 * was changed in both places, the owner chooses which to keep. Everything
 * goes into one commit; "Publish new stories and photos" then rebuilds the
 * pages, and the panel waits until the website shows the change.
 */
(() => {
  'use strict';

  const DEFAULT_REPO = 'rojansthaaa/rojan-shrestha-portfolio';
  const BRANCH = 'main';
  const WORKFLOW = 'publish.yml';
  const API = 'https://api.github.com';
  const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

  const SITE = 'content/site.json';
  const STORIES = 'content/stories.json';
  const SINGLES = 'content/singles.json';
  const TEARS = 'content/tearsheet.json';
  const FILES = [SITE, STORIES, SINGLES, TEARS];
  const EMPTY = { [SITE]: {}, [STORIES]: [], [SINGLES]: [], [TEARS]: [] };
  // lists whose items are told apart by one of their fields
  const KEYED = {
    [SITE]: { pieces: 'slug', singles: 'image', tearsheet: 'image' },
    [STORIES]: { '': 'folder' },
    [SINGLES]: { '': 'image' },
    [TEARS]: { '': 'image' },
  };
  // the website's own photo size (tools/ingest.py: longest side 1600px)
  const PHOTO = { side: 1600, quality: 0.82 };
  const SCREENSHOT = { side: 1600, quality: 0.9 };

  // ---------- small helpers ----------
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const flat = (a) => (a || []).flatMap((x) => (Array.isArray(x) ? x : [x]));
  const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const count = (n, word, plural) => `${n} ${n === 1 ? word : (plural || word + 's')}`;
  const say = (node, text, isError) => { node.textContent = text || ''; node.classList.toggle('err', !!isError); };
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  function eq(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => eq(a[k], b[k]));
  }
  const naturally = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const linkOk = (v) => !oneLine(v) || /^https?:\/\/\S+$/i.test(oneLine(v));
  const baseName = (name) => oneLine(name).replace(/\s*\(.*\)$/, '');
  // what ingest.py does to a story's text, so both always agree
  const cleanText = (s) => String(s || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();

  // ---------- signed in? (apps/signin.js; shared with the Upload app) ----------
  const Auth = window.RSAuth;
  const settings = { repo: DEFAULT_REPO };
  const signedOut = () => Object.assign(new Error('Your sign-in has ended. Sign in again.'), { status: 401, signedOut: true });
  const repoPath = (rest = '') => `/repos/${settings.repo}${rest}`;
  const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

  // ---------- GitHub ----------
  async function gh(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    const key = Auth.token();
    if (!key) throw signedOut();
    headers.Authorization = 'Bearer ' + key;
    if (body) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
      } catch (err) {
        if (attempt < 4) { await sleep(2000 * (attempt + 1)); continue; }
        throw new Error('No connection to GitHub. Check the internet connection and try again.');
      }
      const limited = (res.status === 403 || res.status === 429)
        && (res.headers.get('retry-after') || res.headers.get('x-ratelimit-remaining') === '0');
      if (limited && attempt < 3) {
        await sleep((Number(res.headers.get('retry-after')) || 60) * 1000);
        continue;
      }
      if (res.status >= 500 && attempt < 4) { await sleep(2500 * (attempt + 1)); continue; }
      if (res.status === 401) throw signedOut();
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const err = new Error(data.message || `GitHub answered ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.status === 204 ? null : res.json();
    }
  }
  const decode64 = (b64) => {
    const bin = atob((b64 || '').replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  };
  const headSha = async () => (await gh(repoPath(`/git/ref/heads/${BRANCH}`))).object.sha;
  async function readFile(path, ref) {
    try {
      return decode64((await gh(repoPath(`/contents/${encPath(path)}?ref=${ref}`))).content);
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  async function readJson(path, ref) {
    const text = await readFile(path, ref);
    return text == null ? null : JSON.parse(text);
  }
  const blobText = async (sha) => decode64((await gh(repoPath(`/git/blobs/${sha}`))).content);
  // every file of a commit: path -> blob sha
  async function treeAt(sha) {
    const commit = await gh(repoPath(`/git/commits/${sha}`));
    const tree = await gh(repoPath(`/git/trees/${commit.tree.sha}?recursive=1`));
    const files = new Map();
    (tree.tree || []).forEach((t) => { if (t.type === 'blob') files.set(t.path, t.sha); });
    return { sha, treeSha: commit.tree.sha, files };
  }
  const jsonText = (v) => JSON.stringify(v, null, 2) + '\n';

  // ---------- state ----------
  const state = {
    loaded: false,
    loadedAt: 0,
    head: null,
    base: null,        // the content as it is on GitHub
    draft: null,       // the content with this device's changes
    images: {},        // new photos not saved yet: web path -> { blob, url, light, blobSha }
    thumbs: {},        // photos saved from here, shown from this device until the website has them
    renames: {},       // replaced Singles/Tearsheet photos: file -> { new image -> original image }
    resolutions: {},   // the owner's choices when the same thing changed in two places
    pending: null,     // what "Save again" repeats after a choice: 'save' or an undo
    busy: false,
    saved: false,
    history: null,
  };

  // ---------- reading the content ----------
  const S = (d) => d[SITE];
  const sections = (d) => (S(d).workCategories || []).filter((c) => c.id !== 'singles' && c.id !== 'tearsheet');
  function findStory(d, ref) {
    if (!d || !ref) return null;
    if (ref.kind === 'piece') return (S(d).pieces || []).find((p) => p.slug === ref.id) || null;
    return (d[STORIES] || []).find((s) => s.folder === ref.id) || null;
  }
  // every story, in the website's order: uploads (newest first), then the hand-built ones
  const allStories = (d) => (d[STORIES] || []).map((rec) => ({ ref: { kind: 'upload', id: rec.folder }, rec }))
    .concat((S(d).pieces || []).map((rec) => ({ ref: { kind: 'piece', id: rec.slug }, rec })));
  const coverOf = (rec) => (rec && (rec.cover || flat(rec.images)[0])) || '';
  const sectionOf = (rec) => rec.category || 'projects';
  const thumbSrc = (p) => (state.images[p] && state.images[p].url) || state.thumbs[p] || p;
  const origId = (file, id) => (state.renames[file] && state.renames[file][id]) || id;
  const isDirty = () => !!state.draft && FILES.some((f) => !eq(state.base[f], state.draft[f]));

  // every photo the content points at
  function refsIn(files) {
    const out = new Set();
    const walk = (v) => {
      if (typeof v === 'string') { if (v.startsWith('/images/')) out.add(v); return; }
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (isObj(v)) Object.keys(v).forEach((k) => { if (k.startsWith('/images/')) out.add(k); walk(v[k]); });
    };
    FILES.forEach((f) => walk(files[f]));
    return out;
  }
  // a photo's path changes everywhere inside one record (cover, captions, roles ...)
  function replaceIn(obj, from, to) {
    if (Array.isArray(obj)) return obj.map((v) => replaceIn(v, from, to));
    if (isObj(obj)) {
      const out = {};
      Object.keys(obj).forEach((k) => { out[k === from ? to : k] = replaceIn(obj[k], from, to); });
      return out;
    }
    return obj === from ? to : obj;
  }

  // a thumbnail; on a weak connection a photo that fails is asked for again, twice
  function thumbImg(src, lazy = true) {
    const im = el('img');
    im.alt = '';
    if (lazy) im.loading = 'lazy';
    let tries = 0;
    im.addEventListener('error', () => {
      if (tries++ >= 2 || !src || src.startsWith('blob:')) return;
      setTimeout(() => { im.src = src + (src.includes('?') ? '&' : '?') + 'retry=' + tries; }, 1500 * tries);
    });
    im.src = src;
    return im;
  }

  // ---------- screens ----------
  let settingsOpen = false;
  function showScreen() {
    const on = !!Auth.session();
    $('#connect').hidden = on;
    $('#settings').hidden = !on || !settingsOpen;
    $('#acct').hidden = !on;
    $('#settingsBtn').hidden = settingsOpen;
    const working = on && !settingsOpen && !$('#progress').hidden;
    $('#screen').hidden = !on || settingsOpen || working;
    $('#savebar').hidden = !on || settingsOpen || working || !state.loaded;
    $('#repoLink').textContent = 'github.com/' + settings.repo;
    $('#repoLink').href = 'https://github.com/' + settings.repo;
    $('#whoAmI').textContent = Auth.login();
    $('#untilTime').textContent = Auth.until();
  }

  // ---------- sign in ----------
  $('#signInBtn').addEventListener('click', () => {
    $('#signInBtn').disabled = true;
    say($('#signInMsg'), 'Going to GitHub…');
    Auth.signIn();
  });
  $('#settingsBtn').addEventListener('click', () => { settingsOpen = true; showScreen(); });
  $('#closeSettings').addEventListener('click', () => { settingsOpen = false; showScreen(); });
  $('#signOutBtn').addEventListener('click', async () => {
    if (state.busy) return;
    if (isDirty()) {
      const ok = await ask({ label: 'Sign out', q: 'Sign out and lose your changes?', body: ['Your changes that aren’t saved yet will be lost.'], yes: 'Sign out', danger: true });
      if (!ok) return;
    }
    await Auth.signOut();
    signedOutScreen('You’re signed out.');
  });
  function signedOutScreen(message, isError) {
    settingsOpen = false;
    state.loaded = false;
    $('#progress').hidden = true;
    $('#dialog').hidden = true;
    closePreview();
    $('#signInBtn').disabled = false;
    say($('#signInMsg'), message || '', isError);
    showScreen();
  }
  // the sign-in ended (after 8 hours) with work in progress: keep the work for after signing in again
  async function signInAgain() {
    const dirty = isDirty();
    const kept = dirty && await stash();
    await Auth.signOut();
    signedOutScreen(kept ? 'Your sign-in has ended (it lasts 8 hours). Sign in again: your changes are kept.'
      : dirty ? 'Your sign-in has ended (it lasts 8 hours), and this browser couldn’t keep your unsaved changes. Sign in again.'
      : 'Your sign-in has ended (it lasts 8 hours). Sign in again.', dirty && !kept);
  }

  // unsaved changes, kept in this tab while it signs in again. The photos go to IndexedDB,
  // which the whole website shares, so each is checked against its fingerprint on return.
  const STASH = 'rs-edit-stash';
  const digest = async (blob) => b64(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  function photoStore(mode, work) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('rs-edit', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('photos');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('photos', mode);
        const req = work(tx.objectStore('photos'));
        tx.oncomplete = () => { db.close(); resolve(req && req.result); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }
  async function stash() {
    try {
      const photos = Object.entries(state.images).map(([path, im]) => ({ path, blob: im.blob, light: im.light }));
      const prints = {};
      for (const ph of photos) prints[ph.path] = await digest(ph.blob);
      if (photos.length) await photoStore('readwrite', (s) => s.put(photos, 'stash'));
      sessionStorage.setItem(STASH, JSON.stringify({ base: state.base, draft: state.draft, head: state.head, renames: state.renames, prints }));
      return true;
    } catch (e) {
      return false;
    }
  }
  async function unstash() {
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem(STASH) || 'null'); } catch (e) { kept = null; }
    sessionStorage.removeItem(STASH);
    if (!kept) return false;
    const prints = kept.prints || {};
    let photos = [];
    if (Object.keys(prints).length) {
      try { photos = (await photoStore('readonly', (s) => s.get('stash'))) || []; } catch (e) { photos = []; }
      try { await photoStore('readwrite', (s) => s.delete('stash')); } catch (e) { /* nothing kept */ }
      // every photo back, and each exactly as it was; otherwise none of the changes come back
      const ok = photos.length === Object.keys(prints).length
        && (await Promise.all(photos.map(async (ph) => ph.blob instanceof Blob && prints[ph.path] === await digest(ph.blob)))).every(Boolean);
      if (!ok) return 'lost';
    }
    state.base = kept.base;
    state.draft = kept.draft;
    state.head = kept.head;
    state.renames = kept.renames || {};
    photos.forEach((p) => { state.images[p.path] = { blob: p.blob, url: URL.createObjectURL(p.blob), light: p.light }; });
    return true;
  }

  // ---------- loading ----------
  async function load() {
    const scr = $('#screen');
    scr.textContent = '';
    scr.appendChild(el('p', 'note', 'Reading the website’s content from GitHub…'));
    state.loaded = false;
    showScreen();
    try {
      const head = await headSha();
      const files = await Promise.all(FILES.map((f) => readJson(f, head)));
      state.base = {};
      FILES.forEach((f, i) => { state.base[f] = files[i] == null ? clone(EMPTY[f]) : files[i]; });
      state.draft = clone(state.base);
      state.head = head;
      Object.values(state.images).forEach((im) => URL.revokeObjectURL(im.url));
      state.images = {};
      state.renames = {};
      state.resolutions = {};
      const restored = await unstash();
      if (restored === 'lost') {
        state.base = {};
        FILES.forEach((f, i) => { state.base[f] = files[i] == null ? clone(EMPTY[f]) : files[i]; });
        state.draft = clone(state.base);
        state.head = head;
        state.renames = {};
      }
      state.loaded = true;
      state.loadedAt = Date.now();
      state.history = null;
      showScreen();
      render();
      if (restored === true) say($('#saveWhat'), 'Your changes from before signing in are back. ' + $('#saveWhat').textContent);
      if (restored === 'lost') say($('#saveWhat'), 'Your changes from before signing in couldn’t be brought back, so the editor shows the website as it is.', true);
    } catch (e) {
      if (e.signedOut) { signInAgain(); return; }
      scr.textContent = '';
      let text = e.message;
      if (e.status === 403 || e.status === 404) text = 'You’re signed in, but GitHub didn’t let the app read the website. The website’s GitHub App must be installed on rojan-shrestha-portfolio, with Contents: Read and write.';
      scr.appendChild(el('p', 'msg err', text));
      const again = el('button', 'link', 'Try again');
      again.type = 'button';
      again.addEventListener('click', load);
      scr.appendChild(again);
    }
  }
  // coming back to the app later: read the content again, unless there is work in progress
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || state.busy) return;
    if (state.loaded && !Auth.session()) { signInAgain(); return; }
    if (state.loaded && !isDirty() && $('#progress').hidden && Date.now() - state.loadedAt > 2 * 60e3) load();
  });

  // ---------- routes ----------
  function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((p) => {
      try { return decodeURIComponent(p); } catch (e) { return p; }
    });
    return { view: parts[0] || '', a: parts[1], b: parts[2] };
  }
  const storyHash = (ref) => `#/story/${ref.kind}/${encodeURIComponent(ref.id)}`;
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

  function render() {
    if (!state.loaded || !Auth.session()) return;
    const { view, a, b } = route();
    const scr = $('#screen');
    scr.textContent = '';
    if (view === 'home') renderHome(scr);
    else if (view === 'about') renderAbout(scr);
    else if (view === 'story' && (a === 'piece' || a === 'upload') && b) renderStory(scr, { kind: a, id: b });
    else if (view === 'singles' || view === 'tearsheet') renderGallery(scr, view);
    else renderEverything(scr);
    changed();
  }

  // ---------- building blocks ----------
  function back(scr) {
    const a = el('a', 'back', '← Everything');
    a.href = '#/';
    scr.appendChild(a);
  }
  function btn(text, cls, onClick) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  // a text field bound to the content: get/set work on any copy (draft or base)
  function field({ label, aria = '', get, set, area = false, rows = 2, type = 'text', placeholder = '', hint = '', check = null, list = '', onInput = null }) {
    const wrap = el('label', 'field');
    const lab = el('span', 'lbl', label);
    // rows of a list show their labels once, above the first row (on a phone, on every row)
    if (!oneLine(label)) { lab.textContent = aria; wrap.classList.add('bare'); }
    const input = area ? el('textarea') : el('input');
    if (area) input.rows = rows; else input.type = type;
    if (list) input.setAttribute('list', list);
    if (aria || !oneLine(label)) input.setAttribute('aria-label', aria || label);
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    if (type === 'url' || type === 'email') { input.autocapitalize = 'off'; input.spellcheck = false; }
    const read = (d) => { try { const v = get(d); return v == null ? '' : String(v); } catch (e) { return ''; } };
    input.value = read(state.draft);
    const h = el('span', 'hint', hint);
    const update = () => {
      wrap.classList.toggle('changed', input.value !== read(state.base));
      const c = check && check(input.value);
      h.className = 'hint' + (c ? ' ' + c.level : '');
      h.textContent = c ? c.text : hint;
      h.hidden = !h.textContent;
    };
    input.addEventListener('input', () => {
      set(state.draft, input.value);
      update();
      if (onInput) onInput(input.value);
      changed();
    });
    wrap.append(lab, input, h);
    update();
    return wrap;
  }
  // set a value, or leave the field out when it is empty and wasn't there before
  function put(obj, key, value, baseObj) {
    if (!obj) return;
    if (value === '' && !(baseObj && Object.prototype.hasOwnProperty.call(baseObj, key))) delete obj[key];
    else obj[key] = value;
  }
  const urlCheck = (v) => {
    if (!oneLine(v)) return null;
    if (!linkOk(v)) return { level: 'err', text: 'A link starts with https://' };
    if (/^http:/i.test(oneLine(v))) return { level: 'warn', text: 'Most websites start with https:// now.' };
    return null;
  };
  const altCheck = (v) => (oneLine(v) ? null : { level: 'warn', text: 'Empty: Google won’t know what this photo shows.' });

  // ---------- 1 · everything ----------
  function row(list, { href, thumb, title, sub, dirty }) {
    const li = el('li');
    const a = el('a');
    a.href = href;
    if (thumb) a.appendChild(thumbImg(thumbSrc(thumb))); else a.appendChild(el('span', 'ph'));
    const body = el('div');
    body.appendChild(el('div', 't', title));
    const s = el('div', 's', sub);
    if (dirty) s.appendChild(el('span', 'dirty', ' · changed, not saved yet'));
    body.appendChild(s);
    a.append(body, el('span', 'go', '→'));
    li.appendChild(a);
    list.appendChild(li);
  }

  function renderEverything(scr) {
    const d = state.draft;
    const b = state.base;
    scr.appendChild(el('h1', 'lead', 'What do you want to change?'));
    scr.appendChild(el('p', 'note', 'Changes you make here go live on rojanshrestha.com when you press Save. To add new stories or photos, use Upload.'));
    const top = el('ul', 'rows');
    row(top, { href: '#/home', thumb: S(d).home && S(d).home.photo, title: 'Home', sub: 'The photo on the first page', dirty: !eq(S(d).home, S(b).home) });
    row(top, {
      href: '#/about', title: 'About and contact',
      sub: 'Bio, facts, worked with, workshops, publication links, email, phone, social links',
      dirty: !eq(S(d).about, S(b).about) || !eq(S(d).artist, S(b).artist),
    });
    scr.appendChild(top);

    const stories = allStories(d);
    sections(d).forEach((sec) => {
      scr.appendChild(el('h2', 'lbl', sec.label || sec.id));
      const mine = stories.filter((s) => sectionOf(s.rec) === sec.id);
      if (!mine.length) {
        scr.appendChild(el('div', 'empty', 'No stories yet. Stories you add with Upload appear here.'));
        return;
      }
      const ul = el('ul', 'rows');
      mine.forEach(({ ref, rec }) => row(ul, {
        href: storyHash(ref), thumb: coverOf(rec), title: rec.title || 'Untitled',
        sub: count(flat(rec.images).length, 'photo') + (ref.kind === 'piece' ? ' · hand-built design' : ''),
        dirty: !eq(rec, findStory(b, ref)),
      }));
      scr.appendChild(ul);
    });
    // stories deleted here but not saved yet
    const gone = allStories(b).filter(({ ref }) => !findStory(d, ref));
    if (gone.length) {
      scr.appendChild(el('h2', 'lbl', 'Deleted, not saved yet'));
      const ul = el('ul', 'rows hist');
      gone.forEach(({ ref, rec }) => {
        const li = el('li');
        li.appendChild(el('span', 'm', rec.title));
        li.appendChild(el('span', 'st', 'leaves the website when you save'));
        li.appendChild(btn('Bring back', 'link', () => { restoreStory(ref); render(); }));
        ul.appendChild(li);
      });
      scr.appendChild(ul);
    }

    scr.appendChild(el('h2', 'lbl', 'Work pages'));
    const work = el('ul', 'rows');
    const singles = d[SINGLES] || [];
    const tears = d[TEARS] || [];
    row(work, { href: '#/singles', thumb: singles[0] && singles[0].image, title: 'Singles', sub: singles.length ? count(singles.length, 'photo') : 'No photos yet', dirty: !eq(singles, b[SINGLES]) });
    row(work, { href: '#/tearsheet', thumb: tears[0] && tears[0].image, title: 'Tearsheet', sub: count(tears.length, 'page'), dirty: !eq(tears, b[TEARS]) });
    scr.appendChild(work);

    scr.appendChild(el('h2', 'lbl', 'Recent changes'));
    const hist = el('ul', 'rows hist');
    hist.appendChild(el('li', 'st', 'Looking at GitHub…'));
    scr.appendChild(hist);
    loadHistory(hist);
  }

  // ---------- 2 · home ----------
  function renderHome(scr) {
    back(scr);
    scr.appendChild(el('span', 'lbl', 'Home'));
    scr.appendChild(el('h1', 'lead', 'The photo on the first page'));
    scr.appendChild(el('p', 'note', 'Shown on its own, in the middle of the page. It is also the picture shown when someone shares a link to the website.'));
    const home = () => S(state.draft).home || (S(state.draft).home = {});
    const ph = el('div', 'photo');
    ph.style.gridTemplateColumns = 'minmax(0, 260px) minmax(0, 1fr)';
    const th = el('div', 'thumb');
    const im = thumbImg(thumbSrc(home().photo || ''), false);
    im.style.width = im.style.height = '260px';
    th.appendChild(im);
    if (home().photo !== (S(state.base).home || {}).photo) th.appendChild(el('span', 'tag new', 'New photo'));
    const f = el('div', 'pfields');
    f.appendChild(field({
      label: 'Description for Google (not shown on the page)', area: true,
      get: (d) => (S(d).home || {}).alt,
      set: (d, v) => put(home(), 'alt', v, S(state.base).home),
      check: altCheck,
    }));
    const tools = el('div', 'ptools');
    tools.appendChild(btn('Replace photo', '', async () => {
      const [file] = await chooseFiles(false);
      if (!file) return;
      const p = await preparePhoto(file, PHOTO);
      if (!p) return;
      const old = home().photo || '/images/home/rojan_shrestha.jpg';
      const path = versionPath(old);
      dropUnsaved(old);
      state.images[path] = p;
      home().photo = path;
      render();
    }));
    f.appendChild(tools);
    ph.append(th, f);
    scr.appendChild(ph);
  }

  // ---------- 3 · about and contact ----------
  const SOCIAL = { instagram: 'Instagram', linkedin: 'LinkedIn', facebook: 'Facebook', x: 'X (Twitter)', muckrack: 'Muck Rack', journalist: 'Journalist.net', behance: 'Behance', imagepasal: 'Image Pasal' };
  function renderAbout(scr) {
    back(scr);
    scr.appendChild(el('h1', 'lead', 'About and contact'));
    scr.appendChild(el('p', 'note', 'The About and Contact pages. The first sentence of the bio is the large statement at the top of the About page.'));
    const ab = (d) => S(d).about || (S(d).about = {});
    const ar = (d) => S(d).artist || (S(d).artist = {});

    scr.appendChild(field({ label: 'Bio', area: true, rows: 9, get: (d) => ab(d).bio, set: (d, v) => { ab(d).bio = v; } }));

    scr.appendChild(el('span', 'lbl', 'Facts'));
    scr.appendChild(stringList({ get: (d) => ab(d).facts, make: (d) => (ab(d).facts = []), label: 'Fact', add: '+ Add a fact', placeholder: 'Available for assignments & prints' }));
    scr.appendChild(el('span', 'lbl', 'Worked with'));
    scr.appendChild(stringList({ get: (d) => ab(d).workedWith, make: (d) => (ab(d).workedWith = []), label: 'Name', add: '+ Add a name', placeholder: 'NurPhoto (contributor)' }));

    scr.appendChild(el('span', 'lbl', 'Workshops / fellowship'));
    scr.appendChild(workshopList(ab));

    scr.appendChild(el('h2', 'lbl', 'Contact'));
    const c1 = el('div', 'two');
    c1.appendChild(field({ label: 'Email', type: 'email', get: (d) => ar(d).email, set: (d, v) => { ar(d).email = v; }, check: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(oneLine(v)) ? null : { level: 'err', text: 'This doesn’t look like an email address.' }) }));
    c1.appendChild(field({ label: 'Phone', type: 'tel', get: (d) => ar(d).phone, set: (d, v) => { ar(d).phone = v; } }));
    scr.appendChild(c1);
    scr.appendChild(field({ label: 'Role (under your name on the Contact page)', get: (d) => ar(d).role, set: (d, v) => { ar(d).role = v; } }));

    scr.appendChild(el('h2', 'lbl', 'Social links'));
    const social = (d) => ar(d).social || (ar(d).social = {});
    const keys = Object.keys(social(state.draft));
    Object.keys(SOCIAL).forEach((k) => { if (!keys.includes(k)) keys.push(k); });
    const grid = el('div', 'two');
    keys.forEach((k) => grid.appendChild(field({
      label: SOCIAL[k] || k, type: 'url', placeholder: 'https://',
      get: (d) => ((S(d).artist || {}).social || {})[k],
      set: (d, v) => put(social(d), k, oneLine(v), (S(state.base).artist || {}).social),
      check: urlCheck,
    })));
    scr.appendChild(grid);

    scr.appendChild(el('h2', 'lbl', 'Publication links'));
    scr.appendChild(el('p', 'note', 'On the About page, these publications link to their websites. A note in brackets, such as “NurPhoto (contributor)”, uses the link of the name before it.'));
    scr.appendChild(outletList());

    scr.appendChild(el('h2', 'lbl', 'Rights'));
    scr.appendChild(field({
      label: 'Note on the Contact page', area: true,
      get: (d) => ((S(d).artist || {}).rights || {}).note,
      set: (d, v) => { const a = ar(d); a.rights = a.rights || {}; a.rights.note = v; },
    }));
  }

  // a list of single lines (facts, worked with)
  function stringList({ get, make, label, add, placeholder }) {
    const box = el('div');
    const draw = () => {
      box.textContent = '';
      const ul = el('ul', 'lines');
      const items = get(state.draft) || [];
      items.forEach((v, i) => {
        const li = el('li');
        li.appendChild(field({
          label: '', aria: label, placeholder,
          get: (d) => (get(d) || [])[i],
          set: (d, val) => { (get(d) || make(d))[i] = val; },
        }));
        li.appendChild(btn('×', 'x', () => { get(state.draft).splice(i, 1); draw(); changed(); }));
        li.lastChild.setAttribute('aria-label', 'Remove this line');
        ul.appendChild(li);
      });
      box.appendChild(ul);
      box.appendChild(btn(add, 'addrow', () => { (get(state.draft) || make(state.draft)).push(''); draw(); changed(); focusLast(box); }));
    };
    draw();
    return box;
  }
  const focusLast = (box) => { const all = box.querySelectorAll('input, textarea'); if (all.length) all[all.length - 1].focus(); };

  function workshopList(ab) {
    const box = el('div');
    const list = (d) => ab(d).workshops || (ab(d).workshops = []);
    const draw = () => {
      box.textContent = '';
      const ul = el('ul', 'lines');
      list(state.draft).forEach((w, i) => {
        const li = el('li');
        const g = el('div', 'ws');
        const item = (d) => list(d)[i] || {};
        const first = i === 0;
        g.appendChild(field({ label: first ? 'Workshop' : '', aria: 'Workshop', get: (d) => item(d).title, set: (d, v) => { list(d)[i].title = v; } }));
        g.appendChild(field({ label: first ? 'Place' : '', aria: 'Place', get: (d) => item(d).place, set: (d, v) => { list(d)[i].place = v; } }));
        g.appendChild(field({ label: first ? 'Year' : '', aria: 'Year', get: (d) => item(d).year, set: (d, v) => { list(d)[i].year = v; } }));
        g.appendChild(field({ label: first ? 'Link' : '', aria: 'Link', type: 'url', placeholder: 'https://', get: (d) => item(d).url, set: (d, v) => put(list(d)[i], 'url', oneLine(v), (ab(state.base).workshops || [])[i]), check: urlCheck }));
        li.appendChild(g);
        li.appendChild(btn('×', 'x', () => { list(state.draft).splice(i, 1); draw(); changed(); }));
        li.lastChild.setAttribute('aria-label', 'Remove this workshop');
        ul.appendChild(li);
      });
      box.appendChild(ul);
      box.appendChild(btn('+ Add a workshop', 'addrow', () => {
        list(state.draft).push({ title: '', place: '', year: '' });
        draw();
        changed();
        const f = box.querySelectorAll('.ws');
        if (f.length) f[f.length - 1].querySelector('input').focus();
      }));
    };
    draw();
    return box;
  }

  // publication name -> website (about.outletLinks), edited as rows
  function outletList() {
    const box = el('div');
    const links = (d) => { const a = S(d).about || (S(d).about = {}); return a.outletLinks || (a.outletLinks = {}); };
    let rows = Object.entries(links(state.draft)).map(([name, url]) => ({ name, url }));
    const commit = () => {
      const out = {};
      // a publication without a website is shown as plain text, so it isn't kept here
      rows.forEach((r) => { const n = oneLine(r.name); if (n && oneLine(r.url) && !(n in out)) out[n] = oneLine(r.url); });
      S(state.draft).about.outletLinks = out;
    };
    const draw = () => {
      box.textContent = '';
      const ul = el('ul', 'lines');
      const baseLinks = (S(state.base).about || {}).outletLinks || {};
      rows.forEach((r, i) => {
        const li = el('li');
        const g = el('div', 'ol');
        const name = field({ label: i === 0 ? 'Publication' : '', aria: 'Publication', get: (d) => (d === state.base ? (r.name in baseLinks ? r.name : '\u0000') : r.name), set: (d, v) => { r.name = v; commit(); } });
        const url = field({ label: i === 0 ? 'Website' : '', aria: 'Website', type: 'url', placeholder: 'https://', get: (d) => (d === state.base ? baseLinks[r.name] : r.url), set: (d, v) => { r.url = v; commit(); }, check: urlCheck });
        g.append(name, url);
        li.appendChild(g);
        li.appendChild(btn('×', 'x', () => { rows.splice(i, 1); commit(); draw(); changed(); }));
        li.lastChild.setAttribute('aria-label', 'Remove this publication');
        ul.appendChild(li);
      });
      box.appendChild(ul);
      box.appendChild(btn('+ Add a publication', 'addrow', () => { rows.push({ name: '', url: '' }); draw(); focusLast(box.querySelector('.lines li:last-child') || box); }));
    };
    draw();
    return box;
  }

  // ---------- 4 · a story ----------
  const LAYOUTS = {
    '': ['Standard', 'Photos one after another on white.'],
    essay: ['Photo essay, like Bitter Sugar', 'A slow photo essay: night photographs run edge to edge on black.'],
    rooms: ['Room and dark, like If you could do it all again', 'The page switches between a white room and the dark.'],
  };
  const ROLE_NAMES = { night: 'Night', small: 'Small', medium: 'Medium', alone: 'Alone', dark: 'Dark', strip: 'Strip', wipe: 'Before / after' };
  function rolesOf(rec, src) {
    const out = [];
    Object.keys(ROLE_NAMES).forEach((k) => {
      const v = rec[k];
      if (v === src || (Array.isArray(v) && v.includes(src))) out.push(ROLE_NAMES[k]);
    });
    return out;
  }

  function renderStory(scr, ref) {
    const rec = () => findStory(state.draft, ref);
    const baseRec = () => findStory(state.base, ref);
    back(scr);
    if (!rec()) {
      scr.appendChild(el('h1', 'lead', 'This story isn’t here any more'));
      scr.appendChild(el('p', 'note', 'It may have been deleted, here or on another device.'));
      return;
    }
    const piece = ref.kind === 'piece';
    const secLabel = () => (sections(state.draft).find((c) => c.id === sectionOf(rec())) || {}).label || 'Projects';
    const kicker = el('span', 'lbl', `${secLabel()} · Story${piece ? ' · hand-built design' : ''}`);
    const lead = el('h1', 'lead', rec().title);
    scr.append(kicker, lead);
    scr.appendChild(el('p', 'note', `Address: rojanshrestha.com/${rec().slug} — it stays the same if you change the title.`));

    const r = (d) => findStory(d, ref) || {};
    const top = el('div', 'two');
    top.appendChild(field({
      label: 'Title', get: (d) => r(d).title, set: (d, v) => { r(d).title = v; },
      check: (v) => (oneLine(v) ? null : { level: 'err', text: 'A story needs a title.' }),
      onInput: (v) => { lead.textContent = v || 'Untitled'; },
    }));
    const layout = () => r(state.draft).layout || '';
    const placeBox = el('div');
    const drawPlace = () => {
      placeBox.textContent = '';
      if (layout() === 'essay') {
        placeBox.appendChild(field({ label: 'Place (photo essay)', placeholder: 'Sarlahi, Nepal', get: (d) => r(d).place, set: (d, v) => put(r(d), 'place', v, baseRec()) }));
      }
    };
    drawPlace();
    top.appendChild(placeBox);
    scr.appendChild(top);

    // section
    const secs = sections(state.draft);
    if (secs.length > 1) {
      const wrap = el('div', 'field');
      wrap.appendChild(el('span', 'lbl', 'Section'));
      const ch = el('div', 'choice');
      secs.forEach((sec) => {
        const lab = el('label');
        const radio = el('input');
        radio.type = 'radio';
        radio.name = 'section';
        radio.value = sec.id;
        radio.checked = sectionOf(rec()) === sec.id;
        radio.addEventListener('change', () => {
          rec().category = sec.id;
          kicker.textContent = `${sec.label} · Story${piece ? ' · hand-built design' : ''}`;
          wrap.classList.toggle('changed', sec.id !== sectionOf(baseRec() || {}));
          changed();
        });
        lab.append(radio, el('span', null, sec.label));
        ch.appendChild(lab);
      });
      wrap.appendChild(ch);
      wrap.classList.toggle('changed', sectionOf(rec()) !== sectionOf(baseRec() || {}));
      scr.appendChild(wrap);
    }

    // design: only stories made with the Upload app choose it here
    if (!piece) {
      const wrap = el('label', 'field');
      wrap.appendChild(el('span', 'lbl', 'Design'));
      const sel = el('select');
      Object.entries(LAYOUTS).forEach(([k, [name]]) => sel.appendChild(new Option(name, k)));
      sel.value = layout();
      const note = el('span', 'hint', LAYOUTS[sel.value][1]);
      sel.addEventListener('change', () => {
        put(rec(), 'layout', sel.value, baseRec());
        note.textContent = LAYOUTS[sel.value][1];
        wrap.classList.toggle('changed', sel.value !== ((baseRec() || {}).layout || ''));
        drawPlace();
        changed();
      });
      wrap.append(sel, note);
      wrap.classList.toggle('changed', sel.value !== ((baseRec() || {}).layout || ''));
      scr.appendChild(wrap);
    }

    scr.appendChild(field({ label: 'Text', area: true, rows: 7, hint: 'A blank line starts a new paragraph.', get: (d) => r(d).description, set: (d, v) => { r(d).description = v; } }));
    const gd = (v) => {
      const n = oneLine(v).length;
      if (!n) return { level: '', text: 'Shown under the title in Google’s results. Empty: Google uses the start of the text.' };
      return { level: n > 170 ? 'warn' : '', text: `${n} characters. Google shows about 155.` };
    };
    scr.appendChild(field({ label: 'Description for Google', area: true, get: (d) => r(d).metaDescription, set: (d, v) => put(r(d), 'metaDescription', v, baseRec()), check: gd }));

    // photos
    const head = el('div', 'sechead');
    const countLbl = el('span', 'lbl');
    head.appendChild(countLbl);
    const addMsg = el('span', 'small');
    head.appendChild(addMsg);
    head.appendChild(btn('+ Add photos', 'addrow', () => addStoryPhotos(ref, addMsg, drawPhotos)));
    scr.appendChild(head);
    scr.appendChild(el('p', 'note', 'Drag ⋮⋮ to change the order (or select it and use the arrow keys).'));
    if (piece) {
      const lay = rec().layout;
      scr.appendChild(el('div', 'box', lay === 'rooms'
        ? 'This story has a hand-built design. Photos marked DARK, STRIP or BEFORE / AFTER keep that role wherever you move them. You’ll be asked before removing one.'
        : 'This story has a hand-built design. Photos marked NIGHT, SMALL, MEDIUM or ALONE keep that role wherever you move them. You’ll be asked before removing one.'));
    }
    const ul = el('ul', 'photos');
    scr.appendChild(ul);
    function drawPhotos(focusIndex) {
      ul.textContent = '';
      const units = rec().images || [];
      countLbl.textContent = `Photos · ${flat(units).length}`;
      let n = 0;
      const baseRefs = new Set(flat((baseRec() || {}).images));
      units.forEach((unit, i) => {
        const srcs = Array.isArray(unit) ? unit : [unit];
        const li = el('li', 'photo' + (srcs.length > 1 ? ' pair' : ''));
        const grip = btn('⋮⋮', 'grip', () => {});
        grip.setAttribute('aria-label', `Move ${srcs.length > 1 ? 'this pair' : 'photo ' + pad(n + 1)}. Drag, or use the arrow keys.`);
        li.appendChild(grip);
        const thumbs = el('div', 'thumbs');
        const fields = el('div', 'pfields');
        srcs.forEach((src, k) => {
          n++;
          const th = el('div', 'thumb');
          th.appendChild(thumbImg(thumbSrc(src)));
          th.appendChild(el('span', 'num', pad(n) + (srcs.length > 1 ? ' · ' + (k ? 'right' : 'left') : '')));
          if (coverOf(rec()) === src) th.appendChild(el('span', 'tag cover', 'Cover'));
          rolesOf(rec(), src).forEach((t) => th.appendChild(el('span', 'tag', t)));
          if (!baseRefs.has(src)) th.appendChild(el('span', 'tag new', 'New'));
          thumbs.appendChild(th);

          const one = el('div', 'one');
          if (srcs.length > 1) one.appendChild(el('span', 'lbl', k ? 'Right' : 'Left'));
          one.appendChild(field({
            label: piece ? 'Caption (shown under the photo, optional)' : 'Caption (shown under the photo, and Google’s description of it)',
            area: true,
            get: (d) => (r(d).captions || {})[src],
            set: (d, v) => setCaption(r(d), src, v, !piece),
          }));
          if (piece) {
            one.appendChild(field({
              label: 'Description for Google (not shown on the page)', area: true,
              get: (d) => (r(d).alt || {})[src],
              set: (d, v) => { const x = r(d); x.alt = x.alt || {}; if (v === '' && !((baseRec() || {}).alt || {})[src]) delete x.alt[src]; else x.alt[src] = v; },
              check: altCheck,
            }));
          }
          const tools = el('div', 'ptools');
          tools.appendChild(btn('Replace', '', () => replaceStoryPhoto(ref, src, drawPhotos)));
          const cov = btn('Make cover', '', () => {
            const x = rec();
            if (flat(x.images)[0] === src && !(baseRec() || {}).cover) delete x.cover; else x.cover = src;
            drawPhotos();
            changed();
          });
          cov.disabled = coverOf(rec()) === src;
          tools.appendChild(cov);
          tools.appendChild(btn('Remove', 'del', () => removeStoryPhoto(ref, src, drawPhotos)));
          one.appendChild(tools);
          fields.appendChild(one);
        });
        li.append(thumbs, fields);
        ul.appendChild(li);
      });
      if (focusIndex != null) { const g = ul.querySelectorAll('.grip')[focusIndex]; if (g) g.focus(); }
    }
    sortable(ul, (from, to, byKey) => {
      const units = rec().images;
      units.splice(to, 0, units.splice(from, 1)[0]);
      drawPhotos(byKey ? to : null);
      changed();
    });
    drawPhotos();

    const danger = el('div');
    danger.style.marginTop = '64px';
    danger.appendChild(btn('Delete this story', 'link', () => deleteStory(ref)));
    danger.lastChild.style.color = 'var(--red)';
    scr.appendChild(danger);
  }

  function setCaption(rec, src, v, alsoAlt) {
    rec.captions = rec.captions || {};
    if (v === '') delete rec.captions[src]; else rec.captions[src] = v;
    if (alsoAlt) {                      // stories made with Upload: the caption is also the description (as ingest.py does)
      rec.alt = rec.alt || {};
      if (v === '') delete rec.alt[src]; else rec.alt[src] = v;
    }
  }

  // the next free file name for a photo in this story: same folder and name, next number
  function nextStoryPath(ref) {
    const rec = findStory(state.draft, ref);
    const all = flat(rec.images).concat(flat((findStory(state.base, ref) || {}).images));
    const taken = takenPaths();
    let prefix = null;
    let width = 2;
    let max = 0;
    all.forEach((p) => {
      const m = /^(.*_)(\d+)(?:_v\d+)?\.jpe?g$/i.exec(p);
      if (!m) return;
      if (!prefix) prefix = m[1];
      if (m[1] === prefix) { max = Math.max(max, Number(m[2])); width = Math.max(width, m[2].length); }
    });
    if (!prefix) prefix = `/images/${rec.slug}/rojan_shrestha_${rec.slug.replace(/-/g, '_')}_`;
    let n = max + 1;
    while (taken.has(`${prefix}${pad(n, width)}.jpg`)) n++;
    return `${prefix}${pad(n, width)}.jpg`;
  }
  // a replaced photo gets a new name (…_v2.jpg), so nobody is shown the old one from a cache
  function versionPath(old) {
    const taken = takenPaths();
    const m = /^(.*?)(?:_v(\d+))?\.(?:jpe?g|png|webp)$/i.exec(old) || [null, old.replace(/\.[^./]+$/, ''), null];
    let n = Math.max(2, (Number(m[2]) || 1) + 1);
    while (taken.has(`${m[1]}_v${n}.jpg`)) n++;
    return `${m[1]}_v${n}.jpg`;
  }
  const takenPaths = () => new Set([...refsIn(state.base), ...refsIn(state.draft), ...Object.keys(state.images)]);
  // a photo added here and then replaced or removed again is simply forgotten
  function dropUnsaved(path) {
    const im = state.images[path];
    if (im && !refsIn(state.draft).has(path)) { URL.revokeObjectURL(im.url); delete state.images[path]; }
  }
  function forgetIfUnused(path) {
    const im = state.images[path];
    if (im && !refsIn(state.draft).has(path)) { URL.revokeObjectURL(im.url); delete state.images[path]; }
  }

  async function replaceStoryPhoto(ref, src, redraw) {
    const [file] = await chooseFiles(false);
    if (!file) return;
    const p = await preparePhoto(file, PHOTO);
    if (!p) return;
    const path = versionPath(src);
    state.images[path] = p;
    const list = ref.kind === 'piece' ? S(state.draft).pieces : state.draft[STORIES];
    const i = list.indexOf(findStory(state.draft, ref));
    const rec = replaceIn(list[i], src, path);
    if (ref.kind === 'upload') { rec.light = rec.light || {}; rec.light[path] = p.light; }
    list[i] = rec;
    forgetIfUnused(src);
    redraw();
    changed();
  }

  async function addStoryPhotos(ref, msg, redraw) {
    const files = (await chooseFiles(true)).sort((a, b) => naturally(a.name, b.name));
    if (!files.length) return;
    let k = 0;
    for (const file of files) {
      msg.textContent = `Preparing ${++k} of ${files.length}…`;
      const p = await preparePhoto(file, PHOTO);
      if (!p) continue;
      const rec = findStory(state.draft, ref);
      const path = nextStoryPath(ref);
      state.images[path] = p;
      rec.images = rec.images || [];
      rec.images.push(path);
      if (ref.kind === 'upload') {
        // captions.txt finds a photo by the number it was uploaded with
        const stems = Object.values(rec.stems || {}).concat(Object.values((findStory(state.base, ref) || {}).stems || {}));
        const next = 1 + stems.reduce((m, s) => { const x = /^(\d+)/.exec(s); return x ? Math.max(m, Number(x[1])) : m; }, 0);
        rec.stems = rec.stems || {};
        rec.stems[path] = pad(next);
        rec.light = rec.light || {};
        rec.light[path] = p.light;
      }
    }
    msg.textContent = '';
    redraw();
    changed();
  }

  async function removeStoryPhoto(ref, src, redraw) {
    const rec = findStory(state.draft, ref);
    if (flat(rec.images).length <= 1) {
      await ask({ label: rec.title, q: 'A story needs at least one photo.', body: ['To take the whole story off the website, use “Delete this story” at the bottom of the page.'], yes: 'OK', noCancel: true });
      return;
    }
    const n = flat(rec.images).indexOf(src) + 1;
    const roles = rolesOf(rec, src);
    const body = ['It leaves the website when you save. You can bring it back with Undo under Recent changes.'];
    if (roles.length) body.unshift(`This photo has a role in the design (${roles.join(', ')}). That part of the design will change.`);
    const ok = await ask({ label: rec.title, q: `Remove photo ${pad(n)}?`, body, yes: 'Remove photo', danger: true, thumb: thumbSrc(src) });
    if (!ok) return;
    takeOut(rec, src);
    forgetIfUnused(src);
    redraw();
    changed();
  }
  // a photo leaves a story: its place in the order, captions, roles and cover
  function takeOut(rec, src) {
    rec.images = (rec.images || []).map((u) => (Array.isArray(u) ? u.filter((s) => s !== src) : u))
      .filter((u) => (Array.isArray(u) ? u.length : u !== src))
      .map((u) => (Array.isArray(u) && u.length === 1 ? u[0] : u));
    Object.keys(rec).forEach((k) => {
      if (k === 'images') return;
      const v = rec[k];
      if (v === src) delete rec[k];
      else if (Array.isArray(v)) rec[k] = v.filter((x) => x !== src);
      else if (isObj(v) && src in v) delete v[src];
    });
  }

  async function deleteStory(ref) {
    const rec = findStory(state.draft, ref);
    const n = flat(rec.images).length;
    const ok = await ask({
      label: 'Delete story', q: `Delete “${rec.title}”?`,
      body: [`The story, its page and its ${count(n, 'photo')} leave the website when you save. Its address will show “not found”.`,
        'You can bring it back with Undo under Recent changes.'],
      yes: 'Delete story', danger: true,
    });
    if (!ok) return;
    const list = ref.kind === 'piece' ? S(state.draft).pieces : state.draft[STORIES];
    list.splice(list.indexOf(rec), 1);
    flat(rec.images).forEach(forgetIfUnused);
    location.hash = '#/';
    changed();
  }
  function restoreStory(ref) {
    const key = ref.kind === 'piece' ? 'slug' : 'folder';
    const baseList = ref.kind === 'piece' ? S(state.base).pieces : state.base[STORIES];
    const list = ref.kind === 'piece' ? S(state.draft).pieces : state.draft[STORIES];
    const i = baseList.findIndex((x) => x[key] === ref.id);
    // back in its old place among the stories still there
    const after = baseList.slice(0, i).reverse().find((x) => list.some((y) => y[key] === x[key]));
    const at = after ? list.findIndex((y) => y[key] === after[key]) + 1 : 0;
    list.splice(at, 0, clone(baseList[i]));
    changed();
  }

  // ---------- 5 · singles and tearsheet ----------
  function renderGallery(scr, kind) {
    const file = kind === 'singles' ? SINGLES : TEARS;
    const tear = kind === 'tearsheet';
    back(scr);
    scr.appendChild(el('h1', 'lead', tear ? 'Tearsheet' : 'Singles'));
    const note = el('p', 'note');
    scr.appendChild(note);
    const list = () => state.draft[file];
    const baseItem = (img) => (state.base[file] || []).find((x) => x.image === origId(file, img));
    if (tear) {
      const pubs = new Set(Object.keys((S(state.draft).about || {}).outletLinks || {}));
      list().forEach((t) => { if (t.publication) pubs.add(t.publication); });
      const dl = el('datalist');
      dl.id = 'pubList';
      Array.from(pubs).sort(naturally).forEach((p) => dl.appendChild(new Option(p)));
      scr.appendChild(dl);
    }
    const ul = el('ul', 'photos' + (tear ? ' tear' : ''));
    scr.appendChild(ul);
    const draw = (focusIndex) => {
      ul.textContent = '';
      const items = list();
      note.textContent = items.length
        ? `${count(items.length, tear ? 'page' : 'photo')}, in the order they show on the website. Drag ⋮⋮ to change the order.`
        : 'Nothing here yet. Add some with Upload.';
      items.forEach((it, i) => {
        const img = it.image;
        const item = (d) => (d === state.base ? baseItem(img) : (d[file] || []).find((x) => x.image === img)) || {};
        const li = el('li', 'photo');
        const grip = btn('⋮⋮', 'grip', () => {});
        grip.setAttribute('aria-label', `Move ${pad(i + 1)}. Drag, or use the arrow keys.`);
        li.appendChild(grip);
        const th = el('div', 'thumb');
        th.appendChild(thumbImg(thumbSrc(img)));
        th.appendChild(el('span', 'num', pad(i + 1)));
        if (!baseItem(img) || baseItem(img).image !== img) th.appendChild(el('span', 'tag new', 'New'));
        const f = el('div', 'pfields');
        const bi = baseItem(img);
        if (tear) {
          const two = el('div', 'two');
          const website = el('div');
          const drawWebsite = () => {
            website.textContent = '';
            const pub = baseName(item(state.draft).publication || '');
            const links = (S(state.base).about || {}).outletLinks || {};
            if (!pub || Object.keys(links).some((k) => baseName(k).toLowerCase() === pub.toLowerCase())) return;
            website.appendChild(field({
              label: `Website of ${pub} (new, for your About page)`, type: 'url', placeholder: 'https://',
              get: (d) => ((S(d).about || {}).outletLinks || {})[pub],
              set: (d, v) => { const a = S(d).about || (S(d).about = {}); a.outletLinks = a.outletLinks || {}; put(a.outletLinks, pub, oneLine(v), links); },
              check: urlCheck,
            }));
          };
          two.appendChild(field({ label: 'Publication', list: 'pubList', get: (d) => item(d).publication, set: (d, v) => put(item(d), 'publication', v, bi), onInput: drawWebsite }));
          two.appendChild(field({ label: 'Date', placeholder: 'March 2026', get: (d) => item(d).date, set: (d, v) => put(item(d), 'date', v, bi) }));
          f.appendChild(two);
          f.appendChild(field({ label: 'Headline', get: (d) => item(d).title, set: (d, v) => put(item(d), 'title', v, bi) }));
          f.appendChild(field({ label: 'Link to the article', type: 'url', placeholder: 'https://', get: (d) => item(d).url, set: (d, v) => put(item(d), 'url', oneLine(v), bi), check: urlCheck }));
          f.appendChild(field({ label: 'Description for Google (not shown)', area: true, get: (d) => item(d).alt, set: (d, v) => put(item(d), 'alt', v, bi), check: altCheck }));
          f.appendChild(website);
          drawWebsite();
        } else {
          f.appendChild(field({ label: 'Caption (shown under the photo, optional)', get: (d) => item(d).title, set: (d, v) => put(item(d), 'title', v, bi) }));
          f.appendChild(field({ label: 'Description for Google (not shown)', area: true, get: (d) => item(d).alt, set: (d, v) => put(item(d), 'alt', v, bi), check: altCheck }));
        }
        const tools = el('div', 'ptools');
        tools.appendChild(btn(tear ? 'Replace screenshot' : 'Replace photo', '', async () => {
          const [chosen] = await chooseFiles(false);
          if (!chosen) return;
          const p = await preparePhoto(chosen, tear ? SCREENSHOT : PHOTO);
          if (!p) return;
          const path = versionPath(img);
          state.images[path] = p;
          const x = list().find((y) => y.image === img);
          x.image = path;
          state.renames[file] = state.renames[file] || {};
          state.renames[file][path] = origId(file, img);
          forgetIfUnused(img);
          draw();
          changed();
        }));
        tools.appendChild(btn('Remove', 'del', async () => {
          const label = tear ? [item(state.draft).publication, item(state.draft).title].filter(Boolean).join(': ') : (item(state.draft).title || `photo ${pad(i + 1)}`);
          const ok = await ask({
            label: tear ? 'Tearsheet' : 'Singles', q: `Remove ${tear ? 'this page' : 'this photo'}?`,
            body: [label, 'It leaves the website when you save. You can bring it back with Undo under Recent changes.'],
            yes: 'Remove', danger: true, thumb: thumbSrc(img),
          });
          if (!ok) return;
          const at = list().findIndex((y) => y.image === img);
          if (at >= 0) list().splice(at, 1);
          forgetIfUnused(img);
          draw();
          changed();
        }));
        f.appendChild(tools);
        li.append(th, f);
        ul.appendChild(li);
      });
      if (focusIndex != null) { const g = ul.querySelectorAll('.grip')[focusIndex]; if (g) g.focus(); }
    };
    sortable(ul, (from, to, byKey) => {
      const items = list();
      items.splice(to, 0, items.splice(from, 1)[0]);
      draw(byKey ? to : null);
      changed();
    });
    draw();
  }

  // ---------- dragging rows into a new order (mouse, finger, or arrow keys) ----------
  function sortable(ul, onMove) {
    ul.addEventListener('pointerdown', (e) => {
      const grip = e.target.closest('.grip');
      if (!grip || state.busy || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const li = grip.closest('li');
      const rows = Array.from(ul.children).filter((r) => r.classList.contains('photo'));
      const from = rows.indexOf(li);
      if (from < 0 || rows.length < 2) return;
      e.preventDefault();
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* not supported */ }
      const startY = e.clientY;
      const startScroll = window.scrollY;
      let lastY = e.clientY;
      let to = from;
      let moved = false;
      const line = el('li', 'dropline');
      const place = () => {
        li.style.transform = `translateY(${lastY - startY + window.scrollY - startScroll}px)`;
        const others = rows.filter((r) => r !== li);
        let idx = 0;
        others.forEach((r) => { const rc = r.getBoundingClientRect(); if (rc.top + rc.height / 2 < lastY) idx++; });
        to = idx;
        if (others[idx]) ul.insertBefore(line, others[idx]); else ul.appendChild(line);
      };
      let raf = 0;
      const tick = () => {
        const edge = 80;
        const bottom = window.innerHeight - edge - 70;       // above the save bar
        let dy = 0;
        if (lastY < edge) dy = -Math.ceil((edge - lastY) / 4);
        else if (lastY > bottom) dy = Math.ceil((lastY - bottom) / 4);
        if (dy && moved) { window.scrollBy(0, dy); place(); }
        raf = requestAnimationFrame(tick);
      };
      const move = (ev) => {
        lastY = ev.clientY;
        if (!moved && Math.abs(lastY - startY) > 3) {
          moved = true;
          li.classList.add('lifted');
          document.body.classList.add('dragging');
        }
        if (moved) place();
      };
      const up = () => {
        cancelAnimationFrame(raf);
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        li.classList.remove('lifted');
        li.style.transform = '';
        line.remove();
        document.body.classList.remove('dragging');
        if (moved && to !== from) onMove(from, to, false);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
      raf = requestAnimationFrame(tick);
    });
    ul.addEventListener('keydown', (e) => {
      const grip = e.target.closest('.grip');
      if (!grip || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      const rows = Array.from(ul.children).filter((r) => r.classList.contains('photo'));
      const from = rows.indexOf(grip.closest('li'));
      const to = from + (e.key === 'ArrowUp' ? -1 : 1);
      if (from < 0 || to < 0 || to >= rows.length) return;
      onMove(from, to, true);
    });
  }

  // ---------- photos from this device ----------
  const fileInput = $('#fileInput');
  let fileWaiter = null;
  function chooseFiles(multiple) {
    return new Promise((resolve) => {
      if (fileWaiter) fileWaiter([]);
      fileWaiter = resolve;
      fileInput.multiple = !!multiple;
      fileInput.value = '';
      fileInput.click();
    });
  }
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []).filter((f) => (f.type || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|tiff?)$/i.test(f.name));
    if (fileWaiter) { fileWaiter(files); fileWaiter = null; }
    fileInput.value = '';
  });
  fileInput.addEventListener('cancel', () => { if (fileWaiter) { fileWaiter([]); fileWaiter = null; } });

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('unreadable'));
      img.src = src;
    });
  }
  function drawScaled(img, side) {
    const s = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * s));
    c.height = Math.max(1, Math.round(img.naturalHeight * s));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';               // transparent PNGs get white, not black
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  // average brightness 0-255, as ingest.py measures it (used to find night photographs)
  function lightOf(img) {
    const c = drawScaled(img, 64);
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    return Math.round((sum / (px.length / 4)) * 10) / 10;
  }
  // the website's own copy, made here: 1600px JPG (also leaves out the camera's
  // hidden details, such as where the photo was taken)
  async function preparePhoto(file, size) {
    const src = URL.createObjectURL(file);
    try {
      const img = await loadImage(src);
      const canvas = drawScaled(img, size.side);
      const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', size.quality));
      const light = lightOf(img);
      canvas.width = canvas.height = 0;
      return { blob, url: URL.createObjectURL(blob), light };
    } catch (e) {
      await ask({ label: 'Photo', q: `${file.name} can’t be read here.`, body: ['Save it as a JPG and try again.'], yes: 'OK', noCancel: true });
      return null;
    } finally {
      URL.revokeObjectURL(src);
    }
  }
  const toBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error || new Error('Couldn’t read the photo.'));
    r.readAsDataURL(blob);
  });

  // ---------- dialogs ----------
  function ask({ label = '', q, body = [], yes = 'OK', danger = false, noCancel = false, thumb = '' }) {
    return new Promise((resolve) => {
      $('#dlgLbl').textContent = label;
      $('#dlgQ').textContent = q;
      const b = $('#dlgBody');
      b.textContent = '';
      if (thumb) {
        const im = el('img');
        im.src = thumb;
        im.alt = '';
        im.style.cssText = 'display:block;max-width:140px;max-height:140px;margin:0 0 14px;background:var(--paper)';
        b.appendChild(im);
      }
      body.filter(Boolean).forEach((t) => b.appendChild(el('p', null, t)));
      const y = $('#dlgYes');
      y.textContent = yes;
      y.className = danger ? 'danger' : 'primary';
      $('#dlgNo').hidden = noCancel;
      $('#dialog').hidden = false;
      const prev = document.activeElement;
      (danger ? $('#dlgNo') : y).focus();
      const done = (v) => {
        $('#dialog').hidden = true;
        y.onclick = $('#dlgNo').onclick = null;
        document.removeEventListener('keydown', key);
        if (prev && prev.focus) prev.focus();
        resolve(v);
      };
      const key = (e) => { if (e.key === 'Escape') done(false); };
      document.addEventListener('keydown', key);
      y.onclick = () => done(true);
      $('#dlgNo').onclick = () => done(false);
    });
  }

  // ---------- what changed ----------
  const STORY_PARTS = { title: 'title', description: 'text', metaDescription: 'Google description', place: 'place', category: 'section', layout: 'design', cover: 'cover' };
  function storyParts(b, d) {
    const parts = [];
    Object.entries(STORY_PARTS).forEach(([k, name]) => { if (!eq(b[k], d[k])) parts.push(name); });
    const bp = flat(b.images);
    const dp = flat(d.images);
    // a replaced photo keeps its name with _v2, _v3 ... added
    const stemOf = (p) => p.replace(/(?:_v\d+)?\.jpe?g$/i, '');
    const addedList = dp.filter((p) => !bp.includes(p));
    const removedList = bp.filter((p) => !dp.includes(p));
    const replaced = addedList.filter((a) => removedList.some((r) => stemOf(r) === stemOf(a))).length;
    const added = addedList.length - replaced;
    const removed = removedList.length - replaced;
    if (replaced) parts.push(count(replaced, 'photo') + ' replaced');
    if (added) parts.push(count(added, 'photo') + ' added');
    if (removed) parts.push(count(removed, 'photo') + ' removed');
    const common = dp.filter((p) => bp.includes(p));
    // the order of the photos that are in both (a pair split or joined counts too)
    const shape = (imgs) => (imgs || []).map((u) => (Array.isArray(u) ? u.length : 1)).join();
    const sameShape = addedList.length || removedList.length || shape(b.images) === shape(d.images);
    if (!eq(common, bp.filter((p) => dp.includes(p))) || !sameShape) parts.push('photo order');
    if (common.some((p) => ((b.captions || {})[p] || '') !== ((d.captions || {})[p] || ''))) parts.push('captions');
    if (b.alt !== undefined && common.some((p) => ((b.alt || {})[p] || '') !== ((d.alt || {})[p] || '')) && !parts.includes('captions')) parts.push('photo descriptions');
    if (!parts.length && !eq(b, d)) parts.push('details');
    return parts;
  }
  function galleryParts(file) {
    const b = state.base[file] || [];
    const d = state.draft[file] || [];
    const bIds = b.map((x) => x.image);
    const dIds = d.map((x) => origId(file, x.image));
    const parts = [];
    const removed = bIds.filter((id) => !dIds.includes(id)).length;
    const replaced = d.filter((x) => origId(file, x.image) !== x.image).length;
    const edited = d.filter((x) => { const o = b.find((y) => y.image === origId(file, x.image)); return o && !eq({ ...o, image: 0 }, { ...x, image: 0 }); }).length;
    const commonB = bIds.filter((id) => dIds.includes(id));
    const commonD = dIds.filter((id) => bIds.includes(id));
    if (!eq(commonB, commonD)) parts.push('order');
    if (edited) parts.push(`${edited} edited`);
    if (replaced) parts.push(`${replaced} replaced`);
    if (removed) parts.push(`${removed} removed`);
    return parts;
  }
  function summarize() {
    if (!state.draft) return [];
    const out = [];
    const b = state.base;
    const d = state.draft;
    const bs = S(b);
    const ds = S(d);
    if (!eq(bs.home, ds.home)) out.push((bs.home || {}).photo !== (ds.home || {}).photo ? 'Home photo' : 'Home photo description');
    const aboutNames = { bio: 'bio', facts: 'facts', workedWith: 'worked with', workshops: 'workshops', outletLinks: 'publication links' };
    const ab = Object.keys({ ...bs.about, ...ds.about }).filter((k) => !eq((bs.about || {})[k], (ds.about || {})[k])).map((k) => aboutNames[k] || k);
    if (ab.length) out.push('About: ' + ab.join(', '));
    const artistNames = { email: 'email', phone: 'phone', role: 'role', social: 'social links', rights: 'rights note' };
    const ar = Object.keys({ ...bs.artist, ...ds.artist }).filter((k) => !eq((bs.artist || {})[k], (ds.artist || {})[k])).map((k) => artistNames[k] || k);
    if (ar.length) out.push('Contact: ' + ar.join(', '));
    allStories(b).forEach(({ ref, rec }) => {
      const now = findStory(d, ref);
      if (!now) out.push(`${rec.title}: deleted`);
      else if (!eq(rec, now)) out.push(`${now.title || rec.title}: ${storyParts(rec, now).join(', ')}`);
    });
    [[SINGLES, 'Singles'], [TEARS, 'Tearsheet']].forEach(([f, name]) => {
      if (!eq(b[f], d[f])) out.push(`${name}: ${galleryParts(f).join(', ') || 'details'}`);
    });
    // anything else in site.json (rare)
    const known = new Set(['home', 'about', 'artist', 'pieces']);
    Object.keys({ ...bs, ...ds }).forEach((k) => { if (!known.has(k) && !eq(bs[k], ds[k])) out.push(k); });
    return out;
  }

  // things that would stop the website working properly
  function problems() {
    const out = [];
    const d = state.draft;
    allStories(d).forEach(({ rec }) => { if (!oneLine(rec.title)) out.push('A story has no title.'); });
    const links = [];
    (d[TEARS] || []).forEach((t) => links.push([t.url, `Tearsheet “${oneLine(t.title || t.publication)}”`]));
    ((S(d).about || {}).workshops || []).forEach((w) => links.push([w.url, `Workshop “${oneLine(w.title)}”`]));
    Object.entries((S(d).about || {}).outletLinks || {}).forEach(([n, u]) => links.push([u, `Publication link for ${n}`]));
    Object.entries(((S(d).artist || {}).social) || {}).forEach(([n, u]) => links.push([u, `${SOCIAL[n] || n} link`]));
    links.forEach(([u, where]) => { if (!linkOk(u)) out.push(`${where}: a link starts with https://`); });
    const email = oneLine((S(d).artist || {}).email);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) out.push('The email address doesn’t look right.');
    return out;
  }

  // the bar at the bottom
  function changed() {
    if (!state.loaded) return;
    const what = $('#saveWhat');
    const parts = summarize();
    const dirty = parts.length > 0 || isDirty();
    say(what, dirty ? `${count(parts.length || 1, 'change')} not saved yet: ${parts.join('; ')}` : 'Nothing changed yet');
    what.title = parts.join('\n');
    $('#saveBtn').disabled = !dirty || state.busy;
    $('#discardBtn').disabled = !dirty || state.busy;
  }

  $('#discardBtn').addEventListener('click', async () => {
    if (!isDirty()) return;
    const ok = await ask({ label: 'Undo all', q: 'Undo all your changes that aren’t saved yet?', body: summarize(), yes: 'Undo all', danger: true });
    if (!ok) return;
    state.draft = clone(state.base);
    Object.values(state.images).forEach((im) => URL.revokeObjectURL(im.url));
    state.images = {};
    state.renames = {};
    render();
  });
  window.addEventListener('beforeunload', (e) => {
    // signed out, the changes are either kept for after signing in again or were given up
    if ((state.loaded && isDirty()) || (state.busy && !state.saved)) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- preview: the real website, drawn with the changes ----------
  function previewPath() {
    const { view, a, b } = route();
    if (view === 'about') return '/about';
    if (view === 'singles' || view === 'tearsheet') return `/work/${view}`;
    if (view === 'story') {
      const rec = findStory(state.draft, { kind: a, id: b });
      return rec ? '/' + rec.slug : '/';
    }
    return '/';
  }
  function previewFiles() {
    // photos that aren't saved yet are shown from this device
    let text = JSON.stringify(state.draft);
    Object.entries(state.images).forEach(([path, im]) => { text = text.split(JSON.stringify(path)).join(JSON.stringify(im.url)); });
    const d = JSON.parse(text);
    return { 'site.json': d[SITE], 'stories.json': d[STORIES], 'singles.json': d[SINGLES], 'tearsheet.json': d[TEARS] };
  }
  $('#previewBtn').addEventListener('click', () => {
    window.rsDraft = previewFiles();
    const path = previewPath();
    const url = LOCAL && path !== '/' ? path + '.html' : path;
    const parts = summarize();
    $('#pvWhat').textContent = parts.length ? `With ${count(parts.length, 'change')} not saved yet: ${parts.join('; ')}` : 'Nothing changed yet';
    $('#pvFrame').src = url;
    $('#preview').hidden = false;
    document.body.classList.add('previewing');
    $('#pvBack').focus();
  });
  function closePreview() {
    $('#preview').hidden = true;
    document.body.classList.remove('previewing');
    $('#pvFrame').src = 'about:blank';
  }
  $('#pvBack').addEventListener('click', closePreview);
  $('#pvSave').addEventListener('click', () => { closePreview(); save(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#preview').hidden && $('#dialog').hidden) closePreview(); });

  // ---------- three-way merge ----------
  // base: the content when this device read it; mine: with this device's changes;
  // theirs: the newest content on GitHub. Only what this device changed is applied.
  function merger(file, conflicts, resolutions, prefix = '') {
    const keyFor = (path) => (path.length <= 1 && typeof path[0] !== 'object' ? (KEYED[file] || {})[path.join('')] : null);
    const pathId = (path) => prefix + JSON.stringify([file].concat(path));
    function conflict(path, b, m, t) {
      const id = pathId(path);
      if (resolutions[id] === 'mine') return m;
      if (resolutions[id] === 'theirs') return t;
      conflicts.push({ id, file, path, b, m, t });
      return m;
    }
    function merge(b, m, t, path) {
      if (eq(m, b)) return t;
      if (eq(t, b)) return m;
      if (eq(m, t)) return m;
      const key = keyFor(path);
      if (key && Array.isArray(b) && Array.isArray(m) && Array.isArray(t)) return mergeKeyed(b, m, t, key, path);
      if (isObj(b) && isObj(m) && isObj(t)) {
        const out = {};
        const keys = [...new Set([...Object.keys(t), ...Object.keys(m), ...Object.keys(b)])];
        keys.forEach((k) => {
          const r = merge(b[k], m[k], t[k], path.concat(k));
          if (r !== undefined) out[k] = r;
        });
        return out;
      }
      return conflict(path, b, m, t);
    }
    function mergeKeyed(b, m, t, key, path) {
      const idM = (x) => (prefix ? x[key] : origId(file, x[key]));
      const B = new Map(b.map((x) => [x[key], x]));
      const M = new Map(m.map((x) => [idM(x), x]));
      const T = new Map(t.map((x) => [x[key], x]));
      const bIds = b.map((x) => x[key]);
      const mIds = m.map(idM);
      const tIds = t.map((x) => x[key]);
      // each item on its own
      const result = new Map();
      [...new Set([...tIds, ...mIds, ...bIds])].forEach((id) => {
        const r = merge(B.get(id), M.get(id), T.get(id), path.concat({ id }));
        if (r !== undefined) result.set(id, r);
      });
      // the order: whoever changed it; both, differently: the owner chooses
      const rel = (ids, other) => ids.filter((id) => other.includes(id));
      const mineMoved = !eq(rel(mIds, bIds), rel(bIds, mIds));
      const theirsMoved = !eq(rel(tIds, bIds), rel(bIds, tIds));
      let order = mineMoved ? mIds : tIds;
      if (mineMoved && theirsMoved) {
        const mo = rel(mIds, tIds);
        const to = rel(tIds, mIds);
        if (!eq(mo, to)) order = conflict(path.concat('#order'), rel(bIds, mIds), mo, to) === to ? tIds : mIds;
      }
      const seq = order.filter((id) => result.has(id));
      // the rest go next to their neighbour: new uploads (theirs) at the top, items only I have where I put them
      const place = (list) => list.forEach((id, i) => {
        if (!result.has(id) || seq.includes(id)) return;
        let at = 0;
        for (let j = i - 1; j >= 0; j--) { const k = seq.indexOf(list[j]); if (k >= 0) { at = k + 1; break; } }
        seq.splice(at, 0, id);
      });
      place(tIds);
      place(mIds);
      result.forEach((r, id) => { if (!seq.includes(id)) seq.push(id); });
      return seq.map((id) => result.get(id));
    }
    return (b, m, t) => merge(b, m, t, []);
  }

  // plain words for a place in the content
  const FIELD_NAMES = {
    title: 'title', description: 'text', metaDescription: 'Google description', place: 'place', category: 'section',
    layout: 'design', images: 'photo order', captions: 'caption', alt: 'description for Google', cover: 'cover',
    bio: 'bio', facts: 'facts', workedWith: 'worked with', workshops: 'workshops', outletLinks: 'publication links',
    email: 'email', phone: 'phone', role: 'role', social: 'social links', rights: 'rights note', home: 'home photo',
    photo: 'photo', publication: 'publication', date: 'date', url: 'link', image: 'photo', '#order': 'order',
  };
  function describe(c, lookups) {
    const words = [];
    const p = c.path;
    if (c.file === 'captions') return `Caption of photo ${p[0]}`;
    if (c.file === 'story') return `Story · ${FIELD_NAMES[p[0]] || p[0]}`;
    if (c.file === SINGLES) words.push('Singles');
    if (c.file === TEARS) words.push('Tearsheet');
    p.forEach((seg, i) => {
      if (isObj(seg)) {
        const item = lookups(c.file, p.slice(0, i), seg.id);
        if (item) words.push(item.title || item.publication || item.slug || 'a photo');
        return;
      }
      if (typeof seg === 'string' && seg.startsWith('/images/')) {
        const n = (seg.match(/_(\d+)(?:_v\d+)?\.jpe?g$/) || [])[1];
        words.push(n ? `photo ${n}` : 'a photo');
        return;
      }
      if (seg === 'about') words.push('About');
      else if (seg === 'artist') words.push('Contact');
      else if (seg === 'pieces' || (seg === 'singles' && c.file === SITE) || (seg === 'tearsheet' && c.file === SITE)) { /* the item names itself */ } else words.push(FIELD_NAMES[seg] || seg);
    });
    return words.join(' · ') || 'Content';
  }
  function valueText(v, path) {
    if (v === undefined) return '(removed)';
    if (typeof v === 'string') return v || '(empty)';
    if (Array.isArray(v)) {
      if (path[path.length - 1] === 'images' || path[path.length - 1] === '#order') return `${count(flat(v).length, 'item')} in this order`;
      return v.map((x) => (typeof x === 'string' ? x : (x && (x.title || x.publication)) || '…')).join('\n');
    }
    if (isObj(v)) return Object.values(v).filter((x) => typeof x === 'string').slice(0, 3).join(' · ') || '(changed)';
    return String(v);
  }

  // ---------- saving ----------
  $('#saveBtn').addEventListener('click', save);
  $('#resolveBtn').addEventListener('click', () => {
    $('#conflictBox').hidden = true;
    if (state.pending && state.pending.undo) runUndo(state.pending.undo, state.pending.message);
    else save();
  });
  $('#doneBtn').addEventListener('click', () => {
    $('#progress').hidden = true;
    $('#doneBtn').hidden = true;
    showScreen();
    render();
  });

  // what ingest.py would make of the text, so the website and the story folder agree
  function normalize(d) {
    allStories(d).forEach(({ rec }) => {
      if (typeof rec.title === 'string') rec.title = oneLine(rec.title);
      if (typeof rec.description === 'string') rec.description = cleanText(rec.description);
      ['captions', 'alt'].forEach((k) => {
        if (isObj(rec[k])) Object.keys(rec[k]).forEach((p) => { rec[k][p] = oneLine(rec[k][p]); if (!rec[k][p]) delete rec[k][p]; });
      });
      if (typeof rec.metaDescription === 'string') rec.metaDescription = oneLine(rec.metaDescription);
    });
    [SINGLES, TEARS].forEach((f) => (d[f] || []).forEach((t) => {
      Object.keys(t).forEach((k) => { if (typeof t[k] === 'string') t[k] = oneLine(t[k]); });
    }));
    // empty lines on the About page are left out
    const ab = S(d).about;
    if (ab) {
      ['facts', 'workedWith'].forEach((k) => { if (Array.isArray(ab[k])) ab[k] = ab[k].map(oneLine).filter(Boolean); });
      if (Array.isArray(ab.workshops)) {
        ab.workshops = ab.workshops.filter((w) => oneLine(w.title));
        ab.workshops.forEach((w) => ['title', 'place', 'year'].forEach((k) => { if (typeof w[k] === 'string') w[k] = oneLine(w[k]); }));
      }
    }
    const social = (S(d).artist || {}).social;
    const baseSocial = (S(state.base).artist || {}).social || {};
    if (social) Object.keys(social).forEach((k) => { if (!oneLine(social[k]) && !(k in baseSocial)) delete social[k]; });
  }

  function showStages(title, what, keys) {
    $('#progressTitle').textContent = title;
    $('#progressWhat').textContent = what;
    $('#result').textContent = '';
    $('#conflictBox').hidden = true;
    $('#doneBtn').hidden = true;
    $('#progress').hidden = false;
    showScreen();
    const ol = $('#stages');
    ol.textContent = '';
    const rows = {};
    keys.forEach(([key, text]) => {
      const li = el('li');
      const body = el('div', null, text);
      const detail = el('span', 'detail');
      body.appendChild(detail);
      li.appendChild(body);
      ol.appendChild(li);
      rows[key] = { li, detail };
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return {
      set(key, cls, detail) {
        if (!rows[key]) return;
        rows[key].li.className = cls;
        if (detail != null) rows[key].detail.textContent = detail;
      },
      fail() {
        const cur = Object.values(rows).find((r) => r.li.className === 'active') || Object.values(rows)[0];
        cur.li.className = 'fail';
      },
    };
  }

  async function save() {
    if (state.busy || !state.loaded) return;
    const issues = problems();
    if (issues.length) { say($('#saveWhat'), issues[0], true); return; }
    if (!isDirty()) return;
    closePreview();
    normalize(state.draft);
    const parts = summarize();
    const message = commitMessage('Edit: ', parts);
    state.busy = true;
    state.saved = false;
    state.pending = { save: true };
    changed();
    const stages = showStages('Saving your changes', parts.length === 1 ? parts[0].split(':')[0] : count(parts.length, 'change'), [
      ['send', 'Sending to GitHub'], ['save', 'Saving'], ['build', 'Rebuilding the pages'], ['live', 'Live on the website'],
    ]);
    let wake = null;
    try { navigator.wakeLock.request('screen').then((w) => { wake = w; }, () => {}); } catch (e) { /* not available here */ }
    try {
      // 1. new photos
      const used = refsIn(state.draft);
      const photos = Object.keys(state.images).filter((p) => used.has(p) && !state.images[p].blobSha);
      if (photos.length) {
        let done = 0;
        stages.set('send', 'active', `0 of ${photos.length}`);
        let next = 0;
        const worker = async () => {
          while (next < photos.length) {
            const p = photos[next++];
            const res = await gh(repoPath('/git/blobs'), { method: 'POST', body: { content: await toBase64(state.images[p].blob), encoding: 'base64' } });
            state.images[p].blobSha = res.sha;
            stages.set('send', 'active', `${++done} of ${photos.length}`);
          }
        };
        await Promise.all([worker(), worker()]);
        stages.set('send', 'done', `${count(photos.length, 'photo')} sent`);
      } else stages.set('send', 'done', 'Text only');

      // 2. one commit
      stages.set('save', 'active');
      const out = await commitChanges(message);
      state.saved = true;
      const before = state.base;
      // the website's content is now what was saved
      Object.entries(state.images).forEach(([p, im]) => { if (out.merged && refsIn(out.merged).has(p)) state.thumbs[p] = im.url; else URL.revokeObjectURL(im.url); });
      state.images = {};
      state.renames = {};
      state.resolutions = {};
      state.base = out.merged;
      state.draft = clone(out.merged);
      state.head = out.sha;
      state.history = null;
      // a story moved to the other section has a new folder: keep its screen open
      const r = route();
      if (r.view === 'story' && r.a === 'upload' && out.moves[r.b]) history.replaceState(null, '', storyHash({ kind: 'upload', id: out.moves[r.b] }));
      if (out.nothing) {
        stages.set('save', 'done', 'The website already had these changes.');
        stages.set('build', 'done', '');
        stages.set('live', 'done', '');
      } else {
        stages.set('save', 'done', 'Saved on GitHub. You can close the app now; GitHub does the rest.');
        await follow(out.sha, stages, liveCheck(before, out.merged));
        const link = el('a', 'caps', `Open ${parts.length === 1 && parts[0].includes(':') ? parts[0].split(':')[0] : 'the website'} →`);
        link.href = previewPath();
        link.target = '_blank';
        link.rel = 'noopener';
        $('#result').appendChild(link);
      }
      $('#doneBtn').hidden = false;
    } catch (e) {
      if (e.signedOut && !state.saved) { state.busy = false; signInAgain(); return; }
      if (e.conflicts) { stages.set('save', '', 'Waiting for your choice below'); showConflicts(e.conflicts, false); } else { stages.fail(); showFailure(e); }
      $('#doneBtn').hidden = false;
      $('#doneBtn').textContent = state.saved ? 'Keep editing' : 'Back to my changes';
    } finally {
      try { if (wake) await wake.release(); } catch (e) { /* already released */ }
      state.busy = false;
      if (state.saved) $('#doneBtn').textContent = 'Keep editing';
      changed();
    }
  }

  function commitMessage(prefix, parts) {
    let m = prefix + parts.join('; ');
    if (m.length > 120) m = m.slice(0, 117).replace(/[;,]?\s*\S*$/, '') + '…';
    return m + (parts.length ? '\n\n' + parts.join('\n') : '') + '\n\nSaved with the Edit panel (rojanshrestha.com/edit/).';
  }

  // the story folder's text files, changed the same way (ingest.py reads them on every publish)
  const CAPTION_LINE = /^\s*([0-9]+[ab]?)(?:\.[a-z]+)?\s*[:\-–—]\s*(.+?)\s*$/i;
  function parseStoryTxt(text) {
    const meta = {};
    const desc = [];
    let inDesc = false;
    String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').forEach((line) => {
      if (inDesc) { desc.push(line.replace(/\s+$/, '')); return; }
      let m = /^\s*(title|slug|layout)\s*:\s*(.*)$/i.exec(line);
      if (m) { meta[m[1].toLowerCase()] = m[2].trim(); return; }
      m = /^\s*description\s*:\s*(.*)$/i.exec(line);
      if (m) { inDesc = true; if (m[1].trim()) desc.push(m[1].replace(/\s+$/, '')); return; }
      if (line.trim()) { inDesc = true; desc.push(line.replace(/\s+$/, '')); }
    });
    meta.description = desc.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return meta;
  }
  const storyTxt = (m) => `Title: ${m.title || ''}\n${m.slug ? `Slug: ${m.slug}\n` : ''}${m.layout ? `Layout: ${m.layout}\n` : ''}Description:\n${m.description || ''}\n`;
  function parseCaptions(text) {
    const out = {};
    String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').forEach((line) => {
      const m = CAPTION_LINE.exec(line);
      if (m) out[m[1].toLowerCase()] = m[2];
    });
    return out;
  }
  const captionsTxt = (map) => {
    const lines = Object.keys(map).sort(naturally).filter((k) => map[k]).map((k) => `${k}: ${map[k]}`);
    return lines.length ? lines.join('\n') + '\n' : '';
  };
  // a story's captions, by the number each photo was uploaded with
  const capsByStem = (rec) => {
    const out = {};
    Object.entries((rec && rec.stems) || {}).forEach(([p, stem]) => { out[stem] = ((rec.captions || {})[p]) || ''; });
    return out;
  };

  async function commitChanges(message) {
    for (let attempt = 1; ; attempt++) {
      const head = await headSha();
      const tree = await treeAt(head);
      const theirs = {};
      await Promise.all(FILES.map(async (f) => {
        theirs[f] = tree.files.has(f) ? JSON.parse(await blobText(tree.files.get(f))) : clone(EMPTY[f]);
      }));
      const conflicts = [];
      const merged = {};
      FILES.forEach((f) => { merged[f] = merger(f, conflicts, state.resolutions)(state.base[f], state.draft[f], theirs[f]); });
      if (conflicts.length) throw Object.assign(new Error('conflict'), { conflicts, theirs });

      const entries = new Map();
      const del = (path) => { if (tree.files.has(path)) entries.set(path, { path, mode: '100644', type: 'blob', sha: null }); };
      const keep = (path, sha) => entries.set(path, { path, mode: '100644', type: 'blob', sha });
      const write = (path, content) => entries.set(path, { path, mode: '100644', type: 'blob', content });
      const under = (dir) => Array.from(tree.files.keys()).filter((p) => p.startsWith(dir));
      const moves = {};

      // stories made with Upload: section moves, and the text files in their folder
      const baseStories = new Map((state.base[STORIES] || []).map((s) => [s.folder, s]));
      const draftStories = new Map((state.draft[STORIES] || []).map((s) => [s.folder, s]));
      for (const rec of merged[STORIES] || []) {
        const key = rec.folder;
        const b = baseStories.get(key);
        const d = draftStories.get(key);
        if (!b || !d) continue;                          // not changed here
        const oldDir = `stories/${key}/`;
        let dir = oldDir;
        const folderSection = key.split('/')[0];
        if (rec.category && rec.category !== folderSection) {
          const name = key.split('/').slice(1).join('/');
          let cand = name;
          for (let k = 2; under(`stories/${rec.category}/${cand}/`).length; k++) cand = `${name} ${k}`;
          rec.folder = `${rec.category}/${cand}`;
          moves[key] = rec.folder;
          dir = `stories/${rec.folder}/`;
          under(oldDir).forEach((p) => { keep(dir + p.slice(oldDir.length), tree.files.get(p)); del(p); });
        }
        const titleCh = b.title !== d.title;
        const descCh = (b.description || '') !== (d.description || '');
        const layCh = (b.layout || '') !== (d.layout || '');
        if (titleCh || descCh || layCh || (dir !== oldDir && !tree.files.has(oldDir + 'story.txt'))) {
          const now = tree.files.has(oldDir + 'story.txt') ? parseStoryTxt(await blobText(tree.files.get(oldDir + 'story.txt'))) : {};
          if (titleCh || !now.title) now.title = rec.title;
          if (descCh) now.description = rec.description || '';
          if (layCh) now.layout = rec.layout || '';
          write(dir + 'story.txt', storyTxt(now));
        }
        const bc = capsByStem(b);
        const dc = capsByStem(d);
        const mc = capsByStem(rec);                      // after merging: what the website will show
        // changed captions, and photos new in this story (an old line in captions.txt mustn't attach to them)
        const stems = [...new Set([...Object.keys(bc), ...Object.keys(dc)])].filter((s) => (bc[s] || '') !== (dc[s] || '') || !(s in bc));
        if (stems.length) {
          const now = tree.files.has(oldDir + 'captions.txt') ? parseCaptions(await blobText(tree.files.get(oldDir + 'captions.txt'))) : {};
          stems.forEach((s) => { if (mc[s]) now[s] = mc[s]; else delete now[s]; });
          const text = captionsTxt(now);
          if (text) write(dir + 'captions.txt', text);
          else { del(oldDir + 'captions.txt'); entries.delete(dir + 'captions.txt'); if (dir !== oldDir) del(dir + 'captions.txt'); }
        }
      }
      // stories deleted here: their folder goes too (ingest.py would otherwise keep nothing of it anyway)
      baseStories.forEach((rec, key) => {
        if (!draftStories.has(key) && !(merged[STORIES] || []).some((s) => s.folder === key)) under(`stories/${key}/`).forEach(del);
      });

      // the content files
      FILES.forEach((f) => { if (!eq(merged[f], theirs[f])) write(f, jsonText(merged[f])); });
      // new photos, and photos nothing points at any more
      const now = refsIn(merged);
      Object.entries(state.images).forEach(([p, im]) => { if (now.has(p) && im.blobSha) keep(p.slice(1), im.blobSha); });
      const mine = refsIn(state.draft);
      refsIn(state.base).forEach((p) => { if (!mine.has(p) && !now.has(p)) del(p.slice(1)); });

      if (!entries.size) return { sha: head, merged, nothing: true, moves };
      const newTree = await gh(repoPath('/git/trees'), { method: 'POST', body: { base_tree: tree.treeSha, tree: Array.from(entries.values()) } });
      const commit = await gh(repoPath('/git/commits'), { method: 'POST', body: { message, tree: newTree.sha, parents: [head] } });
      try {
        await gh(repoPath(`/git/refs/heads/${BRANCH}`), { method: 'PATCH', body: { sha: commit.sha, force: false } });
        return { sha: commit.sha, merged, nothing: false, moves };
      } catch (e) {
        if (e.status === 422 && attempt < 6) { await sleep(2000 * attempt); continue; }
        throw e;
      }
    }
  }

  // ---------- the same thing changed in two places ----------
  function showConflicts(list, undoing) {
    const box = $('#conflictBox');
    const ol = $('#conflicts');
    ol.textContent = '';
    // in a story made with Upload the description for Google is the caption: one choice covers both
    const all = list;
    const twinOf = (c) => (c.file === STORIES && c.path.includes('captions')
      ? all.find((x) => x.file === STORIES && eq(x.path, c.path.map((s) => (s === 'captions' ? 'alt' : s)))) : null);
    const twins = new Set(list.map(twinOf).filter(Boolean));
    list = list.filter((c) => !twins.has(c));
    const lookups = (file, path, id) => {
      const pick = (files) => {
        let v = files && files[file];
        path.forEach((seg) => { v = v && !isObj(seg) ? v[seg] : v; });
        const key = (KEYED[file] || {})[path.join('')];
        return Array.isArray(v) ? v.find((x) => x[key] === id || origId(file, x[key]) === id) : null;
      };
      return pick(state.draft) || pick(state.base);
    };
    list.forEach((c) => {
      const twin = twinOf(c);
      if (!(c.id in state.resolutions)) state.resolutions[c.id] = 'mine';
      if (twin) state.resolutions[twin.id] = state.resolutions[c.id];
      const li = el('li');
      li.appendChild(el('span', 'lbl', describe(c, lookups)));
      const opts = el('div', 'opts');
      [['mine', undoing ? 'As before the change' : 'Yours', c.m], ['theirs', undoing ? 'As it is now' : 'Changed somewhere else', c.t]].forEach(([k, name, v]) => {
        const b = btn('', 'opt' + (state.resolutions[c.id] === k ? ' pick' : ''), () => {
          state.resolutions[c.id] = k;
          if (twin) state.resolutions[twin.id] = k;
          opts.querySelectorAll('.opt').forEach((o) => o.classList.remove('pick'));
          b.classList.add('pick');
        });
        b.appendChild(el('span', 'lbl', name));
        b.appendChild(document.createTextNode(valueText(v, c.path)));
        opts.appendChild(b);
      });
      li.appendChild(opts);
      ol.appendChild(li);
    });
    $('#resolveBtn').textContent = undoing ? 'Undo again' : 'Save again';
    box.hidden = false;
  }

  function showFailure(e) {
    const box = $('#result');
    box.textContent = '';
    const p = el('p', 'err');
    let text = e.message || 'Something went wrong.';
    if (e.status === 403 || e.status === 404) text = 'GitHub didn’t allow this change. The website’s GitHub App needs Contents: Read and write on rojan-shrestha-portfolio.';
    if (e.signedOut && state.saved) text = 'Saved. Your sign-in ended before the app could follow the publishing, but GitHub carries on: the website shows the change in a few minutes.';
    p.textContent = text + (state.saved ? '' : ' Nothing was changed on the website; your changes are still here, so you can try again.');
    if (e.url) {
      p.append(' ');
      const a = el('a', null, 'See what happened on GitHub');
      a.href = e.url;
      a.target = '_blank';
      a.rel = 'noopener';
      p.appendChild(a);
    }
    box.appendChild(p);
  }

  // ---------- after saving: GitHub's publish run, then the website itself ----------
  // how to tell that the website shows the saved content
  function liveCheck(before, after) {
    const checks = [];
    FILES.forEach((f) => {
      const b = before[f];
      const a = after[f];
      if (eq(b, a)) return;
      if (f === SITE) {
        Object.keys({ ...b, ...a }).forEach((k) => {
          if (eq(b[k], a[k])) return;
          if (k === 'pieces') {
            const slugs = new Set([...(b.pieces || []), ...(a.pieces || [])].map((p) => p.slug));
            slugs.forEach((s) => {
              const pick = (o) => ((o && o.pieces) || []).find((p) => p.slug === s);
              if (!eq(pick(b), pick(a))) checks.push({ f, pick });
            });
            checks.push({ f, pick: (o) => ((o && o.pieces) || []).map((p) => p.slug) });
          } else checks.push({ f, pick: (o) => o && o[k] });
        });
      } else {
        const key = KEYED[f][''];
        const ids = new Set([...b, ...a].map((x) => x[key]));
        ids.forEach((id) => {
          const pick = (o) => (Array.isArray(o) ? o.find((x) => x[key] === id) : undefined);
          if (!eq(pick(b), pick(a))) checks.push({ f, pick });
        });
        checks.push({ f, pick: (o) => (Array.isArray(o) ? o.map((x) => x[key]) : []) });
      }
    });
    return checks.slice(0, 6).map((c) => ({ ...c, want: c.pick(after[c.f]) }));
  }

  async function follow(sha, stages, checks) {
    stages.set('build', 'active', 'Waiting for GitHub to start…');
    let run = null;
    const started = Date.now();
    while (!run && Date.now() - started < 3 * 60e3) {
      const d = await gh(repoPath(`/actions/runs?head_sha=${sha}&per_page=10`)).catch(() => null);
      run = d && (d.workflow_runs || []).find((r) => (r.path || '').endsWith(WORKFLOW));
      if (!run) await sleep(4000);
    }
    const STEPS = {
      'Install the image library': 'Getting ready…',
      'Process uploads': 'Checking the photos…',
      'Rebuild the pages and sitemap': 'Rebuilding the pages…',
      'Save and publish': 'Publishing…',
    };
    if (run) {
      for (;;) {
        const [jobs, r] = await Promise.all([
          gh(repoPath(`/actions/runs/${run.id}/jobs`)).catch(() => null),
          gh(repoPath(`/actions/runs/${run.id}`)).catch(() => null),
        ]);
        const steps = (jobs && jobs.jobs && jobs.jobs[0] && jobs.jobs[0].steps) || [];
        const broke = steps.find((s) => s.conclusion === 'failure');
        if (broke) throw withLink(`Your changes are saved, but GitHub stopped at “${broke.name}”, so the website didn’t change yet.`, run.html_url);
        const saveStep = steps.find((s) => s.name === 'Save and publish');
        if (saveStep && saveStep.status === 'completed') break;
        if (r && r.status === 'completed') {
          if (r.conclusion !== 'success') throw withLink('Your changes are saved, but GitHub couldn’t finish, so the website didn’t change yet.', run.html_url);
          break;
        }
        const now = steps.find((s) => s.status === 'in_progress');
        stages.set('build', 'active', now ? (STEPS[now.name] || 'Working…') : 'Waiting for GitHub to start…');
        await sleep(5000);
      }
      stages.set('build', 'done', '');
    } else {
      stages.set('build', 'done', 'GitHub is slow to report today; checking the website directly.');
    }
    stages.set('live', 'active', 'The website is updating. This takes a minute or two.');
    const deadline = Date.now() + 12 * 60e3;
    while (Date.now() < deadline) {
      const files = {};
      await Promise.all([...new Set(checks.map((c) => c.f))].map(async (f) => {
        files[f] = await fetch(`/${f}?t=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      }));
      if (checks.every((c) => files[c.f] != null && eq(c.pick(files[c.f]), c.want))) { stages.set('live', 'done', ''); return; }
      await sleep(6000);
    }
    throw withLink('Your changes are saved, but the website hasn’t shown them yet. They may still be on their way, so look again in a few minutes.', run && run.html_url);
  }
  const withLink = (message, url) => Object.assign(new Error(message), { url });

  // ---------- recent changes, and undo ----------
  function ago(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 7 * 86400) return count(Math.round(s / 86400), 'day') + ' ago';
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }
  async function loadHistory(ul) {
    try {
      if (!state.history || Date.now() - state.history.at > 60e3) {
        const [commits, runs] = await Promise.all([
          gh(repoPath(`/commits?sha=${BRANCH}&per_page=40`)),
          gh(repoPath(`/actions/workflows/${WORKFLOW}/runs?per_page=40`)).catch(() => null),
        ]);
        state.history = { at: Date.now(), commits: commits || [], runs: (runs && runs.workflow_runs) || [] };
      }
    } catch (e) {
      ul.textContent = '';
      ul.appendChild(el('li', 'st', 'GitHub didn’t answer. The list will be back next time.'));
      return;
    }
    if (!ul.isConnected) return;
    ul.textContent = '';
    const mine = state.history.commits.filter((c) => /^(Edit|Undo|Upload):/.test(c.commit.message)).slice(0, 8);
    if (!mine.length) { ul.appendChild(el('li', 'st', 'Nothing yet.')); return; }
    mine.forEach((c) => {
      const title = c.commit.message.split('\n')[0];
      const run = state.history.runs.find((r) => r.head_sha === c.sha);
      const status = !run ? '' : run.status !== 'completed' ? 'Working… · ' : run.conclusion === 'success' ? 'Published · ' : 'Didn’t finish · ';
      const li = el('li');
      const a = el('a', 'm', title);
      a.href = c.html_url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.style.textDecoration = 'none';
      li.appendChild(a);
      li.appendChild(el('span', 'st', status + ago(c.commit.author.date)));
      if (/^(Edit|Undo):/.test(title)) li.appendChild(btn('Undo', 'link', () => undoChange(c.sha, title)));
      else li.appendChild(el('span', 'st', ''));
      ul.appendChild(li);
    });
  }

  async function undoChange(sha, title) {
    if (state.busy) return;
    if (isDirty()) {
      await ask({ label: 'Undo', q: 'Save or undo your other changes first.', body: ['You have changes that aren’t saved yet. Save them, or press Undo all, then undo this change.'], yes: 'OK', noCancel: true });
      return;
    }
    const ok = await ask({
      label: 'Undo', q: `Undo “${title.replace(/^(Edit|Undo):\s*/, '')}”?`,
      body: ['The website goes back to how it was before this change. Changes made after it stay.'],
      yes: 'Undo this change',
    });
    if (!ok) return;
    state.resolutions = {};
    runUndo(sha, title);
  }

  async function runUndo(sha, title) {
    state.busy = true;
    state.saved = false;
    state.pending = { undo: sha, message: title };
    changed();
    const stages = showStages('Undoing a change', title, [['save', 'Saving'], ['build', 'Rebuilding the pages'], ['live', 'Live on the website']]);
    try {
      stages.set('save', 'active');
      const out = await commitUndo(sha, title);
      state.saved = true;
      if (out.nothing) {
        stages.set('save', 'done', 'The website was already back to how it was.');
        stages.set('build', 'done', '');
        stages.set('live', 'done', '');
      } else {
        stages.set('save', 'done', 'Saved on GitHub. You can close the app now; GitHub does the rest.');
        await follow(out.sha, stages, liveCheck(out.before, out.merged));
      }
      await load();                                 // the content as it is now
      $('#doneBtn').hidden = false;
      $('#doneBtn').textContent = 'Back to editing';
    } catch (e) {
      if (e.conflicts) { stages.set('save', '', 'Waiting for your choice below'); showConflicts(e.conflicts, true); } else { stages.fail(); showFailure(e); }
      $('#doneBtn').hidden = false;
      $('#doneBtn').textContent = 'Back to editing';
    } finally {
      state.busy = false;
      changed();
    }
  }

  async function commitUndo(sha, title) {
    const c = await gh(repoPath(`/commits/${sha}`));
    const parent = c.parents && c.parents[0] && c.parents[0].sha;
    if (!parent) throw new Error('This change can’t be undone here.');
    const files = c.files || [];
    const at = async (path, ref) => readFile(path, ref);
    const blobAt = async (path, ref) => {
      try { return (await gh(repoPath(`/contents/${encPath(path)}?ref=${ref}`))).sha; } catch (e) { if (e.status === 404) return null; throw e; }
    };
    const message = `Undo: ${title.replace(/^(Edit|Undo):\s*/, '')}\n\nUndoes ${sha.slice(0, 7)} with the Edit panel (rojanshrestha.com/edit/).`;
    for (let attempt = 1; ; attempt++) {
      const head = await headSha();
      const tree = await treeAt(head);
      const entries = new Map();
      const del = (path) => { if (tree.files.has(path)) entries.set(path, { path, mode: '100644', type: 'blob', sha: null }); };
      const keep = (path, blob) => entries.set(path, { path, mode: '100644', type: 'blob', sha: blob });
      const write = (path, content) => entries.set(path, { path, mode: '100644', type: 'blob', content });
      const conflicts = [];
      const merged = {};
      const nowFiles = {};
      for (const f of FILES) {
        nowFiles[f] = tree.files.has(f) ? JSON.parse(await blobText(tree.files.get(f))) : clone(EMPTY[f]);
        merged[f] = nowFiles[f];
        if (!files.some((x) => x.filename === f)) continue;
        const before = JSON.parse((await at(f, parent)) || 'null') || clone(EMPTY[f]);
        const after = JSON.parse((await at(f, sha)) || 'null') || clone(EMPTY[f]);
        // the change, the other way round: from "after" back to "before", on top of what is there now
        merged[f] = merger(f, conflicts, state.resolutions, 'undo:')(after, before, nowFiles[f]);
      }
      // story text files
      for (const x of files) {
        const path = x.filename;
        if (!/^stories\/.+\.txt$/.test(path) && !(x.previous_filename && /^stories\/.+\.txt$/.test(x.previous_filename))) continue;
        if (x.status === 'renamed') continue;            // handled with the other moved files below
        const before = await at(path, parent);
        const after = await at(path, sha);
        const now = tree.files.has(path) ? await blobText(tree.files.get(path)) : null;
        if (now === after) {
          if (before == null) del(path); else write(path, before);
          continue;
        }
        if (/captions\.txt$/.test(path)) {
          const m = merger('captions', conflicts, state.resolutions, 'undo:' + path)(parseCaptions(after), parseCaptions(before), parseCaptions(now));
          const text = captionsTxt(m);
          if (text) write(path, text); else del(path);
        } else {
          const m = merger('story', conflicts, state.resolutions, 'undo:' + path)(parseStoryTxt(after), parseStoryTxt(before), parseStoryTxt(now));
          write(path, storyTxt(m));
        }
      }
      if (conflicts.length) throw Object.assign(new Error('conflict'), { conflicts });
      // photos and moved files
      const refs = refsIn(merged);
      for (const x of files) {
        const path = x.filename;
        if (FILES.includes(path) || (/^stories\/.+\.txt$/.test(path) && x.status !== 'renamed')) continue;
        if (x.status === 'added') { if (!refs.has('/' + path)) del(path); }
        else if (x.status === 'removed') { const b = await blobAt(path, parent); if (b) keep(path, b); }
        else if (x.status === 'renamed') {
          del(path);
          const b = await blobAt(x.previous_filename, parent);
          if (b) keep(x.previous_filename, b);
        } else if (x.status === 'modified') {
          const b = await blobAt(path, parent);
          const a = await blobAt(path, sha);
          if (b && tree.files.get(path) === a) keep(path, b);
        }
      }
      FILES.forEach((f) => { if (!eq(merged[f], nowFiles[f])) write(f, jsonText(merged[f])); });
      if (!entries.size) return { sha: head, nothing: true, merged, before: nowFiles };
      const newTree = await gh(repoPath('/git/trees'), { method: 'POST', body: { base_tree: tree.treeSha, tree: Array.from(entries.values()) } });
      const commit = await gh(repoPath('/git/commits'), { method: 'POST', body: { message, tree: newTree.sha, parents: [head] } });
      try {
        await gh(repoPath(`/git/refs/heads/${BRANCH}`), { method: 'PATCH', body: { sha: commit.sha, force: false } });
        return { sha: commit.sha, nothing: false, merged, before: nowFiles };
      } catch (e) {
        if (e.status === 422 && attempt < 6) { await sleep(2000 * attempt); continue; }
        throw e;
      }
    }
  }

  // ---------- start ----------
  (async () => {
    const back = await Auth.finish();
    if (back && back.error) say($('#signInMsg'), back.error, true);
    showScreen();
    if (Auth.session()) load();
  })();
})();
