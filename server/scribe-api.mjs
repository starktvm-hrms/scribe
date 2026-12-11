// Scribe API: writes minutes of meeting with DeepSeek using Stark's shared key.
// No dependencies (Node 18+). Listens on 127.0.0.1; nginx terminates HTTPS in front of it.
//
// Settings live in $DATA_DIR/config.json (mode 600):
//   deepseekKey, model, teamHash, adminHash
// The key is never sent back to any browser.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = +(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || '/var/lib/scribe-api';
const CONFIG = path.join(DATA_DIR, 'config.json');
const ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://scribe.starkpeople.in').split(',').map((s) => s.trim());
const DEEPSEEK = process.env.DEEPSEEK_BASE || 'https://api.deepseek.com';
const MAX_TRANSCRIPT = 400_000; // characters, about 6 hours of speech
const MOM_PER_HOUR = +(process.env.MOM_PER_HOUR || 30);

// ---------- settings ----------
function load() {
  try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; }
}
function store(cfg) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = CONFIG + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG);
}
export function hash(secret) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(secret), salt, 32);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
function verify(secret, stored) {
  if (!stored || typeof secret !== 'string' || !secret) return false;
  const [, salt, h] = stored.split('$');
  const got = crypto.scryptSync(secret, Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}

// ---------- rate limits (in memory) ----------
const hits = new Map();
function limited(bucket, ip, max, windowMs) {
  const k = `${bucket}:${ip}`, now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { hits.set(k, arr); return true; }
  arr.push(now); hits.set(k, arr); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some((t) => now - t < 86_400_000)) hits.delete(k); }, 3_600_000).unref();

// ---------- DeepSeek ----------
const SYSTEM = `You write minutes of meeting (M.O.M.) from a machine transcript of a recorded meeting.
The transcript has [mm:ss] timestamps but no speaker labels, and may contain recognition errors; fix obvious mis-hearings silently from context.
Write for colleagues who missed the meeting: plain, specific, no filler. Never invent names, dates or decisions.
Reply with one JSON object only, exactly in this shape:
{"title": string, "summary": string (2-4 sentences),
 "attendees": [string] (only people named in the attendee list or clearly present),
 "discussion": [{"topic": string, "points": [string] (2-5 concise points), "time": "m:ss where the topic starts"}],
 "decisions": [string] (only what was actually agreed),
 "action_items": [{"task": string, "owner": string ("" if not clear), "due": string ("" if not clear)}],
 "open_questions": [string],
 "next_steps": string ("" if none)}
Use empty arrays or empty strings for anything the meeting did not cover.`;

async function deepseek(key, body, timeoutMs = 240_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${DEEPSEEK}${body ? '/chat/completions' : '/models'}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json };
  } finally { clearTimeout(t); }
}

const str = (v, max = 2000) => (typeof v === 'string' ? v : '').slice(0, max);
const strs = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.slice(0, 2000)) : []);
function clean(m) {
  return {
    title: str(m.title, 200), summary: str(m.summary, 4000), attendees: strs(m.attendees),
    discussion: (Array.isArray(m.discussion) ? m.discussion : []).map((d) => ({ topic: str(d?.topic, 300), points: strs(d?.points), time: str(d?.time, 12) })),
    decisions: strs(m.decisions),
    action_items: (Array.isArray(m.action_items) ? m.action_items : []).map((a) => ({ task: str(a?.task), owner: str(a?.owner, 200), due: str(a?.due, 100) })),
    open_questions: strs(m.open_questions), next_steps: str(m.next_steps, 2000),
  };
}

