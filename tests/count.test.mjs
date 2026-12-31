import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/count.mjs";

function mockRes() {
  return {
    headers: {}, code: 200, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

// Tiny stand-in for the Upstash REST pipeline endpoint.
function fakeRedis(store = {}) {
  process.env.KV_REST_API_URL = "https://redis.test";
  process.env.KV_REST_API_TOKEN = "t";
  process.env.VERCEL_ENV = "production";
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://redis.test/pipeline");
    assert.equal(init.headers.Authorization, "Bearer t");
    const out = JSON.parse(init.body).map(([cmd, ...keys]) => {
      if (cmd === "INCR") return { result: (store[keys[0]] = (store[keys[0]] || 0) + 1) };
      if (cmd === "MGET") return { result: keys.map(k => (k in store ? String(store[k]) : null)) };
      return { error: "unknown" };
    });
    return { ok: true, json: async () => out };
  };
  return store;
}

async function call(req) {
  const res = mockRes();
  await handler(req, res);
  return res;
}

test("GET returns zeros for an empty database", async () => {
  fakeRedis();
  const res = await call({ method: "GET" });
  assert.deepEqual(res.body, { visitors: 0, creators: 0 });
  assert.equal(res.headers["cache-control"], "no-store");
});

test("each event increments only its own total", async () => {
  fakeRedis();
  await call({ method: "POST", query: { event: "visit" } });
  await call({ method: "POST", query: { event: "visit" } });
  const res = await call({ method: "POST", query: { event: "photo" } });
  assert.deepEqual(res.body, { visitors: 2, creators: 1 });
});

test("unknown events are rejected without writing", async () => {
  const store = fakeRedis();
  for (const event of ["nope", "toString", undefined]) {
    assert.equal((await call({ method: "POST", query: { event } })).code, 400);
  }
  assert.deepEqual(store, {});
});

test("other methods are rejected", async () => {
  fakeRedis();
  assert.equal((await call({ method: "DELETE" })).code, 405);
});

test("preview deployments do not touch the live totals", async () => {
  const store = fakeRedis();
  process.env.VERCEL_ENV = "preview";
  await call({ method: "POST", query: { event: "visit" } });
  assert.deepEqual(Object.keys(store), ["photobooth:preview:visitors"]);
});

test("503 when no database is connected or it fails", async () => {
  fakeRedis();
  globalThis.fetch = async () => { throw new Error("down"); };
  assert.equal((await call({ method: "GET" })).code, 503);
  fakeRedis();
  globalThis.fetch = async () => ({ ok: true, json: async () => [{ error: "ERR quota" }] });
  assert.equal((await call({ method: "GET" })).code, 503);
  delete process.env.KV_REST_API_URL;
  assert.equal((await call({ method: "GET" })).code, 503);
});
