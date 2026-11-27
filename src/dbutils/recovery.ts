import { invoke } from "@tauri-apps/api/core";
import { getEvidenceDb } from "./db";

export type RecoveryStatus = "discovered" | "complete" | "partial" | "needs_input"
  | "missing_evidence" | "unsupported" | "authentication_failed" | "validation_failed"
  | "malformed" | "file_read" | "limit_exceeded" | "backend_unavailable" | "cancelled" | "persistence_failed";

export interface RecoverySource {
  role: string;
  path: string;
  system_file_id: number;
  fs_identifier: number;
  size_bytes: number;
  sha256: string | null;
  record_offsets: number[];
}
export type RecoveryOptionValue = string | boolean | number;
export interface RecoveryOptionSpec {
  name: string; label: string; description: string;
  value_type: "string" | "boolean" | "integer" | "secret";
  required: boolean; default: RecoveryOptionValue | null;
}
export interface RecoveryJob {
  scope: { evidence_id: number; partition_id: number };
  target_id: string;
  artifact_id: number;
  parser: string;
  application: string;
  primary_path: string;
  root_path: string;
  platform: "windows" | "macos" | "linux" | "unknown";
  inventory_run_id: number | null;
  status: RecoveryStatus;
  reason: string;
  credentials: { id: string; label: string; needed: boolean }[];
  inputs: (RecoveryOptionSpec & { reason: "missing" | "rejected" })[];
  option_specs: RecoveryOptionSpec[];
  parameters: Record<string, RecoveryOptionValue>;
  method: string | null;
  store_validation: string | null;
  output_validation: string | null;
  sources: RecoverySource[];
  object_count: number;
  issue_count: number;
  attempt_id: number | null;
  published_attempt_id: number | null;
}
export interface CredentialRequest { id: string; label: string; targets: string[] }
export interface RecoveryView {
  evidenceId: number;
  evidenceStatus: number;
  busy: boolean;
  recovering: boolean;
  jobs: RecoveryJob[];
  requests: CredentialRequest[];
}
export interface RecoveryInput {
  targetIds: string[];
  credentialId?: string;
  password?: string;
  secretOption?: string;
  secret?: string;
  parameters?: Record<string, RecoveryOptionValue>;
}
export interface RecoveryError { code: string; message: string }

export const recoveryStatusLabel = (status: RecoveryStatus) => ({
  discovered: "Discovered", complete: "Complete", partial: "Partial — review diagnostics",
  needs_input: "Input required", missing_evidence: "Missing evidence", unsupported: "Unsupported",
  authentication_failed: "Credential rejected", validation_failed: "Output validation failed",
  malformed: "Malformed input", file_read: "Source read failed", limit_exceeded: "Recovery limit exceeded",
  backend_unavailable: "Decryption backend unavailable", cancelled: "Cancelled", persistence_failed: "Publication failed",
})[status];

export function recoveryError(value: unknown): RecoveryError {
  if (value && typeof value === "object" && "code" in value && "message" in value
    && typeof value.code === "string" && typeof value.message === "string") {
    return { code: value.code, message: value.message };
  }
  // Unknown invoke errors may include the request payload. Never stringify/log them.
  return { code: "internal", message: "Recovery could not finish. Refresh the panel and retry." };
}
export const getRecovery = (evidenceId: number, partitionId?: number) =>
  invoke<RecoveryView>("get_recovery", { evidenceId, partitionId });
export const retryRecovery = (evidenceId: number, input: RecoveryInput) =>
  invoke<{ cancelled: boolean }>("retry_recovery", { evidenceId, input });
export const cancelRecovery = (evidenceId: number) =>
  invoke<void>("cancel_recovery", { evidenceId });

export interface RecoveryDiagnostic { id: number; attempt_id: number; issue_json: string }
/** Inspect at most 200 diagnostics from this target's latest/published attempts. */
export async function getRecoveryDiagnostics(job: RecoveryJob) {
  const db = await getEvidenceDb(job.scope.evidence_id);
  const rows = await db.select<RecoveryDiagnostic[]>(
    `SELECT d.id, d.attempt_id, d.issue_json
     FROM recovery_diagnostics d JOIN recovery_attempts a ON a.id=d.attempt_id
     WHERE a.evidence_id=$1 AND a.partition_id=$2 AND a.target_id=$3 AND a.id IN ($4,$5)
     ORDER BY d.id LIMIT 201`,
    [job.scope.evidence_id, job.scope.partition_id, job.target_id, job.attempt_id, job.published_attempt_id],
  );
  return { rows: rows.slice(0, 200), truncated: rows.length > 200 };
}
