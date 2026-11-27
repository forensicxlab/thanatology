import assert from "node:assert/strict";
import test from "node:test";
import { coverageLabel } from "../src/dbutils/coverage.ts";
test("partial, unknown and cancelled assessments never display successful completion", () => {
  assert.match(coverageLabel({ state: "completed_with_issues", issueCount: 98 }), /98.*diagnostics/);
  assert.match(coverageLabel({ state: "cancelled", issueCount: 1 }), /cancelled.*retained/);
  assert.match(coverageLabel({ state: "stopped", issueCount: 0 }), /stopped.*retained/);
  assert.match(coverageLabel({ state: "failed", issueCount: 0 }), /stopped/);
  assert.match(coverageLabel(null), /unreported/);
  assert.match(coverageLabel({ state: "complete", issueCount: 0 }), /completed/);
});
