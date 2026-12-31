// Game-table logic shared by the Durable Object (production) and the local test server.
// `store` must offer async get(key), put(key, value), delete(key), list(prefix) -> Map.
// `sockets()` returns the open connections; each has send(str) and an `info` object.
//
// Who can do what:
//  - Each browser has a secret player key; the server turns it into a player id (pid).
//  - The first player at a table becomes its DM. The DM can hand the role to
//    another player once; after that it's permanent and can't change again.
//  - The DM controls maps, fog, turn order and every token.
//  - Players control only tokens they own (and new tokens they add are theirs).
//  - Everyone can roll dice and ping.

const MAX_TOKENS = 400;
const MAX_MAPS = 60;
const MAX_FOG_CHUNKS = 3000;
const MAX_PLAYERS = 100;
const FOG_KEY = /^-?\d{1,5},-?\d{1,5}$/;
const FOG_BITS = /^[0-9a-f]{64}$/;
const ENV_TYPES = new Set(["fire", "ice", "snow", "smoke", "poison", "lightning", "storm"]);
const CAST_SHAPES = new Set(["ray", "line", "cone", "burst", "self"]);
const CAST_DMG = new Set(["fire", "cold", "lightning", "thunder", "poison", "acid", "radiant", "necrotic", "force", "psychic"]);
const MAX_ENV_CHUNKS = 4000;
// Drawings (pen, line, box, circle with a texture): stored as shapes so they can be moved, changed and deleted.
const DRAW_TEX = new Set(["ink", "bushes", "trees", "boulders", "water", "grass", "dirt", "sand", "stone", "wood", "stairs", "obj", "terrain", "cobble", "slabs", "planks"]);
const DRAW_KINDS = new Set(["pen", "line", "rect", "ellipse", "text", "obj"]);
const MAX_DRAWS = 3000;
export function cleanDraw(d, by) {
  if (!isObj(d) || !DRAW_KINDS.has(d.kind) || !DRAW_TEX.has(d.tex) || !Array.isArray(d.pts)) return null;
  const pts = d.pts.slice(0, d.kind === "pen" ? 4000 : 4).map(Number);
  if (pts.length < 4 || pts.length % 2 || !pts.every((v) => Number.isFinite(v) && Math.abs(v) < 1e5)) return null;
  const w = Number(d.w);
  return { kind: d.kind, tex: d.tex, pts: pts.map((v) => Math.round(v * 100) / 100), w: Number.isFinite(w) ? Math.max(0.05, Math.min(d.tex === "trees" || d.tex === "boulders" ? 50 : d.kind === "obj" ? 8 : 6, w)) : 0.3,
    fill: d.fill === true, c: typeof d.c === "string" && /^#[0-9a-f]{6}$/i.test(d.c) ? d.c : "#222222", at: Number.isFinite(Number(d.at)) ? Number(d.at) : Date.now(), by,
    ...(d.kind === "text" ? { txt: String(d.txt ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").slice(0, 300) } : {}),
    ...(d.kind === "obj" && typeof d.obj === "string" && /^[a-z]{2,12}$/.test(d.obj) ? { obj: d.obj, ...(d.open === true ? { open: true } : {}), ...(typeof d.name === "string" && d.name.trim() ? { name: d.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40) } : {}) } : {}),
    ...(d.hid === true ? { hid: true } : {}), ...(d.lock === true ? { lock: true } : {}), ...(d.hl === true && d.tex === "ink" ? { hl: true } : {}),
    ...(typeof d.skin === "string" && /^[a-z]{2,12}$/.test(d.skin) ? { skin: d.skin } : {}),
    ...(d.tex === "terrain" ? { el: Number.isFinite(Number(d.el)) ? Math.max(-10, Math.min(30, Math.round(Number(d.el) * 2) / 2)) : 2, sl: Number.isFinite(Number(d.sl)) ? Math.max(0, Math.min(8, Math.round(Number(d.sl) * 4) / 4)) : 3, ro: Number.isFinite(Number(d.ro)) ? Math.max(0, Math.min(1, Math.round(Number(d.ro) * 20) / 20)) : 0.6, ...(d.cv === true ? { cv: true } : {}) } : {}),
    ...(Number.isFinite(Number(d.h)) && Number(d.h) > 0 ? { h: Math.max(0.2, Math.min(20, Math.round(Number(d.h) * 10) / 10)) } : {}) };
}
const MAX_ROLLS = 40;
const MAX_MSG = 32 * 1024;

const okColor = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
const okId = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(s);
const okPid = (s) => typeof s === "string" && /^[0-9a-f]{16}$/.test(s);
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n);
const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
export const rid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

async function pidOf(key) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("battlemap-player:" + key));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function getMeta(store) {
  const m = (await store.get("meta")) || {};
  return {
    dm: Array.isArray(m.dm) ? m.dm.filter(okPid) : [], players: isObj(m.players) ? m.players : {}, dmLocked: !!m.dmLocked,
    v: m.v || 1, dmCode: typeof m.dmCode === "string" ? m.dmCode : null, exists: !!m.players,
  };
}
// What everyone may see (never the DM code).
const pub = (meta) => ({ dm: meta.dm, players: meta.players, dmLocked: meta.dmLocked });
const WORDS = ["amber", "raven", "frost", "ember", "storm", "willow", "dragon", "iron", "silver", "thorn", "ash", "moon", "stone", "wolf", "flame", "mist"];
const newCode = () => { const a = new Uint32Array(3); crypto.getRandomValues(a); return `${WORDS[a[0] % 16]}-${WORDS[a[1] % 16]}-${1000 + (a[2] % 9000)}`; };
async function putMeta(store, meta) { const { exists, ...rest } = meta; await store.put("meta", rest); }
function sendCodeTo(sockets, meta) { // DMs (every device they've unlocked) get the DM code
  for (const s of sockets()) if (s.info && s.info.joined && meta.dm.includes(s.info.pid)) { try { s.send(JSON.stringify({ t: "dmcode", code: meta.dmCode })); } catch (e) { /* closed */ } }
}
const isDM = (meta, me) => !!me.pid && meta.dm.includes(me.pid);
// A token's players: `owners` (any number), plus the older single `owner`.
const owns = (t, pid) => !!t && !!pid && (t.owner === pid || (Array.isArray(t.owners) && t.owners.includes(pid)));
// Who can move/change it: its players, or anyone when the DM leaves it open to everyone (the default).
const controls = (t, pid) => owns(t, pid) || (!!t && t.all === true);
const send = (ws, msg) => { try { ws.send(JSON.stringify(msg)); } catch (e) { /* closed */ } };
const deny = (ws, msg) => send(ws, { t: "error", msg });

