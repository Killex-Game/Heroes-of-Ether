'use strict';

const http = require('node:http');
const { randomBytes } = require('node:crypto');

const legacy = 'https://195.208.123.221';
const domain = 'https://heroesether.ru';
const cookieName = 'sferorumiya_session';
const prefix = '/_game-entry/';
const pages = new Set(['/', '/index.html', '/joker.html', '/blocked.html', '/game-paused.html']);
const lifetime = 120_000;

function target(value) {
  if (!value || !value.startsWith('/') || value.length > 4096) return '/';
  try {
    const url = new URL(value, domain);
    if (url.origin === domain && pages.has(url.pathname)) return url.pathname + url.search + url.hash;
  } catch {}
  return '/';
}

function gameCookie(request) {
  const part = (request.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='));
  const token = part?.slice(cookieName.length + 1);
  return /^[a-f0-9]{64}$/.test(token || '') ? token : null;
}

function escapeHtml(value) {
  return value.replace(/[&"<>]/g, ch => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[ch]);
}

function page(res, body, script = '', status = 200) {
  const nonce = randomBytes(18).toString('base64');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'strict-origin', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + domain + "; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'"
  });
  res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Герои Эфира</title><style nonce="' + nonce + '">html{color-scheme:dark;font:17px/1.5 system-ui,sans-serif;background:#182239;color:#fff5dd}body{max-width:32rem;margin:18vh auto;padding:1rem}a{color:#ffe09d}button{font:inherit;margin:.3rem;padding:.4rem .8rem;cursor:pointer}</style><main>' + body + '</main><script nonce="' + nonce + '">' + script + '</script></html>');
}

function transferForm(res, action, field, value, script = 'document.forms[0].submit()') {
  page(res, '<form method="post" action="' + action + '"><input type="hidden" name="' + field + '" value="' + escapeHtml(value) + '"><noscript><button>Перейти в игру</button></noscript></form>', script);
}

function redirect(res, path) {
  res.writeHead(303, { Location: domain + path, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
}

function retry(res, status) {
  page(res, '<p>Переход не завершён. Откройте игру по прежней ссылке ещё раз.</p><a href="' + legacy + '/">Повторить вход</a>', '', status);
}

async function fields(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function createServer({ now = Date.now, maxPending = 4096 } = {}) {
  const pending = new Map();
  function issue(stage, data) {
    for (const [id, entry] of pending) {
      if (entry.expires > now()) break;
      pending.delete(id);
    }
    if (pending.size >= maxPending) return null;
    const id = randomBytes(32).toString('hex');
    pending.set(id, { stage, data, expires: now() + lifetime });
    return id;
  }
  function take(stage, id) {
    const entry = pending.get(id);
    if (!entry || entry.stage !== stage) return null;
    pending.delete(id);
    return entry.expires > now() ? entry.data : null;
  }
  // One-use tickets stay on the game host. Neither proxy logs request bodies.
  const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 8_000 }, async (req, res) => {
    try {
      const host = 'https://' + req.headers.host;
      const path = req.url.split('?')[0];
      if (host === legacy && pages.has(path) && (req.method === 'GET' || req.method === 'HEAD')) {
        return transferForm(res, prefix + 'prepare', 'target', target(req.url),
          'document.forms[0].elements.target.value=location.pathname+location.search+location.hash;document.forms[0].submit()');
      }
      if (req.method !== 'POST' || !path.startsWith(prefix)) return retry(res, 404);
      const stage = path.slice(prefix.length);
      const expected = { prepare: [legacy, legacy], arrive: [domain, legacy], finish: [domain, domain], choose: [domain, domain] }[stage];
      if (!expected || expected[0] !== host || expected[1] !== req.headers.origin) return retry(res, 403);
      const body = await fields(req);
      if (!body) return retry(res, 400);
      if (stage === 'prepare') {
        const path = target(body.get('target'));
        const token = gameCookie(req);
        if (!token) return redirect(res, path);
        const id = issue('arrive', { token, path });
        if (!id) return retry(res, 503);
        return transferForm(res, domain + prefix + 'arrive', 'ticket', id);
      }
      const data = take(stage, body.get('ticket'));
      if (!data) return retry(res, 410);
      // The cross-site POST cannot see a Strict cookie. Inspect it on the
      // following same-origin request before replacing any existing profile.
      if (stage === 'arrive') {
        const id = issue('finish', data);
        if (!id) return retry(res, 503);
        return transferForm(res, prefix + 'finish', 'ticket', id);
      }
      const current = gameCookie(req);
      if (stage === 'finish' && current && current !== data.token) {
        const id = issue('choose', { ...data, current });
        if (!id) return retry(res, 503);
        return page(res, '<h2>Какой профиль открыть?</h2><p>На старом адресе и на домене открыты разные профили.</p><form method="post" action="' + prefix + 'choose"><input type="hidden" name="ticket" value="' + id + '"><button name="profile" value="current">Оставить профиль домена</button><button name="profile" value="previous">Открыть профиль со старого адреса</button></form>');
      }
      if (stage === 'choose') {
        if (body.get('profile') === 'current') return redirect(res, data.path);
        if (body.get('profile') !== 'previous' || current !== data.current) return retry(res, 409);
      }
      if (current !== data.token) res.setHeader('Set-Cookie', cookieName + '=' + data.token + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000');
      return redirect(res, data.path);
    } catch { if (!res.headersSent) retry(res, 400); else res.end(); }
  });
  // Promptly drop expired credentials even on an idle server.
  const reap = setInterval(() => {
    for (const [id, entry] of pending) {
      if (entry.expires > now()) break;
      pending.delete(id);
    }
  }, lifetime).unref();
  server.on('close', () => { clearInterval(reap); pending.clear(); });
  return server;
}
if (require.main === module) createServer().listen(3127, '127.0.0.1');
module.exports = { createServer };
