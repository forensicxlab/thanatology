export type AgentSessionStatus = "idle" | "running" | "closed";
export type SpecialistKind = "image" | "audio" | "sqlite";
export type AgentLogLevel = "debug" | "info" | "warning" | "error";

export interface AgentSessionMessage {
  id: number;
  turn_id: string | null;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface AgentSessionSnapshot {
  session_id: string;
  evidence_id: number;
  provider: string;
  model: string;
  reporting_enabled: boolean;
  status: AgentSessionStatus;
  active_turn_id: string | null;
  messages: AgentSessionMessage[];
  investigation: InvestigationSnapshot;
  case_template: CaseBrief | null;
}

export interface AgentWorkspaceSnapshot {
  session: AgentSessionSnapshot;
  evidenceName: string;
  evidencePath: string;
  evidenceDbPath: string;
  shellWorkingDir: string;
  notesCount: number;
  anomalyCount: number;
}

export interface AgentTurnResponse {
  sessionId: string;
  turnId: string;
  content: string;
}

export interface AgentFileMention {
  identifier: number;
  partitionId: number;
  name: string;
  absolutePath: string;
}

export interface SpecialistStarted {
  status: "started";
  file_id: number;
}

export interface SpecialistStage {
  status: "stage";
  message: string;
}

export interface SpecialistFinished {
  status: "finished";
  file_name: string;
  score: number | null;
  summary: string;
  cached: boolean;
}

export interface SpecialistFailed {
  status: "failed";
  error: string;
}

export type SpecialistUpdate =
  | SpecialistStarted
  | SpecialistStage
  | SpecialistFinished
  | SpecialistFailed;

interface AgentEventEnvelope {
  version: number;
  event_id?: string;
  parent_event_id?: string | null;
  tool_execution_id?: string | null;
  session_id: string;
  turn_id: string | null;
  evidence_id: number;
  timestamp_ms: number;
}

export type AgentEvent = AgentEventEnvelope &
  (
    | { type: "log"; level: AgentLogLevel; message: string }
    | { type: "turn_started" }
    | { type: "turn_completed"; response: string }
    | { type: "turn_cancelled" }
    | { type: "turn_failed"; error: string }
    | {
        type: "tool_call";
        tool_name: string;
        tool_call_id: string | null;
        arguments: string;
      }
    | {
        type: "tool_result";
        tool_name: string;
        tool_call_id: string | null;
        result: string;
      }
    | {
        type: "specialist";
        kind: SpecialistKind;
        update: SpecialistUpdate;
      }
    | {
        type: "approval_requested";
        request_id: string;
        prompt: string;
      }
    | {
        type: "approval_resolved";
        request_id: string;
        approved: boolean;
      }
    | { type: "report_updated"; export_path: string | null }
  );

export interface PendingApproval {
  requestId: string;
  prompt: string;
}

export interface SpecialistSummary {
  running: boolean;
  stage: string;
  completed: number;
  failed: number;
}

export type StepState = "pending_approval" | "approved" | "running" | "checkpoint" | "rejected" | "interrupted";
export type ReviewStatus = "provisional" | "accepted" | "rejected" | "needs_corroboration";
export interface EvidenceSource {
  id: number;
  path: string;
  role: string;
  sha256: string | null;
  size_bytes: number | null;
  modified_unix_secs: number | null;
}
export interface ProcessingDestination { provider: string; endpoint: string; model: string; authentication_mode: string; account_id: string | null }
export interface CaseBrief {
  objective: string;
  evidence: EvidenceSource[];
  facts: string[];
  allegations: string[];
  constraints: string[];
  processing_policy: { allowed_destinations: ProcessingDestination[]; allow_external_tools: boolean };
}
export interface StepLimits {
  max_tool_calls: number;
  max_retries_per_tool: number;
  max_duration_secs: number;
  max_output_bytes: number;
}
export interface CapabilityGap {
  component: string;
  missing_behavior: string;
  proposed_external_tool: string | null;
  synthetic_example: string;
  acceptance_criteria: string[];
}
export interface StepProposal {
  id: string;
  question: string;
  rationale: string;
  evidence_ids: number[];
  permitted_tools: string[];
  limits: StepLimits;
  stop_conditions: string[];
  recommended: boolean;
  estimated_effort: string;
  limitations: string[];
  tool_dependencies: Record<string, string[]>;
  source_selectors: Record<string, Record<string, unknown[]>>;
  capability_gap: CapabilityGap | null;
}
export interface StepCheckpoint {
  observations: string[];
  interpretation: string[];
  contradictions: string[];
  limitations: string[];
  proposed_next_step: string;
}
export interface InvestigationStep {
  proposal: StepProposal;
  state: StepState;
  turn_id: string | null;
  started_unix_secs: number | null;
  checkpoint: StepCheckpoint | null;
}
export interface InvestigationFinding {
  id: string;
  step_id: string;
  kind: "observation" | "interpretation" | "contradiction" | "negative_result" | "limitation";
  title: string;
  observation: string;
  interpretation: string | null;
  sources: { evidence_id: number; location: string; excerpt: string; sha256: string | null }[];
  execution_ids: string[];
  contradictions: string[];
  limitations: string[];
  reproduction_steps: string[];
  review: ReviewStatus;
}
export interface InvestigationSnapshot {
  session_id: string;
  brief: CaseBrief | null;
  brief_confirmed: boolean;
  steps: InvestigationStep[];
  findings: InvestigationFinding[];
  decisions: { target_id: string; decision: string; actor: string; rationale: string; recorded_unix_secs: number }[];
  executions: { id: string; step_id: string; tool_name: string; parameters: unknown; outcome: { status: "success" | "partial" | "failed" | "unknown"; coverage: { examined: string[]; limitations: string[]; complete: boolean; truncated: boolean } } | null }[];
  providers: { turn_id: string; provider: string; endpoint: string; model: string; authentication_mode: string; actual_model: string | null; account: string | null; usage_source: string | null; recorded_unix_secs: number }[];
  revision: number;
  exported_revision: number;
  report_path: string;
  execution_log_path: string;
}
