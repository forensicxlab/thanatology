import type { AgentWorkspaceSnapshot, InvestigationSnapshot } from "./types";

export function mergeWorkspaceSnapshot(
  current: AgentWorkspaceSnapshot | null,
  incoming: AgentWorkspaceSnapshot,
): AgentWorkspaceSnapshot {
  if (current?.session.session_id !== incoming.session.session_id
    || current.session.investigation.revision <= incoming.session.investigation.revision) return incoming;
  // A slower full refresh can finish after a newer progress read.
  return { ...incoming, session: { ...incoming.session, investigation: current.session.investigation } };
}

export function mergeInvestigationProgress(
  current: AgentWorkspaceSnapshot | null,
  incoming: InvestigationSnapshot,
): AgentWorkspaceSnapshot | null {
  if (!current || current.session.session_id !== incoming.session_id
    || current.session.investigation.revision > incoming.revision) return current;
  if (current.session.investigation.revision === incoming.revision
    && current.session.investigation.exported_revision === incoming.exported_revision) return current;
  return { ...current, session: { ...current.session, investigation: incoming } };
}