// A saved token look in a player's bank: appearance, effects and stats (no position or owner).
const BANK_KINDS = new Set(["pc", "npc", "monster", "object"]);
const BANK_SHAPES = new Set(["circle", "square", "figure"]);
const numOr = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
function cleanBankItem(t) {
  const fx = Array.isArray(t.fx) ? t.fx.filter(isObj).slice(0, 6).map((f) => ({
    k: clean(f.k, 8), c: okColor(f.c) ? f.c : "#ffd36a", r: numOr(f.r, 10, 0, 120), n: numOr(f.n, 3, 1, 8),
    ...(f.name ? { name: clean(f.name, 30) } : {}), ...(f.s ? { s: clean(f.s, 8) } : {}),
  })) : [];
  return {
    id: okId(t.id) ? t.id : rid(),
    name: clean(t.name, 40) || "Token",
    kind: BANK_KINDS.has(t.kind) ? t.kind : "pc",
    color: okColor(t.color) ? t.color : "#2980b9",
    size: numOr(t.size, 1, 0.25, 20),
    th: t.th == null || t.th === "" ? null : numOr(t.th, 1, 0.25, 20), // squares tall (null = square)
    shape: BANK_SHAPES.has(t.shape) ? t.shape : "circle",
    img: okId(t.img) ? t.img : null,
    hp: numOr(t.hp, 10, -9999, 99999), maxHp: numOr(t.maxHp, 10, 0, 99999), ac: numOr(t.ac, 10, 0, 99),
    fx,
    notes: clean(t.notes, 2000),
  };
}

// ---- spells being cast: who has to roll, and what happens when the last roll is in ----
const SPELL_MODES = new Set(["atk", "save", "auto", "heal", "fx", "area", "self"]);
const DICE = /^[0-9dD+\- ]{0,40}$/;
const MAX_SPELLS = 10; // the last few are kept so the DM can take one back
const abil = (sheet) => (isObj(sheet) ? sheet : {});
const onToggles = (sheet) => (Array.isArray(abil(sheet).toggles) ? sheet.toggles.filter((g) => isObj(g) && g.on) : []);
function armorOf(tok, sheet) { // null = nobody has said, so the DM decides whether it hits
  const raw = isObj(sheet) && sheet.ac != null && sheet.ac !== "" ? sheet.ac : tok.ac;
  if (raw == null || raw === "" || !Number.isFinite(Number(raw))) return null;
  return Number(raw) + (isObj(sheet) ? onToggles(sheet).reduce((n, g) => n + (Number(g.ac) || 0), 0) : 0);
}
function resists(sheet, types) { // only when it resists every kind of damage in the spell
  if (!isObj(sheet) || !types.length) return false;
  const text = [sheet.resist, ...onToggles(sheet).map((g) => g.resist)].filter(Boolean).join(", ").toLowerCase();
  return types.every((t) => new RegExp("\\b" + t + "\\b").test(text));
}
function spellWaits(c) { // what's still missing before the spell can go off
  const wait = [], hitKind = c.m === "atk" ? "hit" : c.m === "save" ? "save" : null;
  c.tg.forEach((_, i) => {
    const r = c.r[i];
    if (hitKind && (!r || r.ok == null)) { wait.push([hitKind, i]); if (hitKind === "hit") return; }
    if ((c.m === "atk" || c.m === "auto") && c.dd && (c.m === "auto" || (r && r.ok)) && !(c.dmg[i] >= 0)) wait.push(["dmg", i]);
  });
  if ((c.m === "save" || c.m === "heal") && c.dd && c.tg.length && !(c.dmg.all >= 0)) wait.push(["dmg", "all"]);
  return wait;
}
async function resolveSpell(store, c) { // work out what it did, change hit points once, and remember how to undo it
  const res = [], undo = {}, sheets = {};
  for (let i = 0; i < c.tg.length; i++) {
    const id = c.tg[i], tok = await store.get("tok:" + id); if (!tok) continue;
    const sheet = id in sheets ? sheets[id] : (sheets[id] = (await store.get("sheet:" + id)) || null), r = c.r[i] || {};
    const row = { i, tok: id, ok: r.ok == null ? null : !!r.ok, crit: !!r.crit, total: r.total ?? null, dmg: 0 };
    let n = c.m === "save" || c.m === "heal" ? Number(c.dmg.all) || 0 : Number(c.dmg[i]) || 0;
    if (c.m === "atk" && !r.ok) n = 0;
    if (c.m === "save" && r.ok) n = c.hf ? Math.floor(n / 2) : 0;
    const hasHp = tok.hp != null && tok.hp !== "" && Number.isFinite(Number(tok.hp)), hp = Number(tok.hp) || 0, max = Number(tok.maxHp) || 0;
    if (n > 0 && c.m === "heal") {
      const to = max > 0 ? Math.max(hp, Math.min(max, hp + n)) : hp + n; row.heal = true; row.dmg = hasHp ? to - hp : n;
      if (hasHp) { (undo[id] = undo[id] || { hp: 0, temp: 0 }).hp += to - hp; tok.hp = to; await store.put("tok:" + id, tok); }
    } else if (n > 0) {
      if (resists(sheet, c.dt)) { n = Math.floor(n / 2); row.res = true; }
      row.dmg = n; let left = n;
      const u = undo[id] = undo[id] || { hp: 0, temp: 0 };
      if (sheet && Number(sheet.temp) > 0) { const t = Math.min(Number(sheet.temp), left); left -= t; sheet.temp = Number(sheet.temp) - t; u.temp += t; await store.put("sheet:" + id, sheet); row.temp = sheet.temp; }
      if (hasHp) { const to = Math.max(Math.min(0, hp), hp - left); u.hp += to - hp; row.down = hp > 0 && to <= 0; tok.hp = to; await store.put("tok:" + id, tok); }
    }
    row.hp = hasHp ? tok.hp : null;
    res.push(row);
  }
  c.done = true; c.res = res; c.undo = undo; return res;
}
async function trySpell(store, sockets, c) {
  if (c.done) return;
  if (spellWaits(c).length) { await store.put("spell:" + c.id, c); return; }
  await resolveSpell(store, c); await store.put("spell:" + c.id, c);
  const { undo, ...pubc } = c; broadcast(sockets, { t: "spellgo", c: pubc });
}