// ---------- HTTP ----------
function send(res, status, obj, origin) {
  const h = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', vary: 'Origin' };
  if (origin) Object.assign(h, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' });
  res.writeHead(status, h);
  res.end(JSON.stringify(obj));
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}

export const server = http.createServer(async (req, res) => {
  const origin = ORIGINS.includes(req.headers.origin) ? req.headers.origin : null;
  const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || '?';
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') return send(res, origin ? 204 : 403, {}, origin);
    if (req.headers.origin && !origin) return send(res, 403, { error: 'Origin not allowed.' }, null);

    if (req.method === 'GET' && url.pathname === '/health') {
      const c = load();
      return send(res, 200, { ok: true, keySet: !!c.deepseekKey, model: c.model || 'deepseek-chat', teamCodeSet: !!c.teamHash }, origin);
    }

    if (req.method === 'POST' && url.pathname === '/check-code') {
      if (limited('code', ip, 20, 3_600_000)) return send(res, 429, { error: 'Too many attempts. Try again in an hour.' }, origin);
      const b = await readBody(req, 4096);
      return verify(b.code, load().teamHash) ? send(res, 200, { ok: true }, origin) : send(res, 401, { error: 'Wrong team code.' }, origin);
    }

    if (req.method === 'POST' && url.pathname === '/admin') {
      if (limited('admin', ip, 10, 3_600_000)) return send(res, 429, { error: 'Too many attempts. Try again in an hour.' }, origin);
      const b = await readBody(req, 8192);
      const c = load();
      if (!verify(b.password, c.adminHash)) return send(res, 401, { error: 'Wrong admin password.' }, origin);
      const changed = [];
      if (typeof b.deepseekKey === 'string' && b.deepseekKey.trim()) {
        const key = b.deepseekKey.trim();
        const r = await deepseek(key, null, 20_000);
        if (r.status === 401 || r.status === 403) return send(res, 400, { error: 'DeepSeek rejected this API key.' }, origin);
        if (r.status !== 200) return send(res, 502, { error: `Could not check the key with DeepSeek (HTTP ${r.status}).` }, origin);
        c.deepseekKey = key; changed.push('API key');
        c.models = (r.json?.data || []).map((m) => m.id).filter(Boolean);
      }
      if (typeof b.model === 'string' && b.model.trim()) { c.model = b.model.trim(); changed.push('model'); }
      if (typeof b.teamCode === 'string' && b.teamCode.trim()) {
        if (b.teamCode.trim().length < 6) return send(res, 400, { error: 'Team code must be at least 6 characters.' }, origin);
        c.teamHash = hash(b.teamCode.trim()); changed.push('team code');
      }
      if (typeof b.newPassword === 'string' && b.newPassword) {
        if (b.newPassword.length < 10) return send(res, 400, { error: 'Admin password must be at least 10 characters.' }, origin);
        c.adminHash = hash(b.newPassword); changed.push('admin password');
      }
      if (changed.length) store(c);
      return send(res, 200, { ok: true, changed, keySet: !!c.deepseekKey, keyEnding: c.deepseekKey ? c.deepseekKey.slice(-4) : '', model: c.model || 'deepseek-chat', models: c.models || [] }, origin);
    }

    if (req.method === 'POST' && url.pathname === '/mom') {
      const b = await readBody(req, MAX_TRANSCRIPT * 4 + 8192);
      const c = load();
      if (!verify(b.code, c.teamHash)) {
        limited('code', ip, 20, 3_600_000);
        return send(res, 401, { error: 'Wrong team code.' }, origin);
      }
      if (!c.deepseekKey) return send(res, 503, { error: 'The admin has not uploaded a DeepSeek API key yet.' }, origin);
      if (limited('mom', ip, MOM_PER_HOUR, 3_600_000)) return send(res, 429, { error: 'Hourly limit reached. Try again later.' }, origin);
      const transcript = str(b.transcript, MAX_TRANSCRIPT + 1);
      if (!transcript.trim()) return send(res, 400, { error: 'The transcript is empty.' }, origin);
      if (transcript.length > MAX_TRANSCRIPT) return send(res, 413, { error: 'This transcript is too long. Split the meeting into parts.' }, origin);
      const lang = b.language === 'same' ? 'the same language the meeting was held in' : 'English';
      const user = `Meeting title: ${str(b.title, 200) || '(not given: suggest a short one)'}\nDate: ${str(b.date, 100)}\nAttendees: ${str(b.attendees, 1000) || '(not given)'}\nWrite the minutes in ${lang}. Return JSON only.\n\n<transcript>\n${transcript}\n</transcript>`;
      const r = await deepseek(c.deepseekKey, {
        model: c.model || 'deepseek-chat',
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
        response_format: { type: 'json_object' },
        max_tokens: 8192,
        stream: false,
      });
      if (r.status === 401) return send(res, 502, { error: 'DeepSeek rejected the stored API key. Ask the admin to upload a new one.' }, origin);
      if (r.status === 402) return send(res, 502, { error: 'The DeepSeek account is out of balance. Ask the admin to top it up.' }, origin);
      if (r.status === 429) return send(res, 503, { error: 'DeepSeek is busy. Try again in a minute.' }, origin);
      if (r.status !== 200) return send(res, 502, { error: `DeepSeek returned an error (HTTP ${r.status}).` }, origin);
      const choice = r.json?.choices?.[0];
      if (choice?.finish_reason === 'length') return send(res, 502, { error: 'The minutes were cut off. Try again, or split the meeting.' }, origin);
      let mom; try { mom = JSON.parse(choice?.message?.content || ''); } catch { return send(res, 502, { error: 'DeepSeek returned minutes that could not be read. Try again.' }, origin); }
      return send(res, 200, { mom: clean(mom), usage: r.json?.usage || null, model: r.json?.model || c.model }, origin);
    }

    return send(res, 404, { error: 'Not found.' }, origin);
  } catch (err) {
    if (err.name === 'AbortError') return send(res, 504, { error: 'DeepSeek took too long. Try again.' }, origin);
    console.error(new Date().toISOString(), req.method, url.pathname, err.message);
    return send(res, err.status || 500, { error: err.status ? err.message : 'Server error.' }, origin);
  }
});

// `node scribe-api.mjs hash` reads a secret from stdin and prints its hash (used by install.sh).
if (process.argv[2] === 'hash') {
  let s = ''; process.stdin.on('data', (d) => (s += d)).on('end', () => process.stdout.write(hash(s.replace(/\r?\n$/, ''))));
} else if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  server.requestTimeout = 300_000;
  server.listen(PORT, HOST, () => console.log(`scribe-api listening on ${HOST}:${PORT}, origins: ${ORIGINS.join(' ')}`));
}
