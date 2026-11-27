export interface Diagnostic {
  partitionId: number;
  phase: string;
  code: string;
  path: string | null;
  message: string;
}
export interface Coverage {
  state: string;
  issueCount: number;
  diagnostics: Diagnostic[];
  partitions?: { partitionId: number; runId: number | null; status: string; issueCount: number; reason: string | null }[];
  lifecycleStatus?: number;
  indexState?: string;
  nextOffset?: number | null;
}
export function coverageLabel(coverage: Coverage | null): string {
  switch (coverage?.state) {
    case "complete": return "Index and artefact analysis completed without reported issues";
    case "completed_with_issues": return `Completed with issues · ${coverage.issueCount} diagnostics or unresolved recovery items`;
    case "running": return "Analysis is running";
    case "stopped": return "Processing stopped · review retained results and diagnostics";
    case "cancelled": return "Processing cancelled · partial results retained";
    case "failed": return "Analysis stopped · review diagnostics";
    default: return "Coverage is unreported";
  }
}
