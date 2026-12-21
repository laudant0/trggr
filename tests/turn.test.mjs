import { test } from "node:test";
import { strict as assert } from "node:assert";
import { handler } from "../netlify/functions/turn.mjs";

const originalFetch = globalThis.fetch;
const originalKeyId = process.env.TURN_KEY_ID;
const originalApiToken = process.env.TURN_KEY_API_TOKEN;

test("TURN credentials require a signed-in Supabase session", async () => {
  let fetchCount = 0;
  globalThis.fetch = async () => { fetchCount++; throw new Error("Unexpected request"); };
  try {
    const response = await handler({ httpMethod: "POST", headers: {} });
    assert.equal(response.statusCode, 401);
    assert.equal(JSON.parse(response.body).error, "sign_in_required");
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TURN credentials are generated server-side and returned without the API token", async () => {
  process.env.TURN_KEY_ID = "test-key-id";
  process.env.TURN_KEY_API_TOKEN = "server-only-token";
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith("/auth/v1/user")) return { ok: true };
    return {
      ok: true,
      json: async () => ({
        iceServers: [{ urls: ["turn:turn.example:3478"], username: "temporary", credential: "short-lived" }]
      })
    };
  };
  try {
    const response = await handler({
      httpMethod: "POST",
      headers: { authorization: "Bearer supabase-access-token" }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body).iceServers, [
      { urls: ["turn:turn.example:3478"], username: "temporary", credential: "short-lived" }
    ]);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].options.headers.Authorization, "Bearer supabase-access-token");
    assert.equal(requests[1].options.headers.Authorization, "Bearer server-only-token");
    assert.equal(JSON.parse(requests[1].options.body).ttl, 3600);
    assert.ok(!response.body.includes("server-only-token"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKeyId === undefined) delete process.env.TURN_KEY_ID;
    else process.env.TURN_KEY_ID = originalKeyId;
    if (originalApiToken === undefined) delete process.env.TURN_KEY_API_TOKEN;
    else process.env.TURN_KEY_API_TOKEN = originalApiToken;
  }
});

test("TURN credentials fail clearly when server configuration is missing", async () => {
  delete process.env.TURN_KEY_ID;
  delete process.env.TURN_KEY_API_TOKEN;
  globalThis.fetch = async () => ({ ok: true });
  try {
    const response = await handler({
      httpMethod: "POST",
      headers: { authorization: "Bearer supabase-access-token" }
    });
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).error, "voice_relay_not_configured");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKeyId !== undefined) process.env.TURN_KEY_ID = originalKeyId;
    if (originalApiToken !== undefined) process.env.TURN_KEY_API_TOKEN = originalApiToken;
  }
});
