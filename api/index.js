// Shared game data on Vercel, stored in Upstash Redis (free) through its REST API. No packages needed.
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const PIN = process.env.ADMIN_PIN || "2026";
const COLS = ["rps", "wins", "taps", "ttt", "cfg"];
const redis = async cmd => {
  const r = await fetch(URL_, { method: "POST", headers: { Authorization: "Bearer " + TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json(); if (j.error) throw new Error(j.error); return j.result;
};
module.exports = async (req, res) => {
  const url = new URL(req.url, "http://x"), p = url.pathname.split("/").filter(Boolean);
  const send = (c, o) => { res.setHeader("Cache-Control", "no-store"); res.status(c).json(o); };
  try {
    if (!URL_ || !TOKEN) return send(500, { error: "database not connected" });
    if (!COLS.includes(p[2])) return send(404, { error: "not found" });
    const key = "lm:" + p[2], pinOk = url.searchParams.get("pin") === PIN;
    if (req.method === "DELETE" && p[1] === "col") { if (!pinOk) return send(403, { error: "wrong pin" }); await redis(["DEL", key]); return send(200, { ok: true }); }
    if (p[1] === "col") { const a = (await redis(["HGETALL", key])) || [], docs = []; for (let i = 0; i < a.length; i += 2) docs.push({ id: a[i], data: JSON.parse(a[i + 1]) }); return send(200, { docs }); }
    if (p[1] === "doc" && /^[A-Za-z0-9_-]{1,40}$/.test(p[3] || "")) {
      if (req.method === "GET") { const v = await redis(["HGET", key, p[3]]); return send(200, { data: v ? JSON.parse(v) : null }); }
      if (req.method === "PUT") {
        if (p[2] === "cfg" && !pinOk) return send(403, { error: "wrong pin" });
        const j = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
        if (!j || !j.data || typeof j.data !== "object") return send(400, { error: "bad request" });
        let d = j.data; if (j.merge) { const v = await redis(["HGET", key, p[3]]); d = Object.assign({}, v ? JSON.parse(v) : {}, d); }
        await redis(["HSET", key, p[3], JSON.stringify(d)]); return send(200, { ok: true });
      }
    }
    send(404, { error: "not found" });
  } catch (e) { send(500, { error: String(e.message || e) }); }
};