async function snapshot(store) {
  const tokens = {};
  for (const [k, v] of await store.list("tok:")) tokens[k.slice(4)] = v;
  const maps = {};
  for (const [k, v] of await store.list("map:")) maps[k.slice(4)] = v;
  const fog = {};
  for (const [k, v] of await store.list("fog:")) fog[k.slice(4)] = v;
  const env = {}; // { fire: { "cx,cy": hex }, ... }
  for (const [k, v] of await store.list("env:")) { const [, type, ck] = k.split(":"); (env[type] = env[type] || {})[ck] = v; }
  const draws = {};
  for (const [k, v] of await store.list("draw:")) draws[k.slice(5)] = v;
  const sheets = {};
  for (const [k, v] of await store.list("sheet:")) sheets[k.slice(6)] = v;
  return {
    sheets,
    game: (await store.get("game")) || {},
    tokens,
    maps,
    fog,
    env,
    draws,
    rolls: (await store.get("rolls")) || [],
    meta: await getMeta(store),
  };
}

function peersOf(sockets, except) {
  return sockets()
    .filter((s) => s !== except && s.info && s.info.joined)
    .map((s) => ({ id: s.info.id, pid: s.info.pid, name: s.info.name, color: s.info.color }));
}

function broadcast(sockets, msg, except) {
  const str = JSON.stringify(msg);
  for (const s of sockets()) {
    if (s === except || !s.info || !s.info.joined) continue;
    try { s.send(str); } catch (e) { /* socket going away */ }
  }
}

export function sendPeers(sockets, except) {
  broadcast(sockets, { t: "peers", peers: peersOf(sockets, except) }, except);
}

async function remember(store, meta, me) {
  meta.players[me.pid] = { name: me.name, color: me.color, seen: Date.now() };
  const ids = Object.keys(meta.players);
  if (ids.length > MAX_PLAYERS) {
    ids.sort((a, b) => (meta.players[a].seen || 0) - (meta.players[b].seen || 0));
    for (const id of ids.slice(0, ids.length - MAX_PLAYERS)) if (!meta.dm.includes(id)) delete meta.players[id];
  }
  await putMeta(store, meta);
}

const fxKey = (f) => (isObj(f) && typeof f.id === "string" ? f.id : JSON.stringify(f));
function mergeFx(cur, base, next) {
  const inBase = new Set(base.map(fxKey)), want = new Map(next.map((f) => [fxKey(f), f]));
  const gone = new Set([...inBase].filter((k) => !want.has(k)));
  const out = cur.filter((f) => !gone.has(fxKey(f))).map((f) => (want.has(fxKey(f)) ? want.get(fxKey(f)) : f));
  for (const [k, f] of want) if (!inBase.has(k) && !out.some((g) => fxKey(g) === k)) out.push(f);
  return out.filter(isObj).slice(0, 8);
}

