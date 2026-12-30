/* Sign-in for the website's Upload and Edit apps.
 *
 * Runs on Cloudflare, as a Pages Function of the project rojan-shrestha-portfolio:
 * the deploy copies this file to functions/signin/[[path]].js, so it answers at
 * https://rojan-shrestha-portfolio.pages.dev/signin/… (and at rojanshrestha.com/signin/…
 * once the domain is served by Cloudflare).
 *
 * The apps sign in with GitHub. The owner logs in on GitHub's own page (password and
 * two-step code) and confirms the account there every time; GitHub sends the browser
 * back with a one-time code, and this swaps it for a user access token. The swap needs
 * the GitHub App's client secret, which must never be in a web page, so it happens here.
 *
 * A token is only handed out
 *   - for the GitHub account in OWNER (anyone else is refused, and the token GitHub
 *     gave them is cancelled straight away);
 *   - to the website's own apps (ORIGINS, at /edit/ and /upload/);
 *   - for a sign-in that started at /signin/login: its state is signed here and bound
 *     to the PKCE challenge, so a script elsewhere can't skip GitHub's confirmation
 *     and swap a code of its own;
 *   - if the token expires (GitHub ends it after 8 hours). The refresh token is never
 *     passed on.
 * Nothing is stored: no database, and tokens are never logged.
 *
 *   GET  /signin/login   ->  GitHub's sign-in page
 *   POST /signin/token   ->  { access_token, expires_in, login }
 *   POST /signin/logout  ->  cancels a token at GitHub
 *
 * Needs, in the Cloudflare project's Settings → Variables and Secrets:
 *   CLIENT_SECRET  (type Secret) the GitHub App's client secret.
 * CLIENT_ID below is public (it is part of GitHub's sign-in address).
 */
const CLIENT_ID = '';
const OWNER = 'rojansthaaa';
const ORIGINS = ['https://rojanshrestha.com', 'https://rojan-shrestha-portfolio.pages.dev'];
const APP_PATHS = ['/edit/', '/upload/'];
const MAX_SECONDS = 8 * 60 * 60;
const STATE_MINUTES = 15;
const UA = 'rojanshrestha.com sign-in';

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const clientId = (env) => env.CLIENT_ID || CLIENT_ID;
const ready = (env) => !!(clientId(env) && env.CLIENT_SECRET);

function redirectOk(value) {
  try {
    const u = new URL(value);
    return ORIGINS.includes(u.origin) && APP_PATHS.includes(u.pathname) && !u.search && !u.hash && !u.username && !u.password;
  } catch (e) {
    return false;
  }
}

