// Mercado Pago sandbox vs production checkout URL choice.
// Current test credentials also start with APP_USR-, so detection must not
// rely on the token prefix alone.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  parseTestModeEnv, isTestUserPayload, chooseCheckoutUrl, detectMpTestMode,
} = require("../api/_lib");

const pref = {
  init_point: "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1",
  sandbox_init_point: "https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=1",
};

function fakeFetch(user, ok = true, status = 200) {
  return async (url, options) => {
    assert.equal(url, "https://api.mercadopago.com/users/me");
    assert.match(options.headers.Authorization, /^Bearer /);
    return { ok, status, json: async () => user };
  };
}

test("APP_USR- test credentials (test_user tag) use sandbox_init_point", async () => {
  const testMode = await detectMpTestMode({
    token: "APP_USR-test-account-token",
    envValue: "",
    fetchImpl: fakeFetch({ id: 123, nickname: "TESTUSER123", tags: ["test_user"] }),
  });
  assert.equal(testMode, true);
  assert.equal(chooseCheckoutUrl(pref, testMode), pref.sandbox_init_point);
});

test("APP_USR- production credentials use init_point", async () => {
  const testMode = await detectMpTestMode({
    token: "APP_USR-production-token",
    envValue: "",
    fetchImpl: fakeFetch({ id: 456, nickname: "ULTRAVIEW", tags: ["normal"] }),
  });
  assert.equal(testMode, false);
  assert.equal(chooseCheckoutUrl(pref, testMode), pref.init_point);
});

test("legacy TEST- token stays sandbox without calling the API", async () => {
  const testMode = await detectMpTestMode({
    token: "TEST-legacy-token",
    envValue: "",
    fetchImpl: async () => { throw new Error("must not be called"); },
  });
  assert.equal(testMode, true);
  assert.equal(chooseCheckoutUrl(pref, testMode), pref.sandbox_init_point);
});

test("MERCADOPAGO_TEST_MODE override wins both ways", async () => {
  assert.equal(parseTestModeEnv("true"), true);
  assert.equal(parseTestModeEnv("false"), false);
  assert.equal(parseTestModeEnv(""), null);
  assert.equal(await detectMpTestMode({
    token: "APP_USR-production-token", envValue: "true",
    fetchImpl: async () => { throw new Error("must not be called"); },
  }), true);
  assert.equal(await detectMpTestMode({
    token: "TEST-legacy-token", envValue: "false",
    fetchImpl: async () => { throw new Error("must not be called"); },
  }), false);
});

test("detection failure falls back to production, never breaks checkout", async () => {
  assert.equal(await detectMpTestMode({
    token: "APP_USR-production-token", envValue: "",
    fetchImpl: fakeFetch(null, false, 500),
  }), false);
  assert.equal(await detectMpTestMode({
    token: "APP_USR-production-token", envValue: "",
    fetchImpl: async () => { throw new Error("network down"); },
  }), false);
  assert.equal(chooseCheckoutUrl(pref, false), pref.init_point);
});

test("test account recognized by nickname/e-mail pattern too", () => {
  assert.equal(isTestUserPayload({ nickname: "test_user_123" }), true);
  assert.equal(isTestUserPayload({ email: "test_user_123@testuser.com" }), true);
  assert.equal(isTestUserPayload({ nickname: "ULTRAVIEW", tags: [] }), false);
  assert.equal(isTestUserPayload(null), false);
});

test("checkout no longer decides sandbox by token prefix alone", () => {
  const checkout = fs.readFileSync(path.join(__dirname, "..", "api", "checkout.js"), "utf8");
  assert.match(checkout, /detectMpTestMode\(\)/);
  assert.match(checkout, /chooseCheckoutUrl\(pref, testMode\)/);
  assert.doesNotMatch(checkout, /MP_TOKEN\.startsWith\("TEST-"\)/);
  const envExample = fs.readFileSync(path.join(__dirname, "..", ".env.example"), "utf8");
  assert.match(envExample, /MERCADOPAGO_TEST_MODE=/);
});
