/* Upload app for rojanshrestha.com
 *
 * Saves photos straight into the website's GitHub repository, in the same
 * folders the upload system already reads (stories/, singles/, tearsheet/).
 * The "Publish new stories and photos" GitHub Action then shrinks them, adds
 * them to the site and rebuilds the pages, and GitHub Pages publishes it.
 *
 * There is no server: the browser talks to GitHub's API with a key the owner
 * makes once on each device (a fine-grained token with Contents: read and
 * write on this one repository). The key is kept in this device's browser
 * storage only.
 */
(() => {
  'use strict';

  const DEFAULT_REPO = 'rojansthaaa/rojan-shrestha-portfolio';
  const BRANCH = 'main';
  const WORKFLOW = 'publish.yml';
  const SITE = 'https://rojanshrestha.com';
  const API = 'https://api.github.com';
  // photos are made smaller on the device before they are sent, so uploads are
  // quick and the repository stays small; GitHub then makes the website's own
  // 1600px copies from these
  const SIZES = { photo: { side: 2400, quality: 0.9 }, tearsheet: { side: 3200, quality: 0.92 } };
  const SEND_AS_IS = 6 * 1024 * 1024;   // a JPG or PNG already this small (and no wider than above) is sent untouched
  const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new'
    + '?name=Website+upload+app&description=Upload+app+for+rojanshrestha.com'
    + '&target_name=rojansthaaa&expires_in=365&contents=write';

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

  // ---------- settings, kept on this device only ----------
  const store = {
    read() { try { return JSON.parse(localStorage.getItem('rs-upload') || '{}'); } catch (e) { return {}; } },
    write(v) { try { localStorage.setItem('rs-upload', JSON.stringify(v)); return true; } catch (e) { return false; } },
    clear() { try { localStorage.removeItem('rs-upload'); } catch (e) { /* nothing stored */ } },
  };
  const settings = Object.assign({ repo: DEFAULT_REPO, token: '' }, store.read());
  const repoPath = (rest = '') => `/repos/${settings.repo}${rest}`;
  const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

  // ---------- GitHub ----------
  async function gh(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (settings.token) headers.Authorization = 'Bearer ' + settings.token;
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
    const on = !!settings.token;
    $('#connect').hidden = on;
    $('#app').hidden = !on || settingsOpen;
    $('#settings').hidden = !on || !settingsOpen;
    $('#settingsBtn').hidden = !on || settingsOpen;
    $('#recent').hidden = !on;
    $('#repoLink').textContent = 'github.com/' + settings.repo;
    $('#repoLink').href = 'https://github.com/' + settings.repo;
  }

  // ---------- connect ----------
  $('#tokenLink').href = TOKEN_PAGE;
  $('#connectBtn').addEventListener('click', async () => {
    const key = $('#tokenInput').value.trim();
    const msg = $('#connectMsg');
    if (!key) { say(msg, 'Paste the key from GitHub first.', true); return; }
    say(msg, 'Checking the key with GitHub…');
    $('#connectBtn').disabled = true;
    const before = settings.token;
    settings.token = key;
    try {
      await gh(repoPath());
      // a tiny test write that changes nothing on the website: proves the key may save files
      await gh(repoPath('/git/blobs'), { method: 'POST', body: { content: 'upload app check', encoding: 'utf-8' } });
    } catch (e) {
      settings.token = before;
      $('#connectBtn').disabled = false;
      if (e.status === 401) say(msg, 'GitHub didn’t accept this key. Copy it again and paste it here.', true);
      else if (e.status === 403 || e.status === 404) say(msg, 'This key can’t save to the website. Give it Contents: Read and write for rojan-shrestha-portfolio, then try again.', true);
      else say(msg, e.message, true);
      return;
    }
    $('#connectBtn').disabled = false;
    $('#tokenInput').value = '';
    say(msg, store.write(settings) ? '' : 'Connected for now. This browser can’t remember the key, so paste it again next time.');
    showScreen();
    loadLists();
    loadRecent();
  });

  $('#settingsBtn').addEventListener('click', () => { settingsOpen = true; showScreen(); });
  $('#closeSettings').addEventListener('click', () => { settingsOpen = false; showScreen(); });
  $('#disconnectBtn').addEventListener('click', () => {
    if (state.busy) return;
    if (!confirm('Disconnect this device? You’ll need a key from GitHub to connect it again.')) return;
    settings.token = '';
    store.clear();
    settingsOpen = false;
    showScreen();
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
    if (!state.busy && settings.token && !$('#app').hidden && e.dataTransfer) addFiles(e.dataTransfer.files);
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

  // the file that is sent: the original when it is already small, otherwise a smaller JPG
  async function prepare(it, size) {
    const ext = ((/\.([a-z0-9]+)$/i.exec(it.file.name) || [])[1] || '').toLowerCase();
    const plain = (ext === 'jpg' || ext === 'jpeg' || ext === 'png') && /^image\/(jpeg|png)$/.test(it.file.type || '');
    if (plain && it.file.size <= SEND_AS_IS && Math.max(it.w, it.h) <= size.side) {
      return { blob: it.file, ext: ext === 'jpeg' ? 'jpg' : ext };
    }
    const img = await loadImage(it.url);
    const canvas = drawScaled(img, size.side);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`Couldn’t prepare ${it.file.name}.`))), 'image/jpeg', size.quality));
    canvas.width = canvas.height = 0;        // hand the memory back straight away (phones)
    return { blob, ext: 'jpg' };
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
    let link = null;
    let failure = null;
    try {
      const plan = await makePlan();
      const total = plan.files.length;
      stages.set('send', 'active', `0 of ${total}`);
      const sent = await sendPhotos(plan, (k) => stages.set('send', 'active', `${k} of ${total}`));
      stages.set('send', 'done', `${count(total, plan.kind === 'tearsheet' ? 'screenshot' : 'photo')} sent`);
      stages.set('save', 'active');
      const sha = await saveCommit(plan, sent);
      state.saved = true;
      stages.set('save', 'done', 'Saved on GitHub. You can close the app now; GitHub does the rest.');
      link = await follow(sha, plan, stages);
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
      if (link) loadLists();
    }
  }

  async function makePlan() {
    const head = await headSha();
    const m = state.mode;
    const items = state.items.slice();
    const plan = { kind: MODES[m].kind, files: [], texts: async () => [], message: '', expect: null, done: '' };
    const captions = () => {
      const lines = items.filter((it) => oneLine(it.caption)).map((it) => `${it.stem}: ${oneLine(it.caption)}`);
      return lines.length ? lines.join('\n') + '\n' : '';
    };

    if (m === 'story') {
      const cat = document.querySelector('input[name="cat"]:checked').value;
      const title = oneLine($('#storyTitle').value);
      const taken = new Set((await listDir(`stories/${cat}`, head)).map((e) => e.name.toLowerCase()));
      const base = folderName(title);
      let name = base;
      for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base} ${k}`;
      const dir = `stories/${cat}/${name}/`;
      updateLabels();
      items.forEach((it) => plan.files.push({ it, dir, stem: it.stem }));
      const layout = $('#storyLayout').value;
      const text = $('#storyText').value.replace(/\r\n?/g, '\n').trim();
      const storyTxt = `Title: ${title}\n${layout ? `Layout: ${layout}\n` : ''}Description:\n${text}\n`;
      const caps = captions();
      plan.texts = async () => [{ path: dir + 'story.txt', content: storyTxt }]
        .concat(caps ? [{ path: dir + 'captions.txt', content: caps }] : []);
      plan.message = `Upload: new story “${title}” (${count(items.length, 'photo')})`;
      const key = `${cat}/${name}`;
      plan.expect = { file: 'stories.json', check: (list) => { const r = list.find((s) => s.folder === key); return r && flat(r.images).length ? '/' + r.slug : null; } };
      plan.done = 'Open the story';
    } else if (m === 'add') {
      const rec = state.target;
      const dir = `stories/${rec.folder}/`;
      const [inFolder, storiesNow] = await Promise.all([listDir(`stories/${rec.folder}`, head), readJson('content/stories.json', head)]);
      if (!inFolder.length) throw new Error('This story’s folder isn’t on GitHub any more, so photos can’t be added to it.');
      const now = (storiesNow || []).find((s) => s.folder === rec.folder) || rec;
      // number on from the photos already in the story, and any still waiting in its folder
      state.startNumber = nextNumber(Object.values(now.stems || {}).concat(inFolder.map((e) => e.name.replace(/\.[^.]+$/, ''))));
      updateLabels();
      items.forEach((it) => plan.files.push({ it, dir, stem: it.stem }));
      const before = flat(now.images).length;
      const caps = captions();
      plan.texts = async (ref) => {
        if (!caps) return [];
        const old = await readFile(dir + 'captions.txt', ref);
        return [{ path: dir + 'captions.txt', content: (old ? old.replace(/\s*$/, '\n') : '') + caps }];
      };
      plan.message = `Upload: ${count(items.length, 'photo')} added to “${rec.title}”`;
      plan.expect = { file: 'stories.json', check: (list) => { const r = list.find((s) => s.folder === rec.folder); return r && flat(r.images).length > before ? '/' + r.slug : null; } };
      plan.done = 'Open the story';
    } else {
      const inbox = m;                                   // singles/ or tearsheet/
      const taken = new Set((await listDir(inbox, head)).map((e) => e.name.replace(/\.[^.]+$/, '').toLowerCase()));
      const before = ((await readJson(`content/${m}.json`, head)) || []).length;
      const texts = [];
      items.forEach((it, i) => {
        // numbered when there are several, so they keep this order on the website
        const base = (items.length > 1 ? pad(i + 1) + '-' : '') + fileStem(it.file.name);
        let stem = base;
        for (let k = 2; taken.has(stem.toLowerCase()); k++) stem = `${base}-${k}`;
        taken.add(stem.toLowerCase());
        plan.files.push({ it, dir: inbox + '/', stem });
        const lines = m === 'singles'
          ? [['Title', it.title], ['Alt', it.alt]]
          : [['Publication', it.publication], ['Title', it.title], ['Date', it.date], ['Link', it.link], ['Alt', it.alt],
            ['Website', isNewOutlet(it.publication) ? it.website : '']];
        const body = lines.filter(([, v]) => oneLine(v)).map(([k, v]) => `${k}: ${oneLine(v)}`).join('\n');
        if (body) texts.push({ path: `${inbox}/${stem}.txt`, content: body + '\n' });
      });
      plan.texts = async () => texts;
      if (m === 'singles') {
        plan.message = `Upload: ${count(items.length, 'single photograph')}`;
      } else {
        const pubs = Array.from(new Set(items.map((it) => oneLine(it.publication)).filter(Boolean)));
        plan.message = `Upload: ${count(items.length, 'tearsheet')}${pubs.length ? ` (${pubs.join(', ')})` : ''}`;
      }
      plan.expect = { file: `${m}.json`, check: (list) => (list.length >= before + items.length ? `/work/${m}` : null) };
      plan.done = m === 'singles' ? 'Open Singles' : 'Open Tearsheet';
    }
    return plan;
  }

  // each photo becomes a file in the repository (a "blob"), two at a time
  async function sendPhotos(plan, progress) {
    const out = new Array(plan.files.length);
    const size = SIZES[plan.kind];
    let next = 0;
    let done = 0;
    async function worker() {
      while (next < plan.files.length) {
        const i = next++;
        const f = plan.files[i];
        await f.it.ready;
        const { blob, ext } = await prepare(f.it, size);
        const content = await toBase64(blob);
        const res = await gh(repoPath('/git/blobs'), { method: 'POST', body: { content, encoding: 'base64' } });
        out[i] = { path: f.dir + f.stem + '.' + ext, sha: res.sha };
        progress(++done);
      }
    }
    await Promise.all([worker(), worker()]);
    return out;
  }

  // one commit with every file; if the website changed meanwhile, build it again on top
  async function saveCommit(plan, sent) {
    for (let attempt = 1; ; attempt++) {
      const head = await headSha();
      const base = await gh(repoPath(`/git/commits/${head}`));
      const texts = await plan.texts(head);
      const tree = await gh(repoPath('/git/trees'), {
        method: 'POST',
        body: {
          base_tree: base.tree.sha,
          tree: sent.map((s) => ({ path: s.path, mode: '100644', type: 'blob', sha: s.sha }))
            .concat(texts.map((t) => ({ path: t.path, mode: '100644', type: 'blob', content: t.content }))),
        },
      });
      const commit = await gh(repoPath('/git/commits'), { method: 'POST', body: { message: plan.message, tree: tree.sha, parents: [head] } });
      try {
        await gh(repoPath(`/git/refs/heads/${BRANCH}`), { method: 'PATCH', body: { sha: commit.sha, force: false } });
        return commit.sha;
      } catch (e) {
        if (e.status === 422 && attempt < 6) { await sleep(2000 * attempt); continue; }
        throw e;
      }
    }
  }

  // watch GitHub's publish run, then the website itself
  async function follow(sha, plan, stages) {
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
      'Process uploads': 'Shrinking the photos…',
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
        if (broke) throw withLink(`GitHub stopped at “${broke.name}”, so the website didn’t change.`, run.html_url);
        const save = steps.find((s) => s.name === 'Save and publish');
        if (save && save.status === 'completed') break;
        if (r && r.status === 'completed') {
          if (r.conclusion !== 'success') throw withLink('GitHub couldn’t finish, so the website didn’t change.', run.html_url);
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
      const list = await siteJson(plan.expect.file);
      const path = Array.isArray(list) && plan.expect.check(list);
      if (path) { stages.set('live', 'done', ''); return SITE + path; }
      await sleep(6000);
    }
    throw withLink('The website hasn’t changed yet. It may still be on its way, so look again in a few minutes.', run && run.html_url);
  }
  const withLink = (message, url) => Object.assign(new Error(message), { url });

  function showStages() {
    $('#progress').hidden = false;
    $('#result').textContent = '';
    $('#againBtn').hidden = true;
    const ol = $('#stages');
    ol.textContent = '';
    const rows = {};
    [['send', 'Sending to GitHub'], ['save', 'Saving'], ['build', 'Shrinking the photos and rebuilding the pages'], ['live', 'Live on the website']]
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
    if (e.status === 401) text = 'GitHub no longer accepts this device’s key (it may have expired). Open Settings, disconnect, and connect again with a new key.';
    else if (e.status === 403 || e.status === 404) text = 'This key can’t save to the website. It needs Contents: Read and write for rojan-shrestha-portfolio.';
    p.textContent = text + (state.saved ? '' : ' Nothing was changed; your photos are still here, so you can press Publish again.');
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
    const d = await gh(repoPath(`/actions/workflows/${WORKFLOW}/runs?per_page=6`)).catch(() => null);
    const ol = $('#recentList');
    if (!d || !d.workflow_runs) return;
    ol.textContent = '';
    d.workflow_runs.forEach((r) => {
      const li = el('li');
      const a = el('a', null, r.display_title || 'Publish');
      a.href = r.html_url;
      a.target = '_blank';
      a.rel = 'noopener';
      const status = r.status !== 'completed' ? 'Working…' : r.conclusion === 'success' ? 'Published' : 'Didn’t finish';
      li.append(a, el('span', 'st', `${status} · ${ago(r.created_at)}`));
      ol.appendChild(li);
    });
  }

  // ---------- start ----------
  setMode('story');
  showScreen();
  if (settings.token) {
    loadLists();
    loadRecent();
  }
})();
