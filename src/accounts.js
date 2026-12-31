// Accounts and personal libraries, shared by the Durable Object (production) and the local test server.
// `store` offers async get(key), put(key, value), delete(key), list(prefix) -> Map.
//
// Keys:
//   user:<username>          { uid, salt, hash, rsalt, rhash, playerKey, created, fails, lockUntil }
//   sess:<sha256(token)>     { uid, username, created, seen }
//   lib:<uid>:<id>           a saved character, token or spell
//   limg:<id>                { uid, type, parts }      +  limgp:<id>:<n>  Uint8Array chunk
//
// Passwords and recovery codes are stored only as salted PBKDF2 hashes; session tokens only as SHA-256 hashes.

import { cleanDraw } from "./room.js";

const USER_RE = /^[a-z0-9_.-]{3,20}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_KEY = /^[0-9a-f]{32,64}$/;
const KINDS = new Set(["character", "token", "spell", "object", "build"]);
const MAX_BUILD = 250000; // a saved piece of map
const MAX_ITEMS = 300, MAX_ITEM = 40000; // a character with its full sheet
const MAX_IMGS = 200, MAX_IMG = 3 * 1024 * 1024, CHUNK = 1024 * 1024;
const ITER = 100000; // PBKDF2 rounds (the most Cloudflare Workers allow)

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const rand = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); };
const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n);
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
async function pbkdf2(secret, salt) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: ITER }, k, 256));
}
function same(a, b) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
function recoveryCode() { // 16 letters/digits in 4 groups, easy to copy by hand (no 0/O/1/I)
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", a = new Uint8Array(16); crypto.getRandomValues(a);
  return [...a].map((b) => A[b % A.length]).join("").match(/.{4}/g).join("-");
}
const normCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const ok = (body) => ({ status: 200, body });
const err = (status, error) => ({ status, body: { error } });
const pub = (u, username) => ({ username, playerKey: u.playerKey });

async function newSession(store, uid, username) {
  const token = rand(32);
  await store.put("sess:" + (await sha256(token)), { uid, username, created: Date.now(), seen: Date.now() });
  return token;
}
async function session(store, token) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return null;
  return (await store.get("sess:" + (await sha256(token)))) || null;
}
async function checkPassword(store, username, u, password) {
  const now = Date.now();
  if (u.lockUntil && u.lockUntil > now) return "Too many wrong tries. Wait 15 minutes and try again.";
  if (!same(await pbkdf2(password, u.salt), u.hash)) {
    u.fails = (u.fails || 0) + 1;
    if (u.fails >= 8) { u.lockUntil = now + 15 * 60 * 1000; u.fails = 0; }
    await store.put("user:" + username, u);
    return "Wrong username or password.";
  }
  if (u.fails || u.lockUntil) { u.fails = 0; u.lockUntil = 0; await store.put("user:" + username, u); }
  return null;
}
function cleanBuild(d) { // a saved area: only real drawings and painted elements, nothing else
  const size = (v) => Math.max(1, Math.min(2000, Math.round(Number(v)) || 1));
  const draws = (Array.isArray(d.draws) ? d.draws : []).slice(0, 1500).map((x) => cleanDraw(x, null)).filter(Boolean).map(({ by, at, ...o }) => o);
  const env = (Array.isArray(d.env) ? d.env : []).slice(0, 20).filter((e) => Array.isArray(e) && /^[a-z]{2,16}$/.test(e[0]) && Array.isArray(e[1])).map(([t, r]) => [t, r.map(Number).filter(Number.isInteger)]);
  const out = { name: clean(d.name, 40) || "Saved area", w: size(d.w), h: size(d.h), draws, env };
  return (draws.length || env.length) && JSON.stringify(out).length <= MAX_BUILD ? out : null;
}
function cleanItem(kind, d) { // keep library items tidy and small
  if (!isObj(d)) return null;
  if (kind === "build") return cleanBuild(d);
  const out = JSON.parse(JSON.stringify(d));
  out.name = clean(out.name, 40) || (kind === "spell" ? "Spell" : kind === "object" ? "Object" : "Token");
  if (typeof out.notes === "string") out.notes = clean(out.notes, 2000);
  if (typeof out.desc === "string") out.desc = clean(out.desc, 2000);
  return JSON.stringify(out).length <= MAX_ITEM ? out : null;
}

// req: { path, method, token, body } -> { status, body } (body may be { bytes, type } for images)
const TABLE_RE = /^[a-z0-9-]{3,40}$/; const MAX_TABLES = 50;

