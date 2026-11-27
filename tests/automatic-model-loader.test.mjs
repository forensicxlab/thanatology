import assert from "node:assert/strict";
import test from "node:test";
import { createAutomaticModelLoader } from "../src/components/settings/automaticModelLoader.ts";

const connection = () => ({
  provider: "openai", auth_mode: "subscription", account_id: "synthetic-account",
  endpoint: "https://api.example.test/v1", api_key: "", model: "model-one",
  runtime_path: null, enable_text_specialist: false, enable_image_specialist: false,
  enable_audio_specialist: false, batch_size: 10,
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("concurrent automatic consumers share one request and release its successful result", async () => {
  const pending = deferred();
  let calls = 0;
  const load = createAutomaticModelLoader(() => { calls += 1; return pending.promise; });
  const first = load(connection(), 0);
  const second = load({ ...connection(), model: "model-two" }, 0);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  const models = [{ id: "model-one" }];
  pending.resolve(models);
  assert.equal(await first, models);
  assert.equal(await second, models);
  const subsequent = load(connection(), 0);
  assert.notEqual(subsequent, first);
  await subsequent;
  assert.equal(calls, 2);
});

test("a failed automatic request is shared and released without retrying", async () => {
  const pending = deferred();
  let calls = 0;
  const load = createAutomaticModelLoader(() => {
    calls += 1;
    return calls === 1 ? pending.promise : Promise.resolve([]);
  });
  const first = load(connection(), 0);
  const second = load(connection(), 0);
  assert.equal(first, second);
  const failure = assert.rejects(first, /synthetic failure/);
  pending.reject(new Error("synthetic failure"));
  await failure;
  assert.equal(calls, 1);
  await load(connection(), 0);
  assert.equal(calls, 2);
});

test("different connection fields and revisions do not share in-flight requests", async () => {
  const pending = deferred();
  let calls = 0;
  const load = createAutomaticModelLoader(() => { calls += 1; return pending.promise; });
  const original = load(connection(), 0);
  const variants = [
    { provider: "mistral" }, { auth_mode: "api_key" }, { account_id: "other-account" },
    { endpoint: "https://other.example.test/v1" }, { api_key: "synthetic-key" },
  ].map((change) => load({ ...connection(), ...change }, 0));
  variants.push(load(connection(), 1));
  assert.equal(new Set([original, ...variants]).size, 7);
  await Promise.resolve();
  assert.equal(calls, 7);
  pending.resolve([]);
  await Promise.all([original, ...variants]);
});

test("the request uses a captured connection and never mutates caller state", async () => {
  const config = connection();
  let captured;
  const load = createAutomaticModelLoader(async (value) => { captured = value; return []; });
  const pending = load(config, 0);
  config.account_id = "changed-after-request";
  await pending;
  assert.equal(captured.account_id, "synthetic-account");
  assert.equal(config.account_id, "changed-after-request");
  assert.notEqual(captured, config);
});

test("synchronous callback failure also releases the pending request", async () => {
  let calls = 0;
  const load = createAutomaticModelLoader(() => {
    calls += 1;
    if (calls === 1) throw new Error("synthetic synchronous failure");
    return Promise.resolve([]);
  });
  await assert.rejects(load(connection(), 0), /synthetic synchronous failure/);
  await load(connection(), 0);
  assert.equal(calls, 2);
});
