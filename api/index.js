// Shared game data on Vercel, stored in Upstash Redis (free) through its REST API. No packages needed.
const crypto = require("crypto");
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const PIN = process.env.ADMIN_PIN || "2026";
const COLS = ["rps", "wins", "taps", "ttt", "cfg", "swap"];   // swap = the Gift Swap board
const WK = "lm:wolf", TK = "lm:wtok";   // werewolf secrets: never readable through /col or /doc
const redis = async cmd => {
  const r = await fetch(URL_, { method: "POST", headers: { Authorization: "Bearer " + TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json(); if (j.error) throw new Error(j.error); return j.result;
};
// writes also bump a small version number, so phones only download a list again when it changed
const VK = "lm:ver";
const pipe = async cmds => {
  const r = await fetch(URL_ + "/pipeline", { method: "POST", headers: { Authorization: "Bearer " + TOKEN }, body: JSON.stringify(cmds) });
  const j = await r.json(); if (!Array.isArray(j)) throw new Error(j.error || "pipeline failed");
  j.forEach(x => { if (x.error) throw new Error(x.error); }); return j.map(x => x.result);
};
const bump = c => ["HINCRBY", VK, c, "1"];
const getJ = async (k, f) => { const v = await redis(["HGET", k, f]); return v ? JSON.parse(v) : null; };
const bodyOf = req => { const j = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body; return j && typeof j === "object" ? j : {}; };
const isId = v => Number.isInteger(v) && v >= 0 && v < 1000;

// Werewolf: the server deals the roles, and each phone can only ask for its own role.
async function wolf(a, req, pinOk, send){
  const b = req.method === "POST" ? bodyOf(req) : {};
  if (a === "deal") {   // host: deal secret roles at random
    if (!pinOk) return send(403, { error: "wrong pin" });
    const pl = Array.isArray(b.pl) ? [...new Set(b.pl)].filter(isId) : [], n = pl.length, w = Math.min(Math.max(1, b.w | 0), Math.ceil(n / 2) - 1);
    if (n < 4 || !b.gid) return send(400, { error: "need at least 4 players" });
    for (let i = n - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [pl[i], pl[j]] = [pl[j], pl[i]]; }
    // seers and doctors: the host's choice, or Auto (1 seer from 6 players, 1 doctor from 7)
    const cnt = (v, auto) => Number.isInteger(v) && v >= 0 ? v : auto;
    const se = Math.min(cnt(b.s, n >= 6 ? 1 : 0), n - w - 1), dc = Math.min(cnt(b.d, n >= 7 ? 1 : 0), n - w - 1 - se);
    const roles = {}; pl.forEach((id, k) => roles[id] = k < w ? "W" : k < w + se ? "S" : k < w + se + dc ? "D" : "V");
    await pipe([["DEL", WK], ["HSET", WK, "g", JSON.stringify({ gid: String(b.gid), roles })], bump("wolf")]);
    return send(200, { gid: String(b.gid), roles, acts: {} });
  }
  if (a === "all") {   // host: everything, to run the game
    if (!pinOk) return send(403, { error: "wrong pin" });
    const arr = (await redis(["HGETALL", WK])) || [], out = { gid: null, roles: {}, acts: {} };
    for (let i = 0; i < arr.length; i += 2) {
      if (arr[i] === "g") Object.assign(out, JSON.parse(arr[i + 1]));
      else if (arr[i].startsWith("a:")) { const [, key, p] = arr[i].split(":"); (out.acts[key] = out.acts[key] || {})[p] = +arr[i + 1]; }
    }
    return send(200, out);
  }
  if (a === "unlock") {   // host: let people open their role on a new phone
    if (!pinOk) return send(403, { error: "wrong pin" });
    await redis(["DEL", TK]); return send(200, { ok: true });
  }
  if (a === "me" || a === "act") {
    const g = await getJ(WK, "g"), p = b.p, tok = String(b.tok || "");
    if (!g || g.gid !== String(b.gid)) return send(409, { error: "no game" });
    if (!isId(p) || !g.roles[p]) return send(404, { error: "not playing" });
    if (!/^[a-f0-9]{16,64}$/.test(tok)) return send(400, { error: "bad token" });
    // the first phone that opens a name owns it, so nobody can peek at someone else's role
    if (!(await redis(["HSETNX", TK, String(p), tok])) && (await redis(["HGET", TK, String(p)])) !== tok) return send(403, { error: "opened on another phone" });
    const role = g.roles[p];
    if (a === "me") return send(200, { role, wolves: role === "W" ? Object.keys(g.roles).filter(i => g.roles[i] === "W" && +i !== p).map(Number) : [] });
    const L = await getJ("lm:cfg", "live"), t = b.t;
    if (!L || L.mode !== "wolf" || L.gid !== g.gid || L.ph !== "night") return send(409, { error: "not night time" });
    if (L.nend && Date.now() > L.nend + 5000) return send(409, { error: "time is up for tonight" });   // a few seconds of grace for phone clocks
    const up = i => (L.pl || []).includes(i) && !(L.dead || []).includes(i), key = "n" + L.r, f = "a:" + key + ":" + p;
    if (!"WSD".includes(role) || !up(p)) return send(403, { error: "you cannot act tonight" });
    if (!isId(t) || !up(t) || (role === "W" && g.roles[t] === "W") || (role === "S" && t === p)) return send(400, { error: "bad target" });
    if (role === "S") { const old = await redis(["HGET", WK, f]); if (old != null) return send(200, { t: +old, wolf: g.roles[old] === "W", locked: true }); }
    await pipe([["HSET", WK, f, String(t)], bump("wolf")]);
    return send(200, role === "S" ? { t, wolf: g.roles[t] === "W" } : { t });
  }
  send(404, { error: "not found" });
}

module.exports = async (req, res) => {
  const url = new URL(req.url, "http://x"), p = url.pathname.split("/").filter(Boolean);
  const send = (c, o) => { res.setHeader("Cache-Control", "no-store"); res.status(c).json(o); };
  try {
    if (!URL_ || !TOKEN) return send(500, { error: "database not connected" });
    const pinOk = url.searchParams.get("pin") === PIN;
    if (p[1] === "ver") {   // tiny check that every phone makes; the CDN may share one answer for a second
      const a = (await redis(["HGETALL", VK])) || [], v = {}; for (let i = 0; i < a.length; i += 2) v[a[i]] = +a[i + 1];
      res.setHeader("Cache-Control", "no-store"); res.setHeader("Vercel-CDN-Cache-Control", "max-age=1"); return res.status(200).json({ v });
    }
    if (p[1] === "wolf") return await wolf(p[2], req, pinOk, send);
    if (p[1] === "reset" && req.method === "POST") {   // admin: wipe every game, player and gift record for a fresh start; keeps the guest list and gift numbers (cfg "state")
      if (!pinOk) return send(403, { error: "wrong pin" });
      await pipe([["DEL", "lm:rps", "lm:wins", "lm:taps", "lm:ttt", "lm:swap", WK, TK], ["HDEL", "lm:cfg", "ping", "wfdone"], ["HSET", "lm:cfg", "live", JSON.stringify({ mode: "none" })],
        ...COLS.map(bump), bump("wolf")]);
      return send(200, { ok: true });
    }
    if (!COLS.includes(p[2])) return send(404, { error: "not found" });
    const key = "lm:" + p[2];
    if (req.method === "DELETE" && p[1] === "col") { if (!pinOk) return send(403, { error: "wrong pin" }); await pipe([["DEL", key], bump(p[2])]); return send(200, { ok: true }); }
    if (p[1] === "col") { const a = (await redis(["HGETALL", key])) || [], docs = []; for (let i = 0; i < a.length; i += 2) docs.push({ id: a[i], data: JSON.parse(a[i + 1]) }); return send(200, { docs }); }
    if (p[1] === "doc" && /^[A-Za-z0-9_-]{1,40}$/.test(p[3] || "")) {
      if (req.method === "GET") { const v = await redis(["HGET", key, p[3]]); return send(200, { data: v ? JSON.parse(v) : null }); }
      if (req.method === "PUT") {
        if (p[2] === "cfg" && !pinOk) return send(403, { error: "wrong pin" });
        const j = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
        if (!j || !j.data || typeof j.data !== "object") return send(400, { error: "bad request" });
        let d = j.data; if (j.merge) { const v = await redis(["HGET", key, p[3]]); d = Object.assign({}, v ? JSON.parse(v) : {}, d); }
        await pipe([["HSET", key, p[3], JSON.stringify(d)], bump(p[2])]); return send(200, { ok: true });
      }
    }
    send(404, { error: "not found" });
  } catch (e) { send(500, { error: String(e.message || e) }); }
};
