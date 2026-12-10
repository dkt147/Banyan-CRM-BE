/*
 * Xero OAuth scopes (follow-up 10 Dec): granular default list, XERO_SCOPES override. No calls to Xero.
 *   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/banyan_xero_scopes_test node --test tests/xero-scopes.test.js
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.JWT_ACCESS_SECRET ||= "xs-test-access";
process.env.JWT_REFRESH_SECRET ||= "xs-test-refresh";
process.env.MONGODB_URI ||= process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:1/unused";
process.env.NODE_ENV = "development";
process.env.PUBLIC_API_URL = "";
process.env.PORT = "5000";
process.env.XERO_CLIENT_ID = "xero-test-client";
process.env.XERO_CLIENT_SECRET = "xero-test-secret";
process.env.XERO_SCOPES = "";
process.env.INTEGRATION_OAUTH_STATE_SECRET = "xs-state-secret";
process.env.INTEGRATION_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input?.url || input));
  if (url.hostname !== "127.0.0.1") throw new Error(`Unexpected outbound call to ${url.hostname}`);
  return realFetch(input, init);
};

const DEFAULT = "openid profile email accounting.invoices accounting.contacts accounting.settings offline_access";
const { xeroScopes, DEFAULT_XERO_SCOPES } = await import("../src/controllers/integrationOAuth.controller.js");
const { env } = await import("../src/config/env.js");

test("xeroScopes: granular default when unset; space-separated override", () => {
  assert.equal(xeroScopes("").join(" "), DEFAULT);
  assert.equal(xeroScopes(undefined).join(" "), DEFAULT);
  assert.equal(xeroScopes("   ").join(" "), DEFAULT);
  assert.ok(!DEFAULT_XERO_SCOPES.includes("accounting.transactions"));
  assert.deepEqual(xeroScopes("  openid offline_access\taccounting.invoices.read "), ["openid", "offline_access", "accounting.invoices.read"]);
});

const TEST_URI = process.env.TEST_MONGODB_URI;
const skip = !TEST_URI ? "TEST_MONGODB_URI not set" : !/test/i.test(new URL(TEST_URI).pathname) ? "database name must contain 'test'" : false;
let mongoose, server, base, token;

before(async () => {
  if (skip) return;
  process.env.MONGODB_URI = TEST_URI;
  mongoose = (await import("mongoose")).default;
  await mongoose.connect(TEST_URI);
  await mongoose.connection.dropDatabase();
  const app = (await import("../src/app.js")).default;
  const { User } = await import("../src/models/User.js");
  const { Workspace } = await import("../src/models/Workspace.js");
  const { signAccessToken } = await import("../src/utils/tokens.js");
  const ws = new mongoose.Types.ObjectId();
  const user = await User.create({ workspaceId: ws, name: "Admin", email: "admin@xs.test", passwordHash: "x", role: "admin" });
  await Workspace.create({ _id: ws, name: "W", slug: "xero-scopes-test", createdBy: user._id });
  token = signAccessToken(user);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  if (skip) return;
  server?.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const authorizeUrl = async () => {
  const r = await realFetch(`${base}/integrations/xero/connect`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  return new URL(j.data.authorizationUrl);
};

test("Xero authorise URL uses the default granular scopes, and XERO_SCOPES overrides them", { skip }, async () => {
  const url = await authorizeUrl();
  assert.equal(url.origin + url.pathname, "https://login.xero.com/identity/connect/authorize");
  assert.equal(url.searchParams.get("scope"), DEFAULT);
  assert.equal(url.searchParams.get("client_id"), "xero-test-client");

  const saved = env.XERO_SCOPES;
  try {
    env.XERO_SCOPES = "openid profile email accounting.invoices.read accounting.contacts accounting.settings offline_access";
    assert.equal((await authorizeUrl()).searchParams.get("scope"), env.XERO_SCOPES);
  } finally {
    env.XERO_SCOPES = saved;
  }
  assert.equal((await authorizeUrl()).searchParams.get("scope"), DEFAULT);
});
