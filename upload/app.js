/* Upload app for rojanshrestha.com
 *
 * Makes the website's own copies of the photos on this device (1600px JPG),
 * adds them to the content (content/stories.json, singles.json, tearsheet.json)
 * and saves it all to the website's GitHub repository in one commit. Cloudflare
 * Pages then rebuilds and publishes the website (tools/cloudflare_build.sh).
 *
 * There is no server for the photos: the browser talks to GitHub's API itself.
 * The owner signs in with GitHub (apps/signin.js); the key that gives works only
 * on this repository, only for his account, and ends after 8 hours, when the tab
 * closes, or with Sign out.
 */
(() => {
  'use strict';

  const DEFAULT_REPO = 'rojansthaaa/rojan-shrestha-portfolio';
  const BRANCH = 'main';
  // the website this app is part of (served by Cloudflare, like the content it checks)
  const SITE = location.origin;
  const API = 'https://api.github.com';
  // the website's own copies, made here (as the edit panel does): 1600px JPG, which
  // also leaves out the camera's hidden details, such as where a photo was taken
  const PHOTO = { side: 1600, quality: 0.82 };
  const SCREENSHOT = { side: 1600, quality: 0.9 };

  const MODES = {
    story: { kind: 'photo', note: 'A new story for the Projects or Editorial page. The photos appear in this order.' },
    add: { kind: 'photo', note: 'More photos at the end of a story you made with this app.' },
    singles: { kind: 'photo', note: 'Single photographs for the Singles page. The newest show first.' },
    tearsheet: { kind: 'tearsheet', note: 'Screenshots or scans of your published work for the Tearsheet page. The newest show first.' },
  };

  // ---------- small helpers ----------
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n) => String(n).padStart(2, '0');
  const flat = (a) => (a || []).flatMap((x) => (Array.isArray(x) ? x : [x]));
  const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const say = (node, text, isError) => { node.textContent = text || ''; node.classList.toggle('err', !!isError); };

  // story folder name from its title: letters, digits, spaces and hyphens
  const folderName = (title) => oneLine(title.normalize('NFC').replace(/[^\p{L}\p{N} -]+/gu, ' '))
    .replace(/^[\s-]+/, '').slice(0, 80).trim() || 'Story';
  // file name (without extension) for singles and tearsheets
  const fileStem = (name) => name.replace(/\.[^.]+$/, '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').replace(/^[._-]+/, '').slice(0, 60) || 'photo';
  const nextNumber = (stems) => 1 + stems.reduce((max, s) => {
    const m = /^(\d+)/.exec(s);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);

  // ---------- signed in? (apps/signin.js; shared with the Edit app) ----------
  const Auth = window.RSAuth;
  const settings = { repo: DEFAULT_REPO };
  const signedOut = () => Object.assign(new Error('Your sign-in has ended (it lasts 8 hours). Sign in again.'), { status: 401, signedOut: true });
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

  const headSha = async () => (await gh(repoPath(`/git/ref/heads/${BRANCH}`))).object.sha;

  async function readFile(path, ref) {
    try {
      const d = await gh(repoPath(`/contents/${encPath(path)}?ref=${ref}`));
      const bin = atob((d.content || '').replace(/\s/g, ''));
      return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  async function readJson(path, ref) {
    const text = await readFile(path, ref);
    return text ? JSON.parse(text) : null;
  }
  async function listDir(path, ref) {
    try {
      const d = await gh(repoPath(`/contents/${encPath(path)}?ref=${ref}`));
      return Array.isArray(d) ? d : [];
    } catch (e) {
      if (e.status === 404) return [];
      throw e;
    }
  }
  // the website's own copy of a content file (what visitors see right now)
  const siteJson = (file) => fetch(`${SITE}/content/${file}?t=${Date.now()}`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);

  // ---------- state ----------
  const state = {
    mode: 'story',
    items: [],
    busy: false,
    saved: false,       // true once this upload is safely on GitHub
    stories: [],        // stories made through the upload system (content/stories.json)
    outlets: {},        // publication -> website, for the About page
    target: null,       // the story to add to
    startNumber: 1,
  };
  let uid = 0;

  // ---------- screens ----------
  let settingsOpen = false;
  function showScreen() {
    const on = !!Auth.session();
    $('#connect').hidden = on;
    $('#app').hidden = !on || settingsOpen;
    $('#settings').hidden = !on || !settingsOpen;
    $('#acct').hidden = !on;
    $('#settingsBtn').hidden = settingsOpen;
    $('#recent').hidden = !on;
    $('#repoLink').textContent = 'github.com/' + settings.repo;
    $('#repoLink').href = 'https://github.com/' + settings.repo;
    $('#whoAmI').textContent = Auth.login();
    $('#untilTime').textContent = Auth.until();
  }

  // ---------- sign in ----------
  $('#signInBtn').addEventListener('click', () => {
    $('#signInBtn').disabled = true;
    say($('#signInMsg'), 'Going to GitHub…');
    Auth.signIn('');
  });
  $('#settingsBtn').addEventListener('click', () => { settingsOpen = true; showScreen(); });
  $('#closeSettings').addEventListener('click', () => { settingsOpen = false; showScreen(); });
  $('#signOutBtn').addEventListener('click', async () => {
    if (state.busy) return;
    if (state.items.length && !confirm('Sign out? The photos you’ve added here aren’t published yet and will be lost.')) return;
    await Auth.signOut();
    signedOutScreen('You’re signed out.');
  });
  function signedOutScreen(message, isError) {
    settingsOpen = false;
    $('#signInBtn').disabled = false;
    say($('#signInMsg'), message || '', isError);
    showScreen();
  }
  // coming back to the app after the sign-in has ended
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !state.busy && $('#connect').hidden && !Auth.session()) {
      signedOutScreen('Your sign-in has ended (it lasts 8 hours). Sign in again.');
    }
  });

  // ---------- what to add ----------
  document.querySelectorAll('.modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll('.modes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
    document.querySelectorAll('[data-for]').forEach((f) => { f.hidden = f.dataset.for !== mode; });
    $('#modeNote').textContent = MODES[mode].note;
    $('#dropBig').textContent = mode === 'tearsheet' ? 'Choose screenshots' : 'Choose photos';
    say($('#publishMsg'), '');
    if (mode === 'add') renderStoryChoice();
    renderItems();
  }

  function renderStoryChoice() {
    const sel = $('#addTarget');
    const current = sel.value;
    sel.textContent = '';
    if (!state.stories.length) {
      sel.hidden = true;
      $('#addNote').textContent = 'No stories made with this app yet. Bitter Sugar and If you could do it all again were built by hand, so photos can’t be added to them here.';
      return;
    }
    sel.hidden = false;
    $('#addNote').textContent = '';
    sel.appendChild(new Option('Choose a story', ''));
    state.stories.forEach((s) => {
      const section = s.category === 'editorial' ? 'Editorial' : 'Projects';
      sel.appendChild(new Option(`${s.title} · ${section} · ${count(flat(s.images).length, 'photo')}`, s.folder));
    });
    sel.value = state.stories.some((s) => s.folder === current) ? current : '';
    pickTarget();
  }
  function pickTarget() {
    state.target = state.stories.find((s) => s.folder === $('#addTarget').value) || null;
    state.startNumber = state.target ? nextNumber(Object.values(state.target.stems || {})) : 1;
    updateLabels();
  }
  $('#addTarget').addEventListener('change', pickTarget);

  const LAYOUTS = {
    '': 'Photos one after another on white.',
    essay: 'A slow photo essay: night photographs run edge to edge on black.',
    rooms: 'The page switches between a white room and the dark.',
  };
  const showLayout = () => { $('#layoutNote').textContent = LAYOUTS[$('#storyLayout').value] || ''; };
  $('#storyLayout').addEventListener('change', showLayout);
  showLayout();

  async function loadLists() {
    const [stories, tearsheet, site] = await Promise.all([siteJson('stories.json'), siteJson('tearsheet.json'), siteJson('site.json')]);
    state.stories = Array.isArray(stories) ? stories : [];
    state.outlets = (site && site.about && site.about.outletLinks) || {};
    const pubs = new Set(Object.keys(state.outlets));
    (tearsheet || []).concat((site && site.tearsheet) || []).forEach((t) => { if (t.publication) pubs.add(t.publication); });
    const list = $('#pubList');
    list.textContent = '';
    Array.from(pubs).sort((a, b) => a.localeCompare(b)).forEach((p) => list.appendChild(new Option(p)));
    // (not while a finished upload is still on screen: its numbers stay as they were sent)
    if (state.mode === 'add' && !$('#form').disabled) renderStoryChoice();
    if (state.mode === 'tearsheet') state.items.forEach(updateWebsite);
  }

  // ---------- adding photos ----------
  const fileInput = $('#fileInput');
  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); if (!state.busy) drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));
  // a photo dropped anywhere on the page is added (and never opens in the window instead)
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!state.busy && Auth.session() && !$('#app').hidden && e.dataTransfer) addFiles(e.dataTransfer.files);
  });

  function addFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => (f.type || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|tiff?)$/i.test(f.name));
    if (!files.length) return;
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    files.forEach((file) => {
      const it = {
        id: ++uid, file, url: URL.createObjectURL(file), ok: null,
        caption: '', title: '', alt: '', publication: '', date: '', link: '', website: '', pairNext: false,
      };
      it.ready = new Promise((resolve) => { it.settle = resolve; });
      state.items.push(it);
      thumbQueue.push(it);
    });
    say($('#publishMsg'), '');
    renderItems();
    pumpThumbs();
  }

  // small previews, made one at a time so a phone never holds many big photos in memory
  const thumbQueue = [];
  let thumbing = false;
  async function pumpThumbs() {
    if (thumbing) return;
    thumbing = true;
    while (thumbQueue.length) {
      const it = thumbQueue.shift();
      if (it.removed) { it.settle(); continue; }
      try {
        const img = await loadImage(it.url);
        it.w = img.naturalWidth;
        it.h = img.naturalHeight;
        it.thumb = drawScaled(img, 320).toDataURL('image/jpeg', 0.82);
        it.ok = true;
      } catch (e) {
        it.ok = false;
      }
      it.settle();
      refreshItem(it);
    }
    thumbing = false;
  }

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

  // the website's copy of a photo, and how light it is (0-255, finds the night photographs)
  async function prepare(it, size) {
    const img = await loadImage(it.url);
    const canvas = drawScaled(img, size.side);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`Couldn’t prepare ${it.file.name}.`))), 'image/jpeg', size.quality));
    canvas.width = canvas.height = 0;        // hand the memory back straight away (phones)
    return { blob, light: size.light ? lightOf(img) : null };
  }
  function lightOf(img) {
    const c = drawScaled(img, 64);
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    return Math.round((sum / (px.length / 4)) * 10) / 10;
  }
  const toBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error || new Error('Couldn’t read the photo.'));
    r.readAsDataURL(blob);
  });

  // ---------- the list of photos ----------
  function renderItems() {
    const list = $('#items');
    list.textContent = '';
    state.items.forEach((it, i) => list.appendChild(itemNode(it, i)));
    updateLabels();
    updatePublish();
  }
  function refreshItem(it) {
    if (!it.node || !it.node.isConnected) return;
    if (it.ok) { it.node.querySelector('.thumb img').src = it.thumb; return; }   // leaves the typing alone
    const i = state.items.indexOf(it);
    if (i < 0) return;
    const old = it.node;
    old.replaceWith(itemNode(it, i));      // itemNode points it.node at the new row
    updateLabels();
    updatePublish();
  }

  function field(it, key, label, { placeholder = '', type = 'text', list = '', onInput = null } = {}) {
    const wrap = el('label', 'field');
    const lab = el('span', 'lbl', label);
    const input = type === 'textarea' ? el('textarea') : el('input');
    if (type === 'textarea') input.rows = 2; else input.type = type;
    if (list) input.setAttribute('list', list);
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    input.value = it[key] || '';
    input.addEventListener('input', () => { it[key] = input.value; if (onInput) onInput(); });
    wrap.append(lab, input);
    return wrap;
  }

  function itemNode(it, i) {
    const li = el('li', 'item' + (it.ok === false ? ' bad' : ''));
    it.node = li;
    const th = el('div', 'thumb');
    const img = el('img');
    img.alt = '';
    if (it.thumb) img.src = it.thumb;
    th.append(img, el('span', 'num'), el('span', 'fname', it.file.name));
    li.appendChild(th);

    const f = el('div', 'item-fields');
    if (it.ok === false) f.appendChild(el('p', 'bad-msg', 'This file can’t be read here. Save it as a JPG and add it again.'));
    const m = state.mode;
    if (m === 'story' || m === 'add') {
      f.appendChild(field(it, 'caption', 'Caption (optional)', { type: 'textarea', placeholder: 'Where, when and what is happening' }));
      const pl = el('label', 'pair');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = it.pairNext;
      cb.addEventListener('change', () => { it.pairNext = cb.checked; updateLabels(); });
      pl.append(cb, el('span', null, 'Side by side with the next photo'));
      f.appendChild(pl);
    } else if (m === 'singles') {
      f.appendChild(field(it, 'title', 'Caption (shown under the photo, optional)'));
      f.appendChild(field(it, 'alt', 'Description for Google (not shown)', { placeholder: 'What is in the photo' }));
    } else {
      f.appendChild(field(it, 'publication', 'Publication', { placeholder: 'CNN', list: 'pubList', onInput: () => updateWebsite(it) }));
      f.appendChild(field(it, 'title', 'Headline'));
      f.appendChild(field(it, 'date', 'Date', { placeholder: 'March 2026' }));
      f.appendChild(field(it, 'link', 'Link to the article (optional)', { type: 'url', placeholder: 'https://' }));
      f.appendChild(field(it, 'alt', 'Description for Google (not shown)', { placeholder: 'What the page shows' }));
      const w = field(it, 'website', 'Website of the publication', { type: 'url', placeholder: 'https://' });
      w.classList.add('website');
      f.appendChild(w);
    }
    li.appendChild(f);

    const tools = el('div', 'tools');
    const last = state.items.length - 1;
    [['↑', 'Move up', -1, i === 0], ['↓', 'Move down', 1, i === last]].forEach(([t, label, d, off]) => {
      const b = el('button', null, t);
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = off;
      b.addEventListener('click', () => move(it, d));
      tools.appendChild(b);
    });
    const x = el('button', null, '×');
    x.type = 'button';
    x.title = 'Remove';
    x.setAttribute('aria-label', 'Remove');
    x.addEventListener('click', () => remove(it));
    tools.appendChild(x);
    li.appendChild(tools);
    if (m === 'tearsheet') updateWebsite(it);
    return li;
  }

  // a publication that isn't on the About page yet: ask for its website, so it can be linked
  const baseName = (name) => oneLine(name).replace(/\s*\(.*\)$/, '').toLowerCase();
  const isNewOutlet = (pub) => !!oneLine(pub) && !Object.keys(state.outlets).some((k) => baseName(k) === baseName(pub));
  function updateWebsite(it) {
    if (!it.node) return;
    const w = it.node.querySelector('.website');
    if (!w) return;
    const show = isNewOutlet(it.publication);
    w.hidden = !show;
    if (show) w.querySelector('.lbl').textContent = `Website of ${oneLine(it.publication)} (new, for your About page)`;
  }

  // numbers as the website will use them: 01, 02, and 03a + 03b for a pair
  function updateLabels() {
    const m = state.mode;
    const items = state.items;
    const story = m === 'story' || m === 'add';
    let n = (m === 'add' ? state.startNumber : 1) - 1;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let role = 'one';
      if (story && i > 0 && items[i - 1].role === 'a') role = 'b';
      else if (story && it.pairNext && i < items.length - 1) role = 'a';
      if (role !== 'b') n++;
      it.role = role;
      it.stem = story ? pad(n) + (role === 'one' ? '' : role) : pad(i + 1);
      if (!it.node) continue;
      it.node.classList.toggle('pair-a', role === 'a');
      it.node.classList.toggle('pair-b', role === 'b');
      it.node.querySelector('.num').textContent = it.stem;
      const pair = it.node.querySelector('.pair');
      if (pair) {
        pair.hidden = role === 'b' || i === items.length - 1;
        if (role === 'b' && it.pairNext) { it.pairNext = false; pair.querySelector('input').checked = false; }
      }
    }
  }

  function move(it, d) {
    const i = state.items.indexOf(it);
    const j = i + d;
    if (i < 0 || j < 0 || j >= state.items.length) return;
    [state.items[i], state.items[j]] = [state.items[j], state.items[i]];
    renderItems();
  }
  function remove(it) {
    const i = state.items.indexOf(it);
    if (i < 0) return;
    it.removed = true;
    URL.revokeObjectURL(it.url);
    state.items.splice(i, 1);
    renderItems();
  }

  function updatePublish() {
    const n = state.items.length;
    const what = state.mode === 'tearsheet' ? 'screenshot' : 'photo';
    const btn = $('#publishBtn');
    btn.textContent = n ? `Publish ${count(n, what)}` : 'Publish';
    btn.disabled = state.busy || !n;
  }

  function problem() {
    const m = state.mode;
    if (!state.items.length) return m === 'tearsheet' ? 'Add at least one screenshot.' : 'Add at least one photo.';
    if (state.items.some((it) => it.ok === false)) return 'Remove the files that can’t be read first.';
    if (m === 'story' && !oneLine($('#storyTitle').value)) return 'Give the story a title.';
    if (m === 'add' && !state.target) return 'Choose the story to add the photos to.';
    return '';
  }

  // ---------- publishing ----------
  $('#publishBtn').addEventListener('click', publish);
  $('#form').addEventListener('input', () => say($('#publishMsg'), ''));   // a fixed problem stops being pointed out
  $('#againBtn').addEventListener('click', resetForm);
  window.addEventListener('beforeunload', (e) => {
    if (state.busy && !state.saved) { e.preventDefault(); e.returnValue = ''; }
  });

  async function publish() {
    if (state.busy) return;
    const issue = problem();
    if (issue) { say($('#publishMsg'), issue, true); return; }
    say($('#publishMsg'), '');
    state.busy = true;
    state.saved = false;
    $('#form').disabled = true;
    updatePublish();
    const stages = showStages();
    // keep the screen on while sending (never waited for: some browsers leave it hanging)
    let wake = null;
    try { navigator.wakeLock.request('screen').then((w) => { wake = w; }, () => {}); } catch (e) { /* not available here */ }
    let failure = null;
    try {
      updateLabels();
      const plan = makePlan(state.items.slice());
      const total = plan.items.length;
      stages.set('send', 'active', `0 of ${total}`);
      const sent = await sendPhotos(plan, (k) => stages.set('send', 'active', `${k} of ${total}`));
      stages.set('send', 'done', `${count(total, plan.kind === 'tearsheet' ? 'screenshot' : 'photo')} sent`);
      stages.set('save', 'active');
      const { expect } = await saveCommit(plan, sent);
      state.saved = true;
      stages.set('save', 'done', 'Saved. You can close the app now; the website updates by itself.');
      const link = await follow(expect, stages);
      showResult(link, plan.done);
    } catch (e) {
      failure = e;
      stages.fail();
      showFailure(e);
    } finally {
      try { if (wake) await wake.release(); } catch (e) { /* already released */ }
      state.busy = false;
      if (!state.saved && failure) {
        // nothing reached the website: keep everything as it was, so Publish can be tried again
        $('#form').disabled = false;
        updatePublish();
      } else {
        $('#againBtn').hidden = false;
      }
      loadRecent();
      loadLists();                    // a story just published can have photos added to it straight away
    }
  }

  // ---------- what tools/ingest.py did on GitHub, done here ----------
  // The website's own files are made on this device and saved in one commit: the photos
  // (1600px JPG), their records in content/*.json and, for a story, story.txt and
  // captions.txt in its folder under stories/. Names, numbers and records come out as
  // ingest.py made them, so running it again would change nothing. Cloudflare then
  // rebuilds the pages and writes the copyright details into the photos
  // (tools/cloudflare_build.sh).
  const RESERVED = new Set(['work', 'about', 'contact', 'piece', 'content', 'images', 'models', 'tools', 'stories', 'singles']);
  const squash = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  function fileSlug(text, limit = 80) {
    const words = String(text || '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/'/g, '')
      .replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
    let out = '';
    for (const w of words) {
      if (out.length + w.length + 1 > limit) break;
      out = out ? `${out}_${w}` : w;
    }
    return out;
  }
  const cleanText = (s) => String(s || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const CAPTION_LINE = /^\s*([0-9]+[ab]?)(?:\.[a-z]+)?\s*[:\-–—]\s*(.+?)\s*$/i;
  function parseCaptions(text) {
    const caps = new Map();
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach((line) => {
      const m = CAPTION_LINE.exec(line);
      if (m) caps.set(m[1].toLowerCase(), m[2]);
    });
    return caps;
  }
  const fileNumber = (images) => flat(images).reduce((max, src) => {
    const m = /_(\d+)(?:_v\d+)?\.jpg$/.exec(src);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const jsonFile = (path, value) => ({ path, content: JSON.stringify(value, null, 2) + '\n' });
  const sameMap = (a, b) => {
    const ka = Object.keys(a || {});
    return ka.length === Object.keys(b || {}).length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] === a[k]);
  };
  // photos in the order shown, as the website groups them: one photo, or a pair side by side
  function unitsOf(items) {
    const out = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].role === 'a' && items[i + 1] && items[i + 1].role === 'b') { out.push([items[i], items[i + 1]]); i++; } else out.push([items[i]]);
    }
    return out;
  }
  // the photos' files and places in a story record: rojan_shrestha_<slug>_07.jpg, and so on
  function place(rec, units, sent, number) {
    const files = [];
    rec.stems = rec.stems || {};
    rec.light = rec.light || {};
    units.forEach((unit) => {
      const placed = unit.map((it) => {
        number += 1;
        const path = `/images/${rec.slug}/rojan_shrestha_${rec.slug}_${pad(number)}.jpg`;
        files.push({ path: path.slice(1), sha: sent.get(it.id).sha });
        rec.stems[path] = it.stem.toLowerCase();
        rec.light[path] = sent.get(it.id).light;
        return path;
      });
      rec.images.push(placed.length === 1 ? placed[0] : placed);
    });
    return files;
  }
  // captions.txt is read for every photo of the story; the descriptions for Google follow
  function applyCaptions(rec, text) {
    const caps = parseCaptions(text);
    const captions = {};
    Object.entries(rec.stems || {}).forEach(([path, stem]) => { if (caps.has(stem)) captions[path] = caps.get(stem); });
    if (!sameMap(captions, rec.captions || {})) {
      rec.captions = captions;
      rec.alt = { ...captions };
    }
  }

  // everything about this upload that doesn't depend on the newest content on GitHub
  function makePlan(items) {
    const m = state.mode;
    const kind = MODES[m].kind;
    const plan = { kind, items, size: kind === 'tearsheet' ? SCREENSHOT : { ...PHOTO, light: m === 'story' || m === 'add' }, done: '' };
    const captionLines = () => {
      const lines = items.filter((it) => oneLine(it.caption)).map((it) => `${it.stem}: ${oneLine(it.caption)}`);
      return lines.length ? lines.join('\n') + '\n' : '';
    };

    if (m === 'story') {
      const cat = document.querySelector('input[name="cat"]:checked').value;
      const title = oneLine($('#storyTitle').value);
      const layout = $('#storyLayout').value;
      const text = $('#storyText').value.replace(/\r\n?/g, '\n').trim();
      const storyTxt = `Title: ${title}\n${layout ? `Layout: ${layout}\n` : ''}Description:\n${text}\n`;
      const caps = captionLines();
      plan.message = `Upload: new story “${title}” (${count(items.length, 'photo')})`;
      plan.done = 'Open the story';
      plan.apply = async (head, sent) => {
        const [site, stories, listing] = await Promise.all([readJson('content/site.json', head), readJson('content/stories.json', head), listDir(`stories/${cat}`, head)]);
        const list = stories || [];
        const taken = new Set(listing.map((e) => e.name.toLowerCase()));
        const base = folderName(title);
        let name = base;
        for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base} ${k}`;
        const key = `${cat}/${name}`;
        const dir = `stories/${key}/`;
        const slugs = new Set([...((site && site.pieces) || []).map((p) => p.slug), ...list.map((s) => s.slug), ...RESERVED]);
        const first = squash(title) || squash(name) || 'story';
        let slug = first;
        for (let n = 2; slugs.has(slug); n++) slug = `${first}${n}`;
        const rec = { folder: key, slug, category: cat, title, description: cleanText(text), images: [] };
        if (layout === 'essay' || layout === 'rooms') rec.layout = layout;
        const files = place(rec, unitsOf(items), sent, 0);
        applyCaptions(rec, caps);
        const texts = [{ path: dir + 'story.txt', content: storyTxt }];
        if (caps) texts.push({ path: dir + 'captions.txt', content: caps });
        texts.push(jsonFile('content/stories.json', [rec].concat(list)));
        return { files, texts, expect: { file: 'stories.json', check: (live) => (live.some((s) => s.folder === key && flat(s.images).length) ? '/' + slug : null) } };
      };
    } else if (m === 'add') {
      const folder = state.target.folder;
      const dir = `stories/${folder}/`;
      plan.message = `Upload: ${count(items.length, 'photo')} added to “${state.target.title}”`;
      plan.done = 'Open the story';
      plan.apply = async (head, sent) => {
        const [stories, inFolder, oldCaps] = await Promise.all([readJson('content/stories.json', head), listDir(`stories/${folder}`, head), readFile(dir + 'captions.txt', head)]);
        const list = stories || [];
        const i = list.findIndex((s) => s.folder === folder);
        if (i < 0 || !inFolder.length) throw new Error('This story isn’t on the website any more, so photos can’t be added to it.');
        const rec = clone(list[i]);
        // numbered on from the story's own photos: 04, 05a + 05b, …
        state.startNumber = nextNumber(Object.values(rec.stems || {}));
        updateLabels();
        const before = flat(rec.images).length;
        const files = place(rec, unitsOf(items), sent, fileNumber(rec.images));
        const caps = captionLines();
        const texts = [];
        if (caps) {
          const content = (oldCaps ? oldCaps.replace(/\s*$/, '\n') : '') + caps;
          texts.push({ path: dir + 'captions.txt', content });
          applyCaptions(rec, content);
        }
        list[i] = rec;
        texts.push(jsonFile('content/stories.json', list));
        return { files, texts, expect: { file: 'stories.json', check: (live) => { const r = live.find((s) => s.folder === folder); return r && flat(r.images).length >= before + items.length ? '/' + rec.slug : null; } } };
      };
    } else {
      // singles/ or tearsheet/: newest first, each named after its caption or headline
      const fields = items.map((it, i) => {
        const srcStem = (items.length > 1 ? pad(i + 1) + '-' : '') + fileStem(it.file.name);
        const pairs = m === 'singles'
          ? [['title', it.title], ['alt', it.alt]]
          : [['publication', it.publication], ['title', it.title], ['date', it.date], ['url', it.link], ['alt', it.alt]];
        const meta = {};
        pairs.forEach(([k, v]) => { if (oneLine(v)) meta[k] = oneLine(v); });
        const website = m === 'tearsheet' && isNewOutlet(it.publication) ? oneLine(it.website) : '';
        return { it, srcStem, meta, website };
      });
      if (m === 'singles') {
        plan.message = `Upload: ${count(items.length, 'single photograph')}`;
        plan.done = 'Open Singles';
      } else {
        const pubs = Array.from(new Set(items.map((it) => oneLine(it.publication)).filter(Boolean)));
        plan.message = `Upload: ${count(items.length, 'tearsheet')}${pubs.length ? ` (${pubs.join(', ')})` : ''}`;
        plan.done = 'Open Tearsheet';
      }
      plan.apply = async (head, sent) => {
        const [now, site] = await Promise.all([readJson(`content/${m}.json`, head), m === 'tearsheet' ? readJson('content/site.json', head) : null]);
        const list = now || [];
        const taken = new Set(list.map((x) => String(x.image || '').split('/').pop()));
        const files = [];
        const fresh = [];
        const outlets = {};
        fields.forEach(({ it, srcStem, meta, website }) => {
          const stem = fileSlug(meta.title || srcStem) || 'photo';
          let name = `rojan_shrestha_${stem}.jpg`;
          for (let n = 2; taken.has(name); n++) name = `rojan_shrestha_${stem}_${n}.jpg`;
          taken.add(name);
          if (website && meta.publication && !(meta.publication in outlets)) outlets[meta.publication] = website;
          fresh.push({ image: `/images/${m}/${name}`, ...meta });
          files.push({ path: `images/${m}/${name}`, sha: sent.get(it.id).sha });
        });
        const texts = [jsonFile(`content/${m}.json`, fresh.concat(list))];
        // a new publication's website, for the links on the About page
        if (site && Object.keys(outlets).length) {
          const s = clone(site);
          s.about = s.about || {};
          s.about.outletLinks = s.about.outletLinks || {};
          let added = false;
          Object.entries(outlets).forEach(([pub, url]) => {
            const name = pub.replace(/\s*\(.*\)$/, '').trim();
            let link = url.trim();
            if (!/^https?:\/\//i.test(link)) link = 'https://' + link;
            if (name && !Object.prototype.hasOwnProperty.call(s.about.outletLinks, name)) { s.about.outletLinks[name] = link; added = true; }
          });
          if (added) texts.push(jsonFile('content/site.json', s));
        }
        const firstImage = fresh[0].image;
        return { files, texts, expect: { file: `${m}.json`, check: (live) => (live.some((x) => x.image === firstImage) ? `/work/${m}` : null) } };
      };
    }
    return plan;
  }

  // each photo becomes the website's own copy, and a file on GitHub (a "blob"), two at a time
  async function sendPhotos(plan, progress) {
    const sent = new Map();
    let next = 0;
    let done = 0;
    async function worker() {
      while (next < plan.items.length) {
        const it = plan.items[next++];
        await it.ready;
        const { blob, light } = await prepare(it, plan.size);
        const res = await gh(repoPath('/git/blobs'), { method: 'POST', body: { content: await toBase64(blob), encoding: 'base64' } });
        sent.set(it.id, { sha: res.sha, light });
        progress(++done);
      }
    }
    await Promise.all([worker(), worker()]);
    return sent;
  }

  // one commit with every file; if the website changed meanwhile, made again on top
  async function saveCommit(plan, sent) {
    for (let attempt = 1; ; attempt++) {
      const head = await headSha();
      const base = await gh(repoPath(`/git/commits/${head}`));
      const change = await plan.apply(head, sent);
      const tree = await gh(repoPath('/git/trees'), {
        method: 'POST',
        body: {
          base_tree: base.tree.sha,
          tree: change.files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', sha: f.sha }))
            .concat(change.texts.map((t) => ({ path: t.path, mode: '100644', type: 'blob', content: t.content }))),
        },
      });
      const commit = await gh(repoPath('/git/commits'), { method: 'POST', body: { message: plan.message, tree: tree.sha, parents: [head] } });
      try {
        await gh(repoPath(`/git/refs/heads/${BRANCH}`), { method: 'PATCH', body: { sha: commit.sha, force: false } });
        return { sha: commit.sha, expect: change.expect };
      } catch (e) {
        if (e.status === 422 && attempt < 6) { await sleep(2000 * attempt); continue; }
        throw e;
      }
    }
  }

  // Cloudflare publishes every commit by itself: watch the website until it shows the upload
  async function follow(expect, stages) {
    stages.set('live', 'active', 'Cloudflare is publishing it. This takes a minute or two.');
    const deadline = Date.now() + 12 * 60e3;
    while (Date.now() < deadline) {
      const list = await siteJson(expect.file);
      const path = Array.isArray(list) && expect.check(list);
      if (path) { stages.set('live', 'done', ''); return SITE + path; }
      await sleep(6000);
    }
    throw new Error('Your photos are saved, but the website hasn’t shown them yet. They may still be on their way, so look again in a few minutes.');
  }

  function showStages() {
    $('#progress').hidden = false;
    $('#result').textContent = '';
    $('#againBtn').hidden = true;
    const ol = $('#stages');
    ol.textContent = '';
    const rows = {};
    [['send', 'Making the website’s copies and sending them'], ['save', 'Saving'], ['live', 'Live on the website']]
      .forEach(([key, text]) => {
        const li = el('li');
        const body = el('div', null, text);
        const detail = el('span', 'detail');
        body.appendChild(detail);
        li.appendChild(body);
        ol.appendChild(li);
        rows[key] = { li, detail };
      });
    $('#progress').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return {
      set(key, cls, detail) {
        rows[key].li.className = cls;
        if (detail != null) rows[key].detail.textContent = detail;
      },
      fail() {
        const cur = Object.values(rows).find((r) => r.li.className === 'active') || rows.send;
        cur.li.className = 'fail';
      },
    };
  }
  function showResult(link, label) {
    const box = $('#result');
    box.textContent = '';
    const a = el('a', null, label + ' →');
    a.href = link;
    a.target = '_blank';
    a.rel = 'noopener';
    box.appendChild(a);
  }
  function showFailure(e) {
    const box = $('#result');
    box.textContent = '';
    const p = el('p', 'err');
    let text = e.message || 'Something went wrong.';
    if (e.status === 401) text = 'Your sign-in has ended (it lasts 8 hours). Open the app again and sign in.';
    else if (e.status === 403 || e.status === 404) text = 'GitHub didn’t allow this upload. The website’s GitHub App needs Contents: Read and write on rojan-shrestha-portfolio.';
    p.textContent = text + (state.saved ? '' : ' Nothing was changed; your photos are still here, so you can press Publish again.');
    box.appendChild(p);
  }

  function resetForm() {
    state.items.forEach((it) => { it.removed = true; URL.revokeObjectURL(it.url); });
    state.items = [];
    $('#storyTitle').value = '';
    $('#storyText').value = '';
    $('#storyLayout').value = '';
    showLayout();
    $('#progress').hidden = true;
    $('#form').disabled = false;
    say($('#publishMsg'), '');
    if (state.mode === 'add') renderStoryChoice();
    renderItems();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- recently published ----------
  function ago(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 7 * 86400) return count(Math.round(s / 86400), 'day') + ' ago';
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }
  async function loadRecent() {
    const d = await gh(repoPath(`/commits?sha=${BRANCH}&per_page=40`)).catch(() => null);
    const ol = $('#recentList');
    if (!Array.isArray(d)) return;
    ol.textContent = '';
    d.filter((c) => /^Upload:/.test(c.commit.message)).slice(0, 6).forEach((c) => {
      const li = el('li');
      const a = el('a', null, c.commit.message.split('\n')[0]);
      a.href = c.html_url;
      a.target = '_blank';
      a.rel = 'noopener';
      li.append(a, el('span', 'st', ago(c.commit.author.date)));
      ol.appendChild(li);
    });
  }

  // ---------- start ----------
  setMode('story');
  (async () => {
    const back = await Auth.finish();
    if (back && back.error) say($('#signInMsg'), back.error, true);
    showScreen();
    if (Auth.session()) {
      loadLists();
      loadRecent();
    }
  })();
})();
