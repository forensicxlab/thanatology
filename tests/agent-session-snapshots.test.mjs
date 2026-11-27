import assert from "node:assert/strict";
import test from "node:test";
import { mergeInvestigationProgress, mergeWorkspaceSnapshot } from "../src/components/windows/agent/sessionSnapshots.ts";

const progress = (revision, exported = revision, session = "test-session") => ({
  session_id: session, revision, exported_revision: exported,
});
const workspace = (revision, status = "running") => ({
  session: { session_id: "test-session", status, investigation: progress(revision), messages: [] },
  notesCount: 0,
});

test("an older full response cannot replace newer investigation progress", () => {
  const current = workspace(12);
  const incoming = { ...workspace(10, "idle"), notesCount: 2 };
  const merged = mergeWorkspaceSnapshot(current, incoming);
  assert.equal(merged.session.investigation, current.session.investigation);
  assert.equal(merged.session.status, "idle");
  assert.equal(merged.notesCount, 2);
  assert.equal(mergeWorkspaceSnapshot(current, workspace(13)).session.investigation.revision, 13);
});

test("progress is session-bound, monotonic and preserves the full workspace", () => {
  const current = workspace(12);
  assert.equal(mergeInvestigationProgress(null, progress(13)), null);
  assert.equal(mergeInvestigationProgress(current, progress(13, 13, "other-session")), current);
  assert.equal(mergeInvestigationProgress(current, progress(11)), current);
  assert.equal(mergeInvestigationProgress(current, progress(12)), current);
  const merged = mergeInvestigationProgress(current, progress(13));
  assert.equal(merged.session.investigation.revision, 13);
  assert.equal(merged.session.messages, current.session.messages);
  assert.equal(merged.session.status, "running");
});

test("export failure and repair remain observable at the same revision", () => {
  const failed = mergeInvestigationProgress(workspace(12), progress(12, -1));
  assert.equal(failed.session.investigation.exported_revision, -1);
  const repaired = mergeInvestigationProgress(failed, progress(12));
  assert.equal(repaired.session.investigation.exported_revision, 12);
});