export async function handleAccount(store, req) {
  const { path, method } = req;
  const b = isObj(req.body) ? req.body : {};

  // ---- public: library pictures (ids are long and random) ----
  const im = /^\/api\/lib\/img\/([A-Za-z0-9]{16,64})$/.exec(path);
  if (im && method === "GET") {
    const meta = await store.get("limg:" + im[1]); if (!meta) return err(404, "Not found");
    const parts = []; for (let i = 0; i < meta.parts; i++) parts.push(new Uint8Array(await store.get(`limgp:${im[1]}:${i}`)));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.byteLength; }
    return { status: 200, image: { type: meta.type, bytes: out } };
  }

  if (path === "/api/auth/signup" && method === "POST") {
    const username = clean(b.username, 40).toLowerCase(), password = String(b.password || "");
    if (!USER_RE.test(username)) return err(400, "Usernames are 3–20 characters: letters, numbers, dots, dashes or underscores.");
    if (password.length < 8 || password.length > 200) return err(400, "Passwords need at least 8 characters.");
    if (await store.get("user:" + username)) return err(409, "That username is taken.");
    const uid = rand(12), salt = rand(16), rsalt = rand(16), code = recoveryCode();
    const u = { uid, salt, hash: await pbkdf2(password, salt), rsalt, rhash: await pbkdf2(normCode(code), rsalt),
      playerKey: HEX_KEY.test(b.playerKey || "") ? b.playerKey : rand(20), created: Date.now(), fails: 0, lockUntil: 0 };
    await store.put("user:" + username, u);
    return ok({ ...pub(u, username), token: await newSession(store, uid, username), recoveryCode: code });
  }

  if (path === "/api/auth/login" && method === "POST") {
    const username = clean(b.username, 40).toLowerCase(), u = USER_RE.test(username) && (await store.get("user:" + username));
    if (!u) { await pbkdf2(String(b.password || ""), "x"); return err(401, "Wrong username or password."); } // same timing as a real check
    const bad = await checkPassword(store, username, u, String(b.password || "")); if (bad) return err(401, bad);
    return ok({ ...pub(u, username), token: await newSession(store, u.uid, username) });
  }

  if (path === "/api/auth/recover" && method === "POST") { // forgot password: recovery code sets a new one
    const username = clean(b.username, 40).toLowerCase(), u = USER_RE.test(username) && (await store.get("user:" + username));
    const password = String(b.password || "");
    if (password.length < 8 || password.length > 200) return err(400, "Passwords need at least 8 characters.");
    // Recovery has its own try counter, so a password lockout never blocks it.
    if (!u || (u.rlockUntil && u.rlockUntil > Date.now())) { await pbkdf2("x", "x"); return err(401, u ? "Too many wrong tries. Wait 15 minutes and try again." : "That username and recovery code don’t match."); }
    if (!same(await pbkdf2(normCode(b.recoveryCode), u.rsalt), u.rhash)) {
      u.rfails = (u.rfails || 0) + 1; if (u.rfails >= 8) { u.rlockUntil = Date.now() + 15 * 60 * 1000; u.rfails = 0; }
      await store.put("user:" + username, u); return err(401, "That username and recovery code don’t match.");
    }
    u.rfails = 0; u.rlockUntil = 0;
    const code = recoveryCode();
    u.salt = rand(16); u.hash = await pbkdf2(password, u.salt); u.rsalt = rand(16); u.rhash = await pbkdf2(normCode(code), u.rsalt); u.fails = 0; u.lockUntil = 0;
    await store.put("user:" + username, u);
    for (const [k, s] of await store.list("sess:")) if (s.uid === u.uid) await store.delete(k); // sign out everywhere
    return ok({ ...pub(u, username), token: await newSession(store, u.uid, username), recoveryCode: code });
  }

  // ---- everything below needs to be signed in ----
  const s = await session(store, req.token);
  if (!s) return err(401, "Please sign in again.");
  const u = await store.get("user:" + s.username);
  if (!u || u.uid !== s.uid) return err(401, "Please sign in again.");
  if (Date.now() - (s.seen || 0) > 3600e3) { s.seen = Date.now(); await store.put("sess:" + (await sha256(req.token)), s); }

  if (path === "/api/auth/me" && method === "GET") return ok(pub(u, s.username));
  if (path === "/api/auth/logout" && method === "POST") { await store.delete("sess:" + (await sha256(req.token))); return ok({ ok: true }); }

  if (path === "/api/auth/password" && method === "POST") {
    const bad = await checkPassword(store, s.username, u, String(b.oldPassword || "")); if (bad) return err(401, bad === "Wrong username or password." ? "Your current password isn’t right." : bad);
    const np = String(b.newPassword || ""); if (np.length < 8 || np.length > 200) return err(400, "Passwords need at least 8 characters.");
    u.salt = rand(16); u.hash = await pbkdf2(np, u.salt); await store.put("user:" + s.username, u);
    return ok({ ok: true });
  }
  if (path === "/api/auth/username" && method === "POST") { // change your username; password, library and sign-ins all stay
    const bad = await checkPassword(store, s.username, u, String(b.password || "")); if (bad) return err(401, bad === "Wrong username or password." ? "Your password isn’t right." : bad);
    const nu = clean(b.username, 40).toLowerCase();
    if (!USER_RE.test(nu)) return err(400, "Usernames are 3–20 letters, numbers, dots, dashes or underscores.");
    if (nu === s.username) return ok(pub(u, nu));
    if (await store.get("user:" + nu)) return err(409, "That username is taken.");
    await store.put("user:" + nu, u); await store.delete("user:" + s.username);
    for (const [k, x] of await store.list("sess:")) if (x.uid === u.uid) { x.username = nu; await store.put(k, x); }
    return ok(pub(u, nu));
  }
  if (path === "/api/auth/recovery-code" && method === "POST") { // make a new recovery code (old one stops working)
    const bad = await checkPassword(store, s.username, u, String(b.password || "")); if (bad) return err(401, bad === "Wrong username or password." ? "Your password isn’t right." : bad);
    const code = recoveryCode(); u.rsalt = rand(16); u.rhash = await pbkdf2(normCode(code), u.rsalt); await store.put("user:" + s.username, u);
    return ok({ recoveryCode: code });
  }
  if (path === "/api/auth/delete" && method === "POST") {
    const bad = await checkPassword(store, s.username, u, String(b.password || "")); if (bad) return err(401, bad === "Wrong username or password." ? "Your password isn’t right." : bad);
    for (const k of (await store.list("lib:" + u.uid + ":")).keys()) await store.delete(k);
    for (const [k, m] of await store.list("limg:")) if (m.uid === u.uid) { for (let i = 0; i < m.parts; i++) await store.delete(`limgp:${k.slice(5)}:${i}`); await store.delete(k); }
    for (const [k, x] of await store.list("sess:")) if (x.uid === u.uid) await store.delete(k);
    for (const k of (await store.list("tbl:" + u.uid + ":")).keys()) await store.delete(k);
    await store.delete("user:" + s.username);
    return ok({ ok: true });
  }

  // ---- your tables: the games you've played, so any device can jump back in ----
  if (path === "/api/tables" && method === "GET") {
    const tables = [...(await store.list("tbl:" + u.uid + ":")).values()].sort((a, c) => (c.at || 0) - (a.at || 0));
    return ok({ tables });
  }
  if (path === "/api/tables" && method === "POST") {
    const code = String(b.code || "");
    if (!TABLE_RE.test(code)) return err(400, "Bad table code.");
    const key = "tbl:" + u.uid + ":" + code, cur = (await store.get(key)) || {};
    const row = { code, at: Date.now(), dm: !!b.dm, name: typeof b.name === "string" ? b.name.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40) : (cur.name || "") };
    await store.put(key, row);
    const all = [...(await store.list("tbl:" + u.uid + ":")).entries()].sort((a, c) => (c[1].at || 0) - (a[1].at || 0));
    for (const [k] of all.slice(MAX_TABLES)) await store.delete(k);
    return ok({ table: row });
  }
  if (path === "/api/tables" && method === "DELETE") {
    if (!TABLE_RE.test(String(b.code || ""))) return err(400, "Bad table code.");
    await store.delete("tbl:" + u.uid + ":" + b.code);
    return ok({ ok: true });
  }

  // ---- personal library ----
  if (path === "/api/lib" && method === "GET") {
    const items = []; for (const v of (await store.list("lib:" + u.uid + ":")).values()) items.push(v);
    items.sort((a, c) => (a.created || 0) - (c.created || 0));
    return ok({ items });
  }
  if (path === "/api/lib/item" && method === "PUT") {
    const kind = b.kind, id = b.id;
    if (!KINDS.has(kind) || !ID_RE.test(id || "")) return err(400, "Bad item.");
    const key = "lib:" + u.uid + ":" + id, cur = await store.get(key);
    if (!cur && (await store.list("lib:" + u.uid + ":")).size >= MAX_ITEMS) return err(413, "Your library is full (300 items). Remove some first.");
    const data = cleanItem(kind, b.data); if (!data) return err(413, "That item is too big to save.");
    const item = { id, kind, data, created: cur ? cur.created : Date.now(), updated: Date.now() };
    await store.put(key, item);
    return ok({ item });
  }
  if (path === "/api/lib/item" && method === "DELETE") {
    if (!ID_RE.test(b.id || "")) return err(400, "Bad item.");
    await store.delete("lib:" + u.uid + ":" + b.id);
    return ok({ ok: true });
  }
  if (path === "/api/lib/img" && method === "POST") {
    const bytes = req.bytes, type = req.type || "";
    if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) return err(415, "Images only (PNG, JPG, WebP, GIF).");
    if (!bytes || !bytes.byteLength || bytes.byteLength > MAX_IMG) return err(413, "That picture is too big (3 MB max).");
    let n = 0; for (const m of (await store.list("limg:")).values()) if (m.uid === u.uid) n++;
    if (n >= MAX_IMGS) return err(413, "Your library has too many pictures. Remove some saved items first.");
    const id = rand(16), parts = Math.ceil(bytes.byteLength / CHUNK);
    for (let i = 0; i < parts; i++) await store.put(`limg:${id}:${i}`.replace("limg:", "limgp:"), bytes.slice(i * CHUNK, (i + 1) * CHUNK));
    await store.put("limg:" + id, { uid: u.uid, type, parts });
    return ok({ id });
  }
  return err(404, "Not found");
}
