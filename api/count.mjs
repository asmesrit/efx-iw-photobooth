// Shared totals for the photo booth, kept in Upstash Redis (connected through Vercel).
// GET  /api/count              -> { visitors, creators }
// POST /api/count?event=visit  -> adds one visitor, returns the totals
// POST /api/count?event=photo  -> adds one person who made a photo, returns the totals
const FIELDS = new Map([["visit", "visitors"], ["photo", "creators"]]);

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const field = req.method === "POST" ? FIELDS.get(req.query?.event) : null;
  if (field === undefined) return res.status(400).json({ error: "Unknown event" });

  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return res.status(503).json({ error: "Counter is not connected" });

  // Preview deployments keep their own totals so testing never inflates the live ones.
  const key = name => `photobooth:${process.env.VERCEL_ENV || "development"}:${name}`;
  const commands = [["MGET", key("visitors"), key("creators")]];
  if (field) commands.unshift(["INCR", key(field)]);

  try {
    const r = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`Redis responded ${r.status}`);
    const results = await r.json();
    const failed = results.find(x => x.error);
    if (failed) throw new Error(failed.error);
    const [visitors, creators] = results.at(-1).result.map(v => Number(v) || 0);
    return res.status(200).json({ visitors, creators });
  } catch (err) {
    console.error("Counter failed:", err.message);
    return res.status(503).json({ error: "Counter unavailable" });
  }
}
