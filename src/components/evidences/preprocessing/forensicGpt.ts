import type { Partitions } from "../../../dbutils/types";

export type GptCopySource = "primary" | "backup";
export interface GptExtentView {
  start_bytes: string;
  length_bytes: string;
  sector_size: string;
}
export interface GptObservation {
  slot: number;
  name: string;
  partition_guid: string;
  partition_type_guid: string;
  description: string;
  starting_lba: string;
  ending_lba: string;
  attributes: string;
  extent: GptExtentView | null;
  issues: string[];
}
interface Checksum {
  status: "valid" | "invalid" | "not_checked";
  stored: number | null;
  computed: number | null;
}
export interface GptCopyView {
  source: GptCopySource;
  header_lba: string;
  header: Record<string, unknown> | null;
  header_checksum: Checksum;
  entry_array_checksum: Checksum;
  integrity_valid: boolean;
  entries: GptObservation[];
}
export interface GptInspectionView {
  source_schema: string;
  status: "complete" | "completed_with_issues";
  fingerprint: string;
  image_size_bytes: string;
  sector_size: string;
  selected_source: GptCopySource | null;
  copies: GptCopyView[];
  issues: {
    code: string;
    source: GptCopySource | null;
    slot: number | null;
    related_slot: number | null;
    message: string;
  }[];
}
export interface ForensicSelection {
  source: GptCopySource;
  slot: number;
  partition_guid: string;
  fvek?: string;
}
export interface GptProbeResult {
  source: GptCopySource;
  slot: number;
  partition_guid: string;
  filesystem: string | null;
  error: string | null;
  needs_fvek: boolean;
}
export type ForensicRequest = { action: "inspect" } | {
  action: "probe" | "save";
  fingerprint: string;
  selections: ForensicSelection[];
};
export type ForensicResponse =
  | { kind: "inspection"; report: GptInspectionView }
  | { kind: "probed"; results: GptProbeResult[] }
  | { kind: "saved"; partition_ids: number[]; results: GptProbeResult[] };

export function observationKey(source: GptCopySource, slot: number): string {
  return `${source}:${slot}`;
}

export function hexAddress(value: string): string {
  return `0x${BigInt(value).toString(16).toUpperCase()}`;
}

export function compareWideNumbers(a: string | null, b: string | null): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  const first = BigInt(a), second = BigInt(b);
  return first < second ? -1 : first > second ? 1 : 0;
}

export function hasUsablePartitions(partitions: Partitions | undefined): boolean {
  const selectableMbr = (type: number) => ![0, 0xee, 0x05, 0x0f, 0x85].includes(type);
  return Boolean(partitions?.gpt?.partition_entries.length
    || partitions?.mbr?.partition_table.some(p => selectableMbr(p.partition_type))
    || partitions?.ebr?.some(ebr => ebr.partition_table.some(p => selectableMbr(p.partition_type))));
}

export function selectedObservations(
  report: GptInspectionView,
  selected: ReadonlySet<string>,
  keys: Readonly<Record<string, string>>,
): ForensicSelection[] {
  const copy = report.copies.find(copy => copy.source === report.selected_source);
  return copy?.entries.filter(entry => entry.extent && selected.has(observationKey(copy.source, entry.slot)))
    .map(entry => ({
      source: copy.source, slot: entry.slot, partition_guid: entry.partition_guid,
      ...(keys[observationKey(copy.source, entry.slot)] ? { fvek: keys[observationKey(copy.source, entry.slot)] } : {}),
    })) ?? [];
}

export function readableSelections(selections: ForensicSelection[], results: GptProbeResult[]): ForensicSelection[] {
  const readable = new Set(results.filter(result => result.filesystem)
    .map(result => `${observationKey(result.source, result.slot)}:${result.partition_guid}`));
  return selections.filter(selection => readable.has(
    `${observationKey(selection.source, selection.slot)}:${selection.partition_guid}`,
  ));
}