// the state GitHub carries there and back: nonce.time.signature, signed with a key
// made from the client secret and bound to the app's address and PKCE challenge
async function signature(env, nonce, time, challenge, redirect) {
  const key = await crypto.subtle.importKey('raw', enc.encode('state|' + env.CLIENT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode([nonce, time, challenge, redirect].join('|'))));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function stateOk(env, state, verifier, redirect) {
  const m = /^([A-Za-z0-9_-]{22,64})\.(\d{10,13})\.([A-Za-z0-9_-]{43})$/.exec(state || '');
  if (!m) return false;
  const age = Date.now() - Number(m[2]);
  if (age < -60e3 || age > STATE_MINUTES * 60e3) return false;
  const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
  return same(m[3], await signature(env, m[1], m[2], challenge, redirect));
}

function cors(origin) {
  const h = { Vary: 'Origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (ORIGINS.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}
const json = (data, status, headers) => new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
const text = (body, status) => new Response(body, {
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' },
});

async function revoke(env, token) {
  try {
    await fetch(`https://api.github.com/applications/${clientId(env)}/token`, {
      method: 'DELETE',
      headers: {
        Authorization: 'Basic ' + btoa(`${clientId(env)}:${env.CLIENT_SECRET}`),
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': UA,
      },
      body: JSON.stringify({ access_token: token }),
    });
  } catch (e) { /* it runs out by itself anyway */ }
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/signin/, '').replace(/\/$/, '') || '/';
  const origin = request.headers.get('Origin') || '';
  const headers = cors(origin);
  const fromApp = ORIGINS.includes(origin);

  if (request.method === 'OPTIONS') return new Response(null, { status: fromApp ? 204 : 403, headers });

  // 1. off to GitHub's sign-in page
  if (request.method === 'GET' && path === '/login') {
    const redirect = url.searchParams.get('redirect_uri') || '';
    const nonce = url.searchParams.get('nonce') || '';
    const challenge = url.searchParams.get('code_challenge') || '';
    if (!redirectOk(redirect) || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      return text('This sign-in link is not valid. Go back to the app and press Sign in again.', 400);
    }
    if (!ready(env)) return text('Sign-in is not set up yet.', 503);
    const time = String(Date.now());
    const gh = new URL('https://github.com/login/oauth/authorize');
    gh.search = new URLSearchParams({
      client_id: clientId(env),
      redirect_uri: redirect,
      state: `${nonce}.${time}.${await signature(env, nonce, time, challenge, redirect)}`,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      // GitHub asks which account, every time: no sign-in happens without a click there
      prompt: 'select_account',
      allow_signup: 'false',
    }).toString();
    return new Response(null, { status: 302, headers: { Location: gh.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }

  // 2. the one-time code from GitHub, swapped for a token
  if (request.method === 'POST' && path === '/token') {
    if (!fromApp) return json({ error: 'origin' }, 403, headers);
    if (!ready(env)) return json({ error: 'not_set_up', message: 'Sign-in is not set up yet.' }, 503, headers);
    const body = await request.json().catch(() => ({}));
    const str = (k) => (typeof body[k] === 'string' ? body[k] : '');
    const code = str('code');
    const verifier = str('code_verifier');
    const redirect = str('redirect_uri');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
        || !redirectOk(redirect) || new URL(redirect).origin !== origin) {
      return json({ error: 'bad_request', message: 'The sign-in didn’t come back complete. Press Sign in again.' }, 400, headers);
    }
    if (!(await stateOk(env, str('state'), verifier, redirect))) {
      return json({ error: 'bad_state', message: 'That sign-in didn’t start in this app, or took longer than 15 minutes. Press Sign in again.' }, 400, headers);
    }
    let t;
    try {
      const r = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': UA },
        body: JSON.stringify({ client_id: clientId(env), client_secret: env.CLIENT_SECRET, code, redirect_uri: redirect, code_verifier: verifier }),
      });
      t = await r.json();
    } catch (e) {
      return json({ error: 'github', message: 'GitHub didn’t answer. Try again in a moment.' }, 502, headers);
    }
    if (!t || !t.access_token) {
      const used = t && t.error === 'bad_verification_code';
      return json({
        error: (t && t.error) || 'github',
        message: used ? 'That sign-in was already used or has run out. Press Sign in again.' : 'GitHub didn’t accept the sign-in. Press Sign in again.',
      }, 400, headers);
    }
    // a token that never runs out is not handed to a browser
    if (!Number(t.expires_in)) {
      await revoke(env, t.access_token);
      return json({ error: 'no_expiry', message: 'The GitHub App must have “Expire user authorization tokens” turned on.' }, 500, headers);
    }
    let user = {};
    try {
      const u = await fetch('https://api.github.com/user', { headers: { Authorization: 'Bearer ' + t.access_token, Accept: 'application/vnd.github+json', 'User-Agent': UA } });
      user = u.ok ? await u.json() : {};
    } catch (e) { /* treated as not allowed below */ }
    if (String(user.login || '').toLowerCase() !== OWNER.toLowerCase()) {
      await revoke(env, t.access_token);
      return json({ error: 'not_allowed', message: `The GitHub account ${user.login || 'you used'} can’t change this website.` }, 403, headers);
    }
    return json({ access_token: t.access_token, expires_in: Math.min(Number(t.expires_in), MAX_SECONDS), login: user.login }, 200, headers);
  }

  // 3. sign out: the token stops working at GitHub
  if (request.method === 'POST' && path === '/logout') {
    if (!fromApp) return json({ error: 'origin' }, 403, headers);
    const body = await request.json().catch(() => ({}));
    if (ready(env) && typeof body.access_token === 'string' && body.access_token.length < 300) await revoke(env, body.access_token);
    return new Response(null, { status: 204, headers });
  }

  if (request.method === 'GET' && path === '/') return text(ready(env) ? 'Sign-in for rojanshrestha.com is ready.' : 'Sign-in is not set up yet.', 200);
  return text('Not found.', 404);
}

// Cloudflare Pages Function
export const onRequest = ({ request, env }) => handle(request, env);
