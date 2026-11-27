import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mergeInvestigationProgress, mergeWorkspaceSnapshot } from "./sessionSnapshots";
import {
  AgentEvent,
  AgentFileMention,
  AgentTurnResponse,
  AgentWorkspaceSnapshot,
  PendingApproval,
  CaseBrief,
  InvestigationSnapshot,
  ReviewStatus,
  StepProposal,
} from "./types";

const MAX_ACTIVITY_EVENTS = 1_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function eventKey(event: AgentEvent): string {
  if (event.event_id) return event.event_id;
  let detail = "";
  switch (event.type) {
    case "tool_call":
    case "tool_result":
      detail = event.tool_call_id ?? event.tool_name;
      break;
    case "approval_requested":
    case "approval_resolved":
      detail = event.request_id;
      break;
    case "specialist":
      detail = `${event.kind}:${JSON.stringify(event.update)}`;
      break;
    case "log":
      detail = event.message;
      break;
    case "turn_failed":
      detail = event.error;
      break;
    case "turn_completed":
      detail = event.response;
      break;
    case "report_updated":
      detail = event.export_path ?? "";
      break;
    case "turn_started":
    case "turn_cancelled":
      break;
  }
  return [
    event.version,
    event.session_id,
    event.turn_id ?? "",
    event.timestamp_ms,
    event.type,
    detail,
  ].join(":");
}

function mergeEvents(current: AgentEvent[], incoming: AgentEvent[]): AgentEvent[] {
  const events = new Map(current.map((event) => [eventKey(event), event]));
  for (const event of incoming) {
    events.set(eventKey(event), event);
  }
  return [...events.values()]
    .sort((left, right) => left.timestamp_ms - right.timestamp_ms)
    .slice(-MAX_ACTIVITY_EVENTS);
}

