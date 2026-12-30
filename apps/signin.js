/* Sign in with GitHub, for the Upload and Edit apps (rojanshrestha.com/upload/, /edit/).
 *
 * The owner signs in on GitHub's own page (password, and the two-step code if it is
 * on) and picks his account there. GitHub sends the browser back here with a one-time
 * code; the sign-in service (functions/signin/[[path]].js, on Cloudflare) swaps it for a key that
 *   - only works on the website's repository,
 *   - only for the owner's GitHub account (anyone else is turned away), and
 *   - ends by itself after 8 hours, or at once with Sign out.
 * The key is kept for this tab only (sessionStorage): closing the tab or the app
 * signs out too. PKCE, and a state signed by the service that carries this tab's own
 * random nonce, make sure a sign-in that comes back is the one that started here.
 */
(() => {
  'use strict';
  const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
  // the service runs on Cloudflare (functions/signin/): beside the apps on the Cloudflare
  // site, and from there for a copy of the apps served anywhere else
  const SERVICE = LOCAL ? location.origin + '/_test/signin'
    : location.hostname.endsWith('.pages.dev') ? location.origin + '/signin'
      : 'https://rojanshrestha.pages.dev/signin';
  const KEY = 'rs-session';
  const PENDING = 'rs-signin';
  const app = location.pathname.startsWith('/upload') ? '/upload/' : '/edit/';
  const redirectUri = location.origin + app;

  const read = (k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const write = (k, v) => {
    try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
  };
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
  const challengeOf = async (verifier) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));

  // the long-lived key of the first version of the apps is not kept any more
  try { localStorage.removeItem('rs-upload'); } catch (e) { /* nothing stored */ }

  const RSAuth = {
    service: SERVICE,
    session() {
      const s = read(KEY);
      return s && s.token && s.expires > Date.now() + 30e3 ? s : null;
    },
    token() { const s = RSAuth.session(); return s ? s.token : ''; },
    login() { const s = RSAuth.session(); return s ? s.login : ''; },
    until() {
      const s = RSAuth.session();
      return s ? new Date(s.expires).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
    },

    // off to GitHub; comes back to this app (the screen in `hash` opens again)
    async signIn(hash = location.hash) {
      const nonce = random(24);
      const verifier = random(48);
      write(PENDING, { nonce, verifier, hash: hash || '', at: Date.now() });
      const q = new URLSearchParams({ redirect_uri: redirectUri, nonce, code_challenge: await challengeOf(verifier) });
      location.assign(`${SERVICE}/login?${q}`);
    },

    // back from GitHub (?code=…&state=… or ?error=…): null when this isn't a return
    async finish() {
      const q = new URLSearchParams(location.search);
      if (!q.has('code') && !q.has('error')) return null;
      const pending = read(PENDING);
      write(PENDING, null);
      history.replaceState(null, '', app + ((pending && pending.hash) || ''));
      if (q.has('error')) {
        return { error: q.get('error') === 'access_denied' ? 'The sign-in was cancelled on GitHub.' : 'GitHub didn’t finish the sign-in. Press Sign in again.' };
      }
      const state = q.get('state') || '';
      if (!pending || !state.startsWith(pending.nonce + '.') || Date.now() - pending.at > 15 * 60e3) {
        return { error: 'That sign-in didn’t start on this page, or took too long. Press Sign in again.' };
      }
      try {
        const r = await fetch(`${SERVICE}/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: q.get('code'), code_verifier: pending.verifier, redirect_uri: redirectUri, state }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.access_token) return { error: j.message || 'The sign-in didn’t work. Press Sign in again.' };
        if (!write(KEY, { token: j.access_token, login: j.login, expires: Date.now() + Number(j.expires_in) * 1000 })) {
          return { error: 'This browser blocks the storage the app needs (private browsing?). Use a normal window.' };
        }
        return { ok: true, login: j.login };
      } catch (e) {
        return { error: 'No connection to the sign-in service. Check the internet connection and try again.' };
      }
    },

    // the key stops working at GitHub straight away
    async signOut() {
      const s = read(KEY);
      write(KEY, null);
      if (!s || !s.token) return;
      try {
        await fetch(`${SERVICE}/logout`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: s.token }), keepalive: true,
        });
      } catch (e) { /* it ends by itself within 8 hours anyway */ }
    },
  };
  window.RSAuth = RSAuth;
})();
