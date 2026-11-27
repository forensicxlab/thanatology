import assert from "node:assert/strict";
import test from "node:test";
import { compareWideNumbers, hasUsablePartitions, hexAddress, selectedObservations, readableSelections } from "../src/components/evidences/preprocessing/forensicGpt.ts";

test("protective/empty MBR and extended containers do not hide the forensic suggestion", () => {
  const mbr = types => ({ mbr: { partition_table: types.map(partition_type => ({ partition_type })) } });
  assert.equal(hasUsablePartitions(undefined), false);
  assert.equal(hasUsablePartitions(mbr([0xee, 0, 0, 0])), false);
  assert.equal(hasUsablePartitions(mbr([5, 15, 133])), false);
  assert.equal(hasUsablePartitions(mbr([7])), true);
  assert.equal(hasUsablePartitions({ ebr: [{ partition_table: [{ partition_type: 7 }] }] }), true);
  assert.equal(hasUsablePartitions({ gpt: { partition_entries: [{ id: 3 }] } }), true);
});

test("hex display retains malformed u64 observations exactly", () => {
  assert.equal(hexAddress("18446744073709551615"), "0xFFFFFFFFFFFFFFFF");
  assert.equal(hexAddress("9007199254740993"), "0x20000000000001");
  assert.deepEqual(["18446744073709551615", "100", "9", "9007199254740993", null].sort(compareWideNumbers),
    ["9", "100", "9007199254740993", "18446744073709551615", null]);
});

test("only selected-copy extents become selectors and results match original identity", () => {
  const eligible = { slot: 3, partition_guid: "guid-3", extent: { start_bytes: "20480", length_bytes: "65536", sector_size: "512" } };
  const excluded = { slot: 0, partition_guid: "guid-0", extent: null };
  const report = { selected_source: "backup", copies: [
    { source: "primary", entries: [eligible] },
    { source: "backup", entries: [excluded, eligible] },
  ] };
  const selected = new Set(["primary:3", "backup:0", "backup:3", "backup:99"]);
  const selectors = selectedObservations(report, selected, { "backup:3": "public-test-key" });
  assert.deepEqual(selectors, [{ source: "backup", slot: 3, partition_guid: "guid-3", fvek: "public-test-key" }]);
  assert.deepEqual(readableSelections(selectors, [{ source: "primary", slot: 3, partition_guid: "guid-3", filesystem: "ext2" }]), []);
  assert.deepEqual(readableSelections(selectors, [{ source: "backup", slot: 3, partition_guid: "wrong", filesystem: "ext2" }]), []);
  assert.deepEqual(readableSelections(selectors, [{ source: "backup", slot: 3, partition_guid: "guid-3", filesystem: "ext2" }]), selectors);
  assert.deepEqual(selectedObservations({ ...report, selected_source: null }, selected, {}), []);
  assert.deepEqual(selectedObservations(report, new Set(), {}), []);
  assert.deepEqual(readableSelections(selectors, [{ source: "backup", slot: 3, partition_guid: "guid-3", filesystem: null, error: "unreadable" }]), []);
});