export async function handleMessage(store, sockets, ws, raw) {
  if (typeof raw !== "string" || raw.length > MAX_MSG) return;
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (!isObj(m)) return;
  const me = ws.info;
  if (m.t !== "hello" && !me.joined) return;

  switch (m.t) {
    case "hello": {
      me.name = clean(m.name, 24) || "Adventurer";
      if (okColor(m.color)) me.color = m.color;
      const key = typeof m.key === "string" && /^[0-9a-f]{32,64}$/.test(m.key) ? m.key : rid() + rid();
      me.pid = await pidOf(key);
      me.joined = true;
      const meta = await getMeta(store);
      if (!meta.exists) { meta.dm = [me.pid]; meta.v = 2; meta.dmCode = newCode(); } // brand-new table: its creator is DM
      else if (meta.v !== 2) { meta.dm = []; meta.dmLocked = false; meta.v = 2; } // tables from before roles: someone claims DM
      await remember(store, meta, me);
      const snap = await snapshot(store);
      snap.meta = pub(meta);
      const bank = (await store.get("bank:" + me.pid)) || [];
      send(ws, { t: "state", you: me.id, pid: me.pid, ...snap, bank, peers: peersOf(sockets), ...(isDM(meta, me) ? { dmCode: meta.dmCode } : {}) });
      for (const c of (await store.list("spell:")).values()) if (c && !c.done) send(ws, { t: "spell", c });
      broadcast(sockets, { t: "meta", meta: pub(meta) }, ws);
      sendPeers(sockets);
      return "info";
    }
    case "rename": {
      me.name = clean(m.name, 24) || me.name;
      if (okColor(m.color)) me.color = m.color;
      const meta = await getMeta(store);
      await remember(store, meta, me);
      broadcast(sockets, { t: "meta", meta: pub(meta) });
      sendPeers(sockets);
      return "info";
    }
    case "claimdm": {
      const meta = await getMeta(store);
      if (meta.dm.length) return deny(ws, "This table already has a DM.");
      meta.dm = [me.pid]; meta.dmCode = newCode();
      await putMeta(store, meta);
      broadcast(sockets, { t: "meta", meta: pub(meta) });
      sendCodeTo(sockets, meta);
      return;
    }
    case "dmcode": {
      // The DM unlocking another device or browser with their secret DM code.
      me.codeTries = (me.codeTries || 0) + 1;
      if (me.codeTries > 8) return deny(ws, "Too many tries. Reload the page to try again.");
      const meta = await getMeta(store);
      if (!meta.dmCode || typeof m.code !== "string" || m.code.trim().toLowerCase() !== meta.dmCode) return deny(ws, "That DM code isn't right.");
      if (!meta.dm.includes(me.pid)) meta.dm.push(me.pid);
      await putMeta(store, meta);
      broadcast(sockets, { t: "meta", meta: pub(meta) });
      sendCodeTo(sockets, meta);
      return "info";
    }
    case "bank": {
      // Each player's own saved tokens; only they ever see or change it.
      if (!Array.isArray(m.items)) return;
      const items = m.items.filter(isObj).slice(0, 40).map(cleanBankItem);
      if (JSON.stringify(items).length > 100000) return deny(ws, "Your token bank is full. Remove some saved tokens first.");
      await store.put("bank:" + me.pid, items);
      for (const s of sockets()) if (s !== ws && s.info && s.info.joined && s.info.pid === me.pid) { try { s.send(JSON.stringify({ t: "bank", items })); } catch (e) { /* closed */ } }
      return;
    }
    case "handdm": {
      const meta = await getMeta(store);
      if (!isDM(meta, me)) return deny(ws, "Only the DM can hand over the DM role.");
      if (meta.dmLocked) return deny(ws, "The DM for this table is set for good and can't be changed.");
      if (!okPid(m.pid) || !meta.players[m.pid] || m.pid === me.pid) return;
      meta.dm = [m.pid];
      meta.dmLocked = true;
      meta.dmCode = newCode(); // the old DM's code stops working
      await putMeta(store, meta);
      broadcast(sockets, { t: "meta", meta: pub(meta) });
      sendCodeTo(sockets, meta);
      return;
    }
    case "tok": {
      if (!okId(m.id) || !isObj(m.patch)) return;
      const key = "tok:" + m.id;
      const cur = await store.get(key);
      const meta = await getMeta(store);
      const patch = { ...m.patch };
      if (!isDM(meta, me)) {
        const onlyFx = cur && Object.keys(patch).length === 1 && Array.isArray(patch.fx) && patch.fx.length <= 8;
        if (cur && !controls(cur, me.pid) && !onlyFx) { // anyone may put a spell effect on any token (Bless an ally)
          send(ws, { t: "tok", id: m.id, data: cur });
          return deny(ws, "That isn't your token — only its owner or the DM can change it.");
        }
        const wantAll = patch.all;
        delete patch.owner; delete patch.owners; delete patch.all; // only the DM decides who controls a token
        if (patch.vis === "hidden") patch.vis = "invis"; // only the DM can hide a token from players
        if (!cur) { patch.owner = me.pid; patch.owners = [me.pid]; patch.all = wantAll !== false; } // a player's new token is theirs (and open to all unless it's their character)
        if (!cur && patch.kind === "pc") { // their character: never place the same one twice (double taps, two devices)
          const nm = clean(patch.name, 40).toLowerCase();
          for (const [k, t] of await store.list("tok:")) if (t && t.kind === "pc" && owns(t, me.pid) && (clean(t.name, 40).toLowerCase() === nm || (okId(patch.lib) && t.lib === patch.lib))) {
            send(ws, { t: "tokdel", id: m.id }); return deny(ws, "Your character is already on the map.");
          }
        }
      } else {
        if ("all" in patch) patch.all = patch.all === true;
        if ("owners" in patch) {
          patch.owners = Array.isArray(patch.owners) ? [...new Set(patch.owners.filter(okPid))].slice(0, 12) : [];
          patch.owner = patch.owners[0] || null;
        } else if ("owner" in patch && patch.owner !== null && !okPid(patch.owner)) delete patch.owner;
      }
      if (!cur) {
        const n = (await store.list("tok:")).size;
        if (n >= MAX_TOKENS) return deny(ws, "This table has too many tokens. Delete some first.");
      }
      // Effects merge instead of overwrite: the client says which list it started from, so two
      // people adding spells to one token at once (or the DM's round countdown) keep both.
      let merged = false;
      if (cur && Array.isArray(patch.fx) && Array.isArray(m.fxBase)) { patch.fx = mergeFx(Array.isArray(cur.fx) ? cur.fx : [], m.fxBase, patch.fx); merged = true; }
      if ("on" in patch) patch.on = okId(patch.on) && patch.on !== m.id ? patch.on : null;
      if ("mount" in patch) patch.mount = patch.mount === true;
      const data = { ...(cur || {}), ...patch };
      if (JSON.stringify(data).length > 8000) return;
      await store.put(key, data);
      broadcast(sockets, { t: "tok", id: m.id, data }, ws);
      // Riders go wherever their mount goes (a horse, a boat): shift everything riding on it, all the way up.
      const dx = cur ? Number(data.x) - Number(cur.x) : 0, dy = cur ? Number(data.y) - Number(cur.y) : 0;
      if (cur && Number.isFinite(dx) && Number.isFinite(dy) && (dx || dy)) {
        const all = await store.list("tok:"), seen = new Set([m.id]), todo = [m.id];
        while (todo.length) {
          const mid = todo.shift();
          for (const [k, t] of all) {
            const rid_ = k.slice(4); if (!t || t.on !== mid || seen.has(rid_)) continue; seen.add(rid_); todo.push(rid_);
            const moved = { ...t, x: Math.round((Number(t.x) + dx) * 1000) / 1000, y: Math.round((Number(t.y) + dy) * 1000) / 1000 };
            await store.put(k, moved); all.set(k, moved); broadcast(sockets, { t: "tok", id: rid_, data: moved }, ws);
          }
        }
      }
      if (merged && JSON.stringify(data.fx) !== JSON.stringify(m.patch.fx)) send(ws, { t: "tok", id: m.id, data });
      if (!cur && data.owner !== m.patch.owner) send(ws, { t: "tok", id: m.id, data }); // tell a player their new token is theirs
      return;
    }
    case "tokdel": {
      if (!okId(m.id)) return;
      const cur = await store.get("tok:" + m.id);
      const meta = await getMeta(store);
      if (cur && !isDM(meta, me) && !owns(cur, me.pid)) {
        send(ws, { t: "tok", id: m.id, data: cur });
        return deny(ws, "Only its owner or the DM can delete that token.");
      }
      await store.delete("tok:" + m.id);
      await store.delete("sheet:" + m.id);
      broadcast(sockets, { t: "tokdel", id: m.id }, ws);
      return;
    }
    case "map": {
      if (!okId(m.id) || !isObj(m.patch)) return;
      const key = "map:" + m.id;
      const cur = await store.get(key);
      if (!isDM(await getMeta(store), me)) {
        if (cur) send(ws, { t: "map", id: m.id, data: cur }); else send(ws, { t: "mapdel", id: m.id });
        return deny(ws, "Only the DM can change the maps.");
      }
      if (!cur) {
        const n = (await store.list("map:")).size;
        if (n >= MAX_MAPS) return deny(ws, "This table has too many maps. Remove some first.");
      }
      const data = { ...(cur || {}), ...m.patch };
      const ints = (a, n, k) => Array.isArray(a) ? a.slice(0, n - (n % k)).map((v) => Math.max(-20000, Math.min(20000, Math.round(Number(v) || 0)))) : undefined;
      for (const [f, n, k] of [["wl", 4400, 4], ["dr", 1250, 5]]) if (f in data) { const v = ints(data[f], n, k); if (v && v.length) data[f] = v.slice(0, v.length - (v.length % k)); else delete data[f]; } // walls and doors inside the picture
      const { wl, dr, ...rest } = data;
      if (JSON.stringify(rest).length > 4000) return;
      await store.put(key, data);
      broadcast(sockets, { t: "map", id: m.id, data }, ws);
      return;
    }
    case "mapdoor": { // anyone at the table can open or close a door drawn in a map, unless it's locked
      if (!okId(m.id) || !Number.isInteger(m.i) || m.i < 0) return;
      const key = "map:" + m.id, cur = await store.get(key);
      if (!cur || !Array.isArray(cur.dr) || m.i * 5 + 4 >= cur.dr.length) return;
      const st = Number(cur.dr[m.i * 5 + 4]) || 0;
      if ((st & 2) && !isDM(await getMeta(store), me)) { send(ws, { t: "map", id: m.id, data: cur }); return deny(ws, "That door is locked."); }
      const dr = cur.dr.slice(); dr[m.i * 5 + 4] = (st & 2) | (m.open === true ? 1 : 0);
      const data = { ...cur, dr }; await store.put(key, data);
      broadcast(sockets, { t: "map", id: m.id, data }, ws);
      return;
    }
    case "mapdel": {
      if (!okId(m.id)) return;
      const cur = await store.get("map:" + m.id);
      if (!isDM(await getMeta(store), me)) {
        if (cur) send(ws, { t: "map", id: m.id, data: cur });
        return deny(ws, "Only the DM can change the maps.");
      }
      await store.delete("map:" + m.id);
      broadcast(sockets, { t: "mapdel", id: m.id }, ws);
      return;
    }
    case "fog": {
      // Fog is stored in 16×16-square chunks; each chunk is 256 bits (1 = revealed) as hex.
      if (!Array.isArray(m.chunks)) return;
      if (!isDM(await getMeta(store), me)) {
        const back = {};
        for (const c of m.chunks.slice(0, 200)) if (isObj(c) && FOG_KEY.test(c.k)) back[c.k] = (await store.get("fog:" + c.k)) || null;
        send(ws, { t: "fog", chunks: back });
        return deny(ws, "Only the DM can change the fog.");
      }
      const out = {};
      let n = (await store.list("fog:")).size;
      for (const c of m.chunks.slice(0, 200)) {
        if (!isObj(c) || !FOG_KEY.test(c.k) || !FOG_BITS.test(c.b)) continue;
        const key = "fog:" + c.k;
        if (/^0+$/.test(c.b)) { await store.delete(key); out[c.k] = null; continue; }
        if (!(await store.get(key))) { if (n >= MAX_FOG_CHUNKS) continue; n++; }
        await store.put(key, c.b); out[c.k] = c.b;
      }
      broadcast(sockets, { t: "fog", chunks: out }, ws);
      return;
    }
    case "env": {
      // Painted fire, ice, snow, smoke and poison: one bit layer per element, same chunks as fog.
      // Open to everyone for now (spellcasters paint their own spells); clearing it all is DM-only.
      if (!ENV_TYPES.has(m.type) || !Array.isArray(m.chunks)) return;
      const out = {};
      let n = (await store.list("env:")).size;
      for (const c of m.chunks.slice(0, 200)) {
        if (!isObj(c) || !FOG_KEY.test(c.k) || !FOG_BITS.test(c.b)) continue;
        const key = `env:${m.type}:${c.k}`;
        if (/^0+$/.test(c.b)) { await store.delete(key); out[c.k] = null; continue; }
        if (!(await store.get(key))) { if (n >= MAX_ENV_CHUNKS) continue; n++; }
        await store.put(key, c.b); out[c.k] = c.b;
      }
      broadcast(sockets, { t: "env", type: m.type, chunks: out }, ws);
      return;
    }
    case "draw": { // add or change a drawing; players may only change their own
      if (!okId(m.id)) return;
      const key = "draw:" + m.id, cur = await store.get(key), dm = isDM(await getMeta(store), me);
      if (cur && cur.by !== me.pid && !dm) {
        // anyone may open or close a door or chest that isn't locked; nothing else about it changes
        if (cur.kind === "obj" && (cur.obj === "door" || cur.obj === "chest") && !cur.lock && isObj(m.d) && typeof m.d.open === "boolean") {
          const d = { ...cur }; if (m.d.open) d.open = true; else delete d.open;
          await store.put(key, d); broadcast(sockets, { t: "draw", id: m.id, d }); return;
        }
        send(ws, { t: "draw", id: m.id, d: cur }); return deny(ws, cur.lock && (cur.obj === "door" || cur.obj === "chest") ? "It's locked." : "That drawing is someone else's.");
      }
      if (!cur && (await store.list("draw:")).size >= MAX_DRAWS) return deny(ws, "This table has as many drawings as it can hold.");
      const d = cleanDraw(m.d, cur ? cur.by : me.pid); if (!d) return;
      if (!dm) { if (cur && cur.hid) d.hid = true; else delete d.hid; } // only the DM hides things from players
      if (JSON.stringify(d).length > 90000) return deny(ws, "That drawing is too big.");
      await store.put(key, d); broadcast(sockets, { t: "draw", id: m.id, d }, ws);
      return;
    }
    case "drawdel": {
      if (!okId(m.id)) return;
      const key = "draw:" + m.id, cur = await store.get(key); if (!cur) return;
      if (cur.by !== me.pid && !isDM(await getMeta(store), me)) { send(ws, { t: "draw", id: m.id, d: cur }); return deny(ws, "That drawing is someone else's."); }
      await store.delete(key); broadcast(sockets, { t: "drawdel", id: m.id }, ws);
      return;
    }
    case "drawclear": {
      if (!isDM(await getMeta(store), me)) return deny(ws, "Only the DM can clear all the drawings.");
      for (const k of (await store.list("draw:")).keys()) await store.delete(k);
      broadcast(sockets, { t: "drawclear" }, ws);
      return;
    }
    case "envclear": {
      if (!isDM(await getMeta(store), me)) return deny(ws, "Only the DM can clear all the elements at once.");
      const only = ENV_TYPES.has(m.type) ? m.type : null;
      for (const k of (await store.list(only ? `env:${only}:` : "env:")).keys()) await store.delete(k);
      broadcast(sockets, { t: "envclear", type: only }, ws);
      return;
    }
    case "fogclear": {
      if (!isDM(await getMeta(store), me)) return deny(ws, "Only the DM can change the fog.");
      for (const k of (await store.list("fog:")).keys()) await store.delete(k);
      broadcast(sockets, { t: "fogclear" }, ws);
      return;
    }
    case "game": {
      if (!isObj(m.patch)) return;
      const cur = (await store.get("game")) || {};
      if (!isDM(await getMeta(store), me)) {
        // a player may end their own turn: only turn (to the next one) and round (same or +1)
        const keys = Object.keys(m.patch), turnTok = cur.turn ? await store.get("tok:" + cur.turn) : null;
        const ok = keys.length && keys.every((k) => k === "turn" || k === "round") && turnTok && owns(turnTok, me.pid)
          && okId(m.patch.turn) && (await store.get("tok:" + m.patch.turn))
          && (!("round" in m.patch) || m.patch.round === (cur.round || 1) || m.patch.round === (cur.round || 1) + 1);
        if (!ok) { send(ws, { t: "game", game: cur }); return deny(ws, "Only the DM can change that."); }
      }
      if ("order" in m.patch) m.patch.order = Array.isArray(m.patch.order) ? m.patch.order.filter(okId).slice(0, 200) : [];
      const game = { ...cur, ...m.patch };
      if (JSON.stringify(game).length > 8000) return;
      await store.put("game", game);
      broadcast(sockets, { t: "game", game }, ws);
      return;
    }
    case "roll": {
      if (!isObj(m.roll)) return;
      const r = m.roll;
      const roll = {
        id: rid(),
        name: me.name,
        color: me.color,
        expr: clean(r.expr, 40),
        label: clean(r.label, 30),
        rolls: Array.isArray(r.rolls) ? r.rolls.slice(0, 40).map((n) => Math.round(Number(n) || 0)) : [],
        total: Math.round(Number(r.total) || 0),
        sides: [4, 6, 8, 10, 12, 20, 100].includes(Number(r.sides)) ? Number(r.sides) : 0,
        mod: Math.max(-99, Math.min(99, Math.round(Number(r.mod) || 0))),
        mode: ["adv", "dis"].includes(r.mode) ? r.mode : "normal",
        crit: !!r.crit,
        fumble: !!r.fumble,
        ts: Date.now(),
      };
      const rolls = [roll, ...((await store.get("rolls")) || [])].slice(0, MAX_ROLLS);
      await store.put("rolls", rolls);
      broadcast(sockets, { t: "roll", roll });
      return;
    }
    case "drag": {
      if (!okId(m.id) || !Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
      const cur = await store.get("tok:" + m.id);
      if (cur && !controls(cur, me.pid) && !isDM(await getMeta(store), me)) return;
      broadcast(sockets, { t: "drag", from: me.id, id: m.id, x: m.x, y: m.y }, ws);
      return;
    }
    case "dragend": {
      broadcast(sockets, { t: "dragend", from: me.id }, ws);
      return;
    }
    case "sheet": { // a character sheet, kept beside its token (too big to live on the token itself)
      if (!okId(m.id)) return;
      const tok = await store.get("tok:" + m.id); if (!tok) return;
      const meta = await getMeta(store), dm = isDM(meta, me);
      const playerOwned = (Array.isArray(tok.owners) ? tok.owners : [tok.owner]).some((p) => okPid(p) && !meta.dm.includes(p));
      // a player's own sheet is theirs: the DM can read it but not change it (sheets with no player, the DM keeps)
      if (!owns(tok, me.pid) && !(dm && !playerOwned)) {
        const cur = await store.get("sheet:" + m.id); send(ws, { t: "sheet", id: m.id, data: cur || null });
        return deny(ws, dm ? "That's a player's sheet — you can read it, but only they can change it." : "That isn't your character.");
      }
      if (m.data === null) { await store.delete("sheet:" + m.id); broadcast(sockets, { t: "sheet", id: m.id, data: null }, ws); return; }
      if (!isObj(m.data) || JSON.stringify(m.data).length > 28000) return deny(ws, "That sheet is too big to save.");
      await store.put("sheet:" + m.id, m.data);
      broadcast(sockets, { t: "sheet", id: m.id, data: m.data }, ws);
      return;
    }
    case "ask": { // "make a Dexterity save, DC 15" to the tokens a spell hit (or that the DM picked)
      const toks = Array.isArray(m.toks) ? m.toks.filter(okId).slice(0, 40) : [];
      if (!toks.length || !okId(m.id)) return;
      const ABS = ["str", "dex", "con", "int", "wis", "cha"];
      broadcast(sockets, { t: "ask", id: m.id, toks, kind: m.kind === "check" ? "check" : "save", ab: ABS.includes(m.ab) ? m.ab : "dex", skill: clean(m.skill, 20) || null,
        dc: Math.max(1, Math.min(40, Math.round(Number(m.dc) || 10))), label: clean(m.label, 40), dmg: clean(m.dmg, 20), dtype: clean(m.dtype, 12), from: me.pid, by: me.name });
      return;
    }
    case "askres": { // someone rolled what they were asked
      if (!okId(m.id) || !okId(m.tok)) return;
      broadcast(sockets, { t: "askres", id: m.id, tok: m.tok, total: Math.round(Number(m.total) || 0), ok: !!m.ok, by: me.name });
      return;
    }
    case "cast": {
      // A spell someone cast: everyone else plays the same animation. Nothing is stored.
      const pt = (p) => isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 1e5 && Math.abs(p.y) < 1e5;
      if (!CAST_SHAPES.has(m.s) || !CAST_DMG.has(m.d) || !pt(m.o) || !pt(m.a)) return;
      { // during a fight, players can only cast on their own turn (the DM always can)
        const g = (await store.get("game")) || {}, turnTok = g.turn ? await store.get("tok:" + g.turn) : null;
        if (turnTok && !isDM(await getMeta(store), me) && !owns(turnTok, me.pid)) return deny(ws, "You can cast on your turn.");
      }
      const z = Number(m.z), ts = Number(m.ts);
      broadcast(sockets, { t: "cast", s: m.s, d: m.d, z: Number.isFinite(z) ? Math.max(0, Math.min(300, z)) : 0, ts: Number.isFinite(ts) ? Math.max(0.25, Math.min(10, ts)) : 1,
        o: { x: m.o.x, y: m.o.y }, a: { x: m.a.x, y: m.a.y }, n: clean(m.n, 40) || "a spell", by: clean(m.by, 30) || me.name, color: me.color }, ws);
      return;
    }
    case "spell": { // someone casts a spell with real rules: it waits here until every roll is in
      const pt = (p) => isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 1e5 && Math.abs(p.y) < 1e5;
      if (!okId(m.id) || !okId(m.cid) || !SPELL_MODES.has(m.m) || !CAST_DMG.has(m.d) || !pt(m.o) || !pt(m.a) || (m.s && !CAST_SHAPES.has(m.s))) return;
      if (await store.get("spell:" + m.id)) return;
      const caster = await store.get("tok:" + m.cid), meta = await getMeta(store); if (!caster) return;
      const fail = (msg) => { deny(ws, msg); send(ws, { t: "spelldrop", id: m.id, back: true }); };
      if (!owns(caster, me.pid) && !isDM(meta, me)) return fail("That isn't your character.");
      { const g = (await store.get("game")) || {}, turnTok = g.turn ? await store.get("tok:" + g.turn) : null;
        if (turnTok && !isDM(meta, me) && !owns(turnTok, me.pid) && m.rx !== true) return fail("You can cast on your turn."); }
      const tg = []; for (const id of (Array.isArray(m.tg) ? m.tg : []).slice(0, 40)) if (okId(id) && (await store.get("tok:" + id))) tg.push(id);
      const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
      const c = { id: m.id, cid: m.cid, pid: me.pid, by: clean(m.by, 30) || me.name, n: clean(m.n, 40) || "a spell", lvl: int(m.lvl, 0, 0, 9), slot: int(m.slot, 0, 0, 9), m: m.m, s: m.s || "",
        d: m.d, z: int(m.z, 0, 0, 300), ts: numOr(m.ts, 1, 0.25, 20), o: { x: m.o.x, y: m.o.y }, a: { x: m.a.x, y: m.a.y }, tg, ab: ["str", "dex", "con", "int", "wis", "cha"].includes(m.ab) ? m.ab : "dex", hf: !!m.hf,
        dc: int(m.dc, 13, 1, 40), ak: int(m.ak, 0, -20, 40), dd: DICE.test(m.dd || "") ? clean(m.dd, 40) : "", dt: (Array.isArray(m.dt) ? m.dt : []).map((x) => clean(x, 12).toLowerCase()).filter((x) => /^[a-z]+$/.test(x)).slice(0, 7),
        lv: ENV_TYPES.has(m.lv) ? m.lv : "", rd: int(m.rd, 0, 0, 1000), cc: !!m.cc, cam: !!m.cam, ov: (Array.isArray(m.ov) ? m.ov : []).map((x) => clean(x, 90)).filter(Boolean).slice(0, 4), r: {}, dmg: {}, at: Date.now() };
      const old = [...(await store.list("spell:")).entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
      for (const [k, v] of old.slice(0, Math.max(0, old.length - MAX_SPELLS + 1))) { await store.delete(k); if (!v.done) broadcast(sockets, { t: "spelldrop", id: v.id }); }
      for (const [k, v] of old) if (!v.done && Date.now() - (v.at || 0) > 3600e3) { await store.delete(k); broadcast(sockets, { t: "spelldrop", id: v.id }); }
      if (spellWaits(c).length) broadcast(sockets, { t: "spell", c });
      await trySpell(store, sockets, c);
      return;
    }
    case "spellroll": { // one roll for a spell that's waiting: k = hit | save | dmg, i = which target (or "all" for damage)
      if (!okId(m.id) || !["hit", "save", "dmg"].includes(m.k)) return;
      const c = await store.get("spell:" + m.id); if (!c || c.done) return;
      const meta = await getMeta(store), dm = isDM(meta, me), mine = c.pid === me.pid;
      if (m.k === "dmg") {
        if (!mine && !dm) return;
        const key = m.i === "all" ? "all" : Number(m.i), n = Math.round(Number(m.total));
        if (key !== "all" && !(Number.isInteger(key) && key >= 0 && key < c.tg.length)) return;
        if (!Number.isFinite(n)) return; c.dmg[key] = Math.max(0, Math.min(9999, n));
      } else {
        const i = Number(m.i); if (!Number.isInteger(i) || i < 0 || i >= c.tg.length || (m.k === "hit") !== (c.m === "atk")) return;
        const tok = await store.get("tok:" + c.tg[i]), sheet = await store.get("sheet:" + c.tg[i]);
        const dmHere = sockets().some((s) => s.info && s.info.joined && meta.dm.includes(s.info.pid));
        const players = tok ? [tok.owner, ...(Array.isArray(tok.owners) ? tok.owners : [])].filter((p) => okPid(p) && !meta.dm.includes(p)) : [];
        if (!dm && !(m.k === "hit" ? mine : owns(tok, me.pid) || (mine && !dmHere && !players.length))) return;
        const total = Math.round(Number(m.total)), nat = Math.round(Number(m.nat)), r = { by: me.name };
        if (typeof m.ok === "boolean") { if (!dm && !(mine && !dmHere)) return; r.ok = m.ok; r.said = true; if (Number.isFinite(total)) r.total = total; }
        else {
          if (!Number.isFinite(total)) return;
          r.total = Math.max(-20, Math.min(99, total)); if (nat >= 1 && nat <= 20) r.nat = nat;
          if (m.k === "save") r.ok = r.total >= c.dc;
          else { const ac = tok ? armorOf(tok, sheet) : null; r.crit = nat === 20; r.ok = nat === 20 ? true : nat === 1 ? false : ac == null ? null : r.total >= ac; }
        }
        const was = c.r[i]; c.r[i] = r; if (m.k === "hit" && was && !!was.crit !== !!r.crit) delete c.dmg[i];
      }
      if (spellWaits(c).length) broadcast(sockets, { t: "spell", c });
      await trySpell(store, sockets, c);
      return;
    }
    case "spelldrop": { // called off before it went off
      if (!okId(m.id)) return; const c = await store.get("spell:" + m.id); if (!c || c.done) return;
      if (c.pid !== me.pid && !isDM(await getMeta(store), me)) return;
      await store.delete("spell:" + m.id); broadcast(sockets, { t: "spelldrop", id: m.id, back: true, by: me.name });
      return;
    }
    case "spellundo": { // the DM takes back what a spell did to hit points
      if (!okId(m.id)) return; const c = await store.get("spell:" + m.id); if (!c || !c.done || !isObj(c.undo)) return;
      if (!isDM(await getMeta(store), me)) return deny(ws, "Only the DM can take that back.");
      for (const [id, u] of Object.entries(c.undo)) {
        const tok = await store.get("tok:" + id); if (tok && u.hp && Number.isFinite(Number(tok.hp))) { tok.hp = Number(tok.hp) - u.hp; await store.put("tok:" + id, tok); broadcast(sockets, { t: "tok", id, data: tok }); }
        if (u.temp) { const sh = await store.get("sheet:" + id); if (sh) { sh.temp = (Number(sh.temp) || 0) + u.temp; await store.put("sheet:" + id, sh); broadcast(sockets, { t: "sheet", id, data: sh }); } }
      }
      await store.delete("spell:" + m.id); broadcast(sockets, { t: "spellundone", id: m.id, n: c.n });
      return;
    }
    case "ruler": {
      // someone's measuring: show everyone else their ruler (nothing is stored)
      const rid_ = typeof m.id === "string" && /^[A-Za-z0-9]{1,24}$/.test(m.id) ? m.id : undefined; // a locked ruler has its own id
      if (m.end) { broadcast(sockets, { t: "ruler", from: me.id, id: rid_, end: true }, ws); return; }
      const pt = (p) => isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 1e5 && Math.abs(p.y) < 1e5;
      if (!pt(m.a) || !pt(m.b)) return;
      broadcast(sockets, { t: "ruler", from: me.id, a: { x: m.a.x, y: m.a.y }, b: { x: m.b.x, y: m.b.y }, s: m.s === "circle" ? "circle" : "line",
        r: ["five", "alt", "exact"].includes(m.r) ? m.r : "five", color: me.color, name: me.name, id: rid_, pin: !!m.pin }, ws);
      return;
    }
    case "ping": {
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
      broadcast(sockets, { t: "ping", x: m.x, y: m.y, color: me.color, name: me.name });
      return;
    }
  }
}

// ---------------- backups (DM only) ----------------
// `imgs` offers: list() -> [id], get(id) -> {type, bytes: Uint8Array} | null, put(id, type, bytes).
const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };

async function dmFromKey(store, key) {
  if (typeof key !== "string" || !/^[0-9a-f]{32,64}$/.test(key)) return false;
  const meta = await getMeta(store);
  return meta.dm.includes(await pidOf(key));
}

export async function exportTable(store, imgs, key) {
  if (!(await dmFromKey(store, key))) return { status: 403, body: { error: "Only the DM can download a backup." } };
  const snap = await snapshot(store);
  const used = new Set();
  for (const t of Object.values(snap.tokens)) if (okId(t.img)) used.add(t.img);
  for (const m of Object.values(snap.maps)) if (okId(m.img)) used.add(m.img);
  const images = {};
  for (const id of used) { const im = await imgs.get(id); if (im) images[id] = { type: im.type, data: b64(im.bytes) }; }
  return { status: 200, body: { app: "battle-map", version: 1, exportedAt: new Date().toISOString(), game: snap.game, tokens: snap.tokens, maps: snap.maps, fog: snap.fog, env: snap.env, draws: snap.draws, sheets: snap.sheets, rolls: snap.rolls, images } };
}

export async function restoreTable(store, imgs, key, data, sockets) {
  if (!(await dmFromKey(store, key))) return { status: 403, body: { error: "Only the DM can restore a backup." } };
  if (!isObj(data) || data.app !== "battle-map" || !isObj(data.tokens) || !isObj(data.maps)) return { status: 400, body: { error: "That file isn't a Battle Map backup." } };
  // images first, so nothing points at a missing picture
  for (const [id, im] of Object.entries(isObj(data.images) ? data.images : {})) {
    if (!okId(id) || !isObj(im) || !/^image\/(png|jpeg|webp|gif)$/.test(im.type) || typeof im.data !== "string") continue;
    if (!(await imgs.get(id))) await imgs.put(id, im.type, unb64(im.data));
  }
  for (const prefix of ["tok:", "map:", "fog:", "env:", "draw:", "sheet:", "spell:"]) for (const k of (await store.list(prefix)).keys()) await store.delete(k);
  { let k = 0; for (const [id, d] of Object.entries(isObj(data.draws) ? data.draws : {})) { const c = okId(id) && cleanDraw(d, isObj(d) && typeof d.by === "string" ? d.by : null); if (c && k++ < MAX_DRAWS) await store.put("draw:" + id, c); } }
  for (const [id, sh] of Object.entries(isObj(data.sheets) ? data.sheets : {})) if (okId(id) && isObj(data.tokens[id]) && isObj(sh) && JSON.stringify(sh).length <= 28000) await store.put("sheet:" + id, sh);
  let n = 0;
  for (const [id, t] of Object.entries(data.tokens)) if (okId(id) && isObj(t) && n++ < MAX_TOKENS) await store.put("tok:" + id, t);
  n = 0;
  for (const [id, m] of Object.entries(data.maps)) if (okId(id) && isObj(m) && n++ < MAX_MAPS) await store.put("map:" + id, m);
  n = 0;
  for (const [k, b] of Object.entries(isObj(data.fog) ? data.fog : {})) if (FOG_KEY.test(k) && FOG_BITS.test(b) && n++ < MAX_FOG_CHUNKS) await store.put("fog:" + k, b);
  n = 0;
  for (const [type, chunks] of Object.entries(isObj(data.env) ? data.env : {})) {
    if (!ENV_TYPES.has(type) || !isObj(chunks)) continue;
    for (const [k, b] of Object.entries(chunks)) if (FOG_KEY.test(k) && FOG_BITS.test(b) && n++ < MAX_ENV_CHUNKS) await store.put(`env:${type}:${k}`, b);
  }
  await store.put("game", isObj(data.game) ? data.game : {});
  await store.put("rolls", Array.isArray(data.rolls) ? data.rolls.slice(0, MAX_ROLLS) : []);
  broadcast(sockets, { t: "reload" }); // everyone reloads into the restored table
  return { status: 200, body: { ok: true } };
}