export function useAgentSession(evidenceId: number) {
  const sessionId = useMemo(() => `thanatology-${evidenceId}`, [evidenceId]);
  const [workspace, setWorkspace] = useState<AgentWorkspaceSnapshot | null>(
    null,
  );
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [pendingApproval, setPendingApproval] =
    useState<PendingApproval | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [investigationBusy, setInvestigationBusy] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const lifecycle = useRef(0);
  const refreshRequest = useRef(0);
  const snapshotRequest = useRef(0);
  const lastSnapshotRequest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++refreshRequest.current;
    const read = ++snapshotRequest.current;
    const generation = lifecycle.current;
    const snapshot = await invoke<AgentWorkspaceSnapshot>("get_agent_session", {
      sessionId,
    });
    if (snapshot.session.session_id !== sessionId || snapshot.session.evidence_id !== evidenceId) {
      throw new Error("The workspace response does not match this investigation.");
    }
    if (generation === lifecycle.current && request === refreshRequest.current && read >= lastSnapshotRequest.current) {
      lastSnapshotRequest.current = read;
      setWorkspace((current) => mergeWorkspaceSnapshot(current, snapshot));
    }
    return snapshot;
  }, [evidenceId, sessionId]);

  const applyEvent = useCallback(
    (event: AgentEvent) => {
      if (
        event.session_id !== sessionId ||
        event.evidence_id !== evidenceId ||
        ![1, 2].includes(event.version)
      ) {
        return;
      }

      setEvents((current) => mergeEvents(current, [event]));
      if (event.type === "approval_requested") {
        setPendingApproval({
          requestId: event.request_id,
          prompt: event.prompt,
        });
      } else if (event.type === "approval_resolved") {
        setPendingApproval((current) =>
          current?.requestId === event.request_id ? null : current,
        );
      }

      const terminal = event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed";
      if (event.type === "turn_started" || terminal) refreshRequest.current += 1;
      setWorkspace((current) => {
        if (!current) return current;
        if (event.type === "turn_started") {
          if (current.session.active_turn_id && current.session.active_turn_id !== event.turn_id) return current;
          return {
            ...current,
            session: {
              ...current.session,
              status: "running",
              active_turn_id: event.turn_id,
            },
          };
        }
        if (terminal) {
          if (current.session.active_turn_id && current.session.active_turn_id !== event.turn_id) return current;
          return {
            ...current,
            session: {
              ...current.session,
              status: "idle",
              active_turn_id: null,
            },
          };
        }
        return current;
      });
      if (terminal) {
        const generation = lifecycle.current;
        void refresh().catch((reason) => {
          if (generation === lifecycle.current) setError(errorMessage(reason));
        });
      }
    },
    [evidenceId, refresh, sessionId],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    lifecycle.current += 1;
    refreshRequest.current += 1;
    setWorkspace(null);
    setEvents([]);
    setPendingApproval(null);
    setInitializing(true);

    void (async () => {
      try {
        unlisten = await listen<AgentEvent>("agent-event", ({ payload }) => {
          if (!disposed) applyEvent(payload);
        });
        if (disposed) { unlisten(); return; }
        const read = ++snapshotRequest.current;
        const snapshot = await invoke<AgentWorkspaceSnapshot>(
          "open_agent_session",
          {
            request: {
              evidenceId,
              sessionId,
              reportingEnabled: true,
            },
          },
        );
        if (disposed) return;
        if (snapshot.session.session_id !== sessionId || snapshot.session.evidence_id !== evidenceId) {
          throw new Error("The opened workspace does not match this investigation.");
        }
        if (read >= lastSnapshotRequest.current) {
          lastSnapshotRequest.current = read;
          setWorkspace((current) => mergeWorkspaceSnapshot(current, snapshot));
        }
        const historicalEvents = await invoke<AgentEvent[]>(
          "list_agent_events",
          {
            sessionId,
            limit: MAX_ACTIVITY_EVENTS,
          },
        );
        if (!disposed) {
          setEvents((current) => mergeEvents(current, historicalEvents));
          setError(null);
        }
      } catch (reason) {
        if (!disposed) setError(errorMessage(reason));
      } finally {
        if (!disposed) setInitializing(false);
      }
    })();

    return () => {
      disposed = true;
      lifecycle.current += 1;
      refreshRequest.current += 1;
      unlisten?.();
    };
  }, [applyEvent, evidenceId, sessionId]);

  const running = workspace?.session.status === "running";
  useEffect(() => {
    if (!running) { setProgressError(null); return; }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readProgress = async () => {
      const read = ++snapshotRequest.current;
      try {
        const snapshot = await invoke<InvestigationSnapshot>("get_agent_progress", { sessionId });
        if (!active) return;
        if (snapshot.session_id !== sessionId) throw new Error("The progress response belongs to another investigation.");
        if (read >= lastSnapshotRequest.current) {
          lastSnapshotRequest.current = read;
          setWorkspace((current) => mergeInvestigationProgress(current, snapshot));
        }
        setProgressError(null);
      } catch (reason) {
        if (active) setProgressError(`Could not refresh investigation progress: ${errorMessage(reason)}`);
      } finally {
        // Schedule only after completion: slow reads cannot overlap or pile up.
        if (active) timer = setTimeout(() => void readProgress(), 1_000);
      }
    };
    void readProgress();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [running, sessionId]);

  const submit = useCallback(
    async (instruction: string): Promise<boolean> => {
      const trimmed = instruction.trim();
      if (!trimmed || !workspace || workspace.session.status === "running") {
        return false;
      }

      const turnId = `turn-${globalThis.crypto.randomUUID()}`;
      const optimisticId = -Date.now();
      refreshRequest.current += 1;
      setError(null);
      setWorkspace((current) =>
        current
          ? {
              ...current,
              session: {
                ...current.session,
                status: "running",
                active_turn_id: turnId,
                messages: [
                  ...current.session.messages,
                  {
                    id: optimisticId,
                    turn_id: turnId,
                    role: "user",
                    content: trimmed,
                    created_at: new Date().toISOString(),
                  },
                ],
              },
            }
          : current,
      );

      try {
        await invoke<AgentTurnResponse>("submit_agent_turn", {
          sessionId,
          instruction: trimmed,
          turnId,
        });
        await refresh();
        return true;
      } catch (reason) {
        const message = errorMessage(reason);
        if (!message.toLowerCase().includes("cancel")) {
          setError(message);
        }
        try {
          await refresh();
        } catch {
          setWorkspace((current) =>
            current
              ? {
                  ...current,
                  session: {
                    ...current.session,
                    status: "idle",
                    active_turn_id: null,
                  },
                }
              : current,
          );
        }
        return false;
      }
    },
    [refresh, sessionId, workspace],
  );

  const cancel = useCallback(async () => {
    try {
      await invoke<{ cancelled: boolean }>("cancel_agent_turn", {
        sessionId,
        turnId: workspace?.session.active_turn_id ?? null,
      });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [sessionId, workspace?.session.active_turn_id]);

  const clear = useCallback(async () => {
    try {
      await invoke("clear_agent_session", { sessionId });
      await refresh();
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [refresh, sessionId]);

  const respondToApproval = useCallback(
    async (approved: boolean) => {
      if (!pendingApproval) return;
      setApprovalBusy(true);
      try {
        const response = await invoke<{ accepted: boolean }>(
          "respond_agent_approval",
          {
            sessionId,
            requestId: pendingApproval.requestId,
            approved,
          },
        );
        if (!response.accepted) {
          setError("The approval request is no longer active.");
          setPendingApproval(null);
        }
      } catch (reason) {
        setError(errorMessage(reason));
      } finally {
        setApprovalBusy(false);
      }
    },
    [pendingApproval, sessionId],
  );

  const changeInvestigation = useCallback(
    async (command: string, parameters: Record<string, unknown>): Promise<boolean> => {
      setInvestigationBusy(true);
      setError(null);
      try {
        await invoke<InvestigationSnapshot>(command, { sessionId, ...parameters });
        await refresh();
        return true;
      } catch (reason) {
        setError(errorMessage(reason));
        // An export error may leave a durable, blocked checkpoint; display it.
        try { await refresh(); } catch { /* Keep the original actionable error. */ }
        return false;
      } finally {
        setInvestigationBusy(false);
      }
    },
    [refresh, sessionId],
  );
  const prepareCase = useCallback((brief: CaseBrief) =>
    changeInvestigation("prepare_agent_case", { brief }), [changeInvestigation]);
  const proposeSteps = useCallback((proposals: StepProposal[]) =>
    changeInvestigation("propose_agent_steps", { proposals }), [changeInvestigation]);
  const reviewFinding = useCallback((findingId: string, review: ReviewStatus, rationale: string) =>
    changeInvestigation("review_agent_finding", { findingId, review, rationale }), [changeInvestigation]);
  const decideStep = useCallback(async (stepId: string, decision: "approve" | "reject", rationale: string) => {
    const saved = await changeInvestigation("decide_agent_step", { stepId, decision, rationale });
    if (saved && decision === "approve") {
      return submit(`Execute the investigator-approved step ${stepId} within its recorded scope and return an observation checkpoint.`);
    }
    return saved;
  }, [changeInvestigation, submit]);

  const searchFiles = useCallback(
    async (query: string): Promise<AgentFileMention[]> => {
      if (!query.trim() || !workspace) return [];
      return invoke<AgentFileMention[]>("search_agent_files", {
        sessionId,
        query,
      });
    },
    [sessionId, workspace],
  );

  const lastReportPath = useMemo(() => {
    if (workspace?.session.investigation?.report_path) return workspace.session.investigation.report_path;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event.type === "report_updated" && event.export_path) {
        return event.export_path;
      }
    }
    return null;
  }, [events, workspace?.session.investigation?.report_path]);

  const clearError = useCallback(() => { setError(null); setProgressError(null); }, []);

  return {
    workspace,
    refresh,
    events,
    pendingApproval,
    approvalBusy,
    investigationBusy,
    prepareCase,
    proposeSteps,
    reviewFinding,
    decideStep,
    initializing,
    error: error ?? progressError,
    isRunning: running,
    lastReportPath,
    clearError,
    submit,
    cancel,
    clear,
    respondToApproval,
    searchFiles,
  };
}
