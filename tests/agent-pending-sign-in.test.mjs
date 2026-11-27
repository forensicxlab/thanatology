import assert from "node:assert/strict";
import test from "node:test";
import { trackPendingSignIn } from "../src/components/settings/pendingSignIn.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("cancel during browser setup waits for the request and cleans it up once", async () => {
  const start = deferred();
  const calls = [];
  const pending = trackPendingSignIn(start.promise, async (id) => { calls.push(id); return true; });
  let cancelled = false;
  const cancellation = pending.cancel();
  cancellation.then(() => { cancelled = true; });
  assert.equal(pending.cancel(), cancellation);
  await Promise.resolve();
  assert.equal(cancelled, false);
  assert.deepEqual(calls, []);
  start.resolve({ requestId: "request-one" });
  assert.equal(await cancellation, true);
  assert.deepEqual(calls, ["request-one"]);
});

test("failed setup settles cleanup without attempting to cancel another request", async () => {
  const start = deferred();
  const pending = trackPendingSignIn(start.promise, async () => { assert.fail("no request was created"); });
  const cancellation = pending.cancel();
  start.reject(new Error("Browser could not open"));
  assert.equal(await cancellation, true);
});

test("late cleanup from an old mount stays bound to its own sign-in", async () => {
  const oldStart = deferred();
  const newStart = deferred();
  const calls = [];
  const cancel = async (id) => { calls.push(id); return false; };
  const oldPending = trackPendingSignIn(oldStart.promise, cancel);
  const newPending = trackPendingSignIn(newStart.promise, cancel);
  const oldCancellation = oldPending.cancel();
  newStart.resolve({ requestId: "new-request" });
  await newPending.ready;
  oldStart.resolve({ requestId: "old-request" });
  assert.equal(await oldCancellation, false);
  assert.deepEqual(calls, ["old-request"]);
});
