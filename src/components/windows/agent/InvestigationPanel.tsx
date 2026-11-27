import { useEffect, useMemo, useState } from "react";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox,
  Chip, Dialog, DialogActions, DialogContent, DialogTitle, Divider, FormControlLabel,
  Paper, Stack, Tab, Tabs, TextField, Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { InvestigationReport } from "./InvestigationReport";
import type {
  CapabilityGap, CaseBrief, InvestigationSnapshot, ReviewStatus, StepProposal,
} from "./types";

type PanelTab = "brief" | "steps" | "findings" | "report";
interface Props {
  snapshot: InvestigationSnapshot;
  template: CaseBrief | null;
  busy: boolean;
  onRefresh: () => Promise<unknown>;
  onPrepare: (brief: CaseBrief) => Promise<boolean>;
  onDecide: (id: string, decision: "approve" | "reject", rationale: string) => Promise<boolean>;
  onReview: (id: string, review: ReviewStatus, rationale: string) => Promise<boolean>;
  onPropose: (proposals: StepProposal[]) => Promise<boolean>;
  onRun: (instruction: string) => Promise<boolean>;
}
const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
const mono = { fontFamily: '"SFMono-Regular", Consolas, monospace', fontSize: "0.74rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

function TextList({ label, items }: { label: string; items: string[] }) {
  return <Box>
    <Typography variant="caption" sx={{ fontWeight: 700 }}>{label}</Typography>
    {items.length ? <Box component="ul" sx={{ m: 0, pl: 2.25 }}>{items.map((item, index) => <Typography component="li" variant="body2" key={index}>{item}</Typography>)}</Box>
      : <Typography variant="body2" color="text.secondary">None recorded.</Typography>}
  </Box>;
}
function issueDraft(gap: CapabilityGap): string {
  return `# Feature request: ${gap.component}\n\nComponent: ${gap.component}\n\n## Missing behavior\n\n${gap.missing_behavior}\n\n## Synthetic reproduction\n\n${gap.synthetic_example}\n\n## Developer acceptance criteria\n\n${gap.acceptance_criteria.map((item) => `- ${item}`).join("\n")}\n\nReview and remove case details before opening this issue. No issue has been published.`;
}

export function InvestigationPanel({ snapshot, template, busy, onRefresh, onPrepare, onDecide, onReview, onPropose, onRun }: Props) {
  const [tab, setTab] = useState<PanelTab>(snapshot.brief ? "steps" : "brief");
  const source = useMemo(() => JSON.stringify(snapshot.brief ?? template), [snapshot.brief, template]);
  const [draft, setDraft] = useState<CaseBrief | null>(snapshot.brief ?? template);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [rationale, setRationale] = useState("");
  const [toolNames, setToolNames] = useState("");
  const [selectors, setSelectors] = useState("{}");
  const [maxCalls, setMaxCalls] = useState(8);
  const [maxSeconds, setMaxSeconds] = useState(300);
  const [maxOutput, setMaxOutput] = useState(262144);
  const [maxRetries, setMaxRetries] = useState(1);
  const [stopConditions, setStopConditions] = useState("Stop on unexpected evidence identity or a processing-policy violation.");
  const [customError, setCustomError] = useState<string | null>(null);
  useEffect(() => setDraft(JSON.parse(source) as CaseBrief | null), [source]);

  const pending = snapshot.steps.filter((step) => step.state === "pending_approval");
  const exported = snapshot.revision === snapshot.exported_revision;
  const gaps = snapshot.steps.flatMap((step) => step.proposal.capability_gap ? [step.proposal.capability_gap] : []);
  const updateDraft = (values: Partial<CaseBrief>) => setDraft((current) => current ? { ...current, ...values } : current);
  const setReason = (id: string, value: string) => setReasons((current) => ({ ...current, [id]: value }));
  const open = async (path: string) => { try { await openPath(path); } catch (reason) { setMessage(String(reason)); } };
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setMessage("Copied. Review the draft before sharing it."); }
    catch { setMessage("Clipboard access is unavailable. Select the draft text below and copy it manually."); }
  };
  const proposeCustom = async () => {
    try {
      const parsed: unknown = JSON.parse(selectors);
      if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("Source selectors must be a JSON object keyed by tool name.");
      const selected = draft?.evidence ?? [];
      if (!question.trim() || !rationale.trim() || !lines(toolNames).length || !selected.length) throw new Error("Supply the question, rationale and permitted tool names.");
      if (![maxCalls, maxSeconds, maxOutput].every((value) => Number.isSafeInteger(value) && value > 0) || !Number.isSafeInteger(maxRetries) || maxRetries < 0) throw new Error("Resource limits must be positive integers; retries may be zero.");
      const proposal: StepProposal = {
        id: `step-${globalThis.crypto.randomUUID()}`, question: question.trim(), rationale: rationale.trim(),
        evidence_ids: selected.map((evidence) => evidence.id), permitted_tools: lines(toolNames),
        limits: { max_tool_calls: maxCalls, max_retries_per_tool: maxRetries, max_duration_secs: maxSeconds, max_output_bytes: maxOutput },
        stop_conditions: lines(stopConditions), recommended: true, estimated_effort: `${maxCalls} calls within ${maxSeconds} seconds`,
        limitations: [], tool_dependencies: {}, source_selectors: parsed as StepProposal["source_selectors"], capability_gap: null,
      };
      if (await onPropose([proposal])) { setCustomOpen(false); setTab("steps"); }
    } catch (reason) { setCustomError(String(reason)); }
  };

  return <Paper variant="outlined" sx={{ minHeight: 0, minWidth: 0, display: "grid", gridTemplateRows: "36px minmax(0, 1fr)", overflow: "hidden" }}>
    <Tabs value={tab} onChange={(_event, value: PanelTab) => setTab(value)} variant="scrollable" scrollButtons="auto"
      sx={{ minHeight: 36, borderBottom: 1, borderColor: "divider", "& .MuiTab-root": { minHeight: 36, py: 0, px: 1.25, minWidth: 60, fontSize: "0.7rem" } }}>
      <Tab value="brief" label="Case brief" />
      <Tab value="steps" label={`Steps${pending.length ? ` (${pending.length} pending)` : ""}`} />
      <Tab value="findings" label={`Findings (${snapshot.findings.length})`} />
      <Tab value="report" label="Report & decisions" />
    </Tabs>
    <Stack spacing={1.25} sx={{ p: 1.25, overflow: "auto", minHeight: 0 }}>
      {!exported && <Alert severity={busy ? "info" : "error"}>{busy
        ? "Saving the current report and execution log…"
        : "Report persistence is incomplete. Execution is blocked until the export failure is repaired."}</Alert>}
      {message && <Alert severity="info" onClose={() => setMessage(null)}>{message}</Alert>}
      {tab === "brief" && (draft ? <>
        <Typography variant="body2" color="text.secondary">Define the case objective and investigation scope. Saving prepares a first step; approval confirms this brief and the selected step together.</Typography>
        <TextField size="small" fullWidth required multiline minRows={2} label="Case objective" value={draft.objective} disabled={busy} onChange={(event) => updateDraft({ objective: event.target.value })} />
        {draft.evidence.map((evidence, index) => <Box key={evidence.id}>
          <Typography variant="caption" sx={{ fontWeight: 700 }}>Selected evidence {evidence.id}</Typography>
          <Typography variant="body2" sx={mono}>{evidence.path}</Typography>
          <Typography variant="caption" color="text.secondary">SHA-256: {evidence.sha256 ?? "Not recorded"} · Size: {evidence.size_bytes ?? "Unknown"}</Typography>
          <TextField sx={{ mt: 0.75 }} size="small" fullWidth label="Evidence role" value={evidence.role} disabled={busy} helperText="For example: suspected source system, affected endpoint, reference material."
            onChange={(event) => updateDraft({ evidence: draft.evidence.map((item, at) => at === index ? { ...item, role: event.target.value } : item) })} />
        </Box>)}
        {([ ["facts", "Supplied facts"], ["allegations", "Allegations to test"], ["constraints", "Scope and constraints"] ] as const).map(([key, label]) =>
          <TextField key={key} size="small" fullWidth multiline minRows={2} label={label} value={draft[key].join("\n")} disabled={busy} helperText="One item per line; leave unknown details empty." onChange={(event) => updateDraft({ [key]: event.target.value.split("\n") })} />)}
        <Divider />
        <FormControlLabel control={<Checkbox size="small" checked={draft.processing_policy.allow_external_tools} disabled={busy} onChange={(_event, checked) => updateDraft({ processing_policy: { ...draft.processing_policy, allow_external_tools: checked } })} />} label={<Typography variant="body2">Permit proposals involving external tools (each step still needs approval)</Typography>} />
        <Button variant="contained" size="small" disabled={busy || !draft.objective.trim() || !draft.evidence.length}
          onClick={async () => { if (await onPrepare({ ...draft, facts: draft.facts.filter((v) => v.trim()), allegations: draft.allegations.filter((v) => v.trim()), constraints: draft.constraints.filter((v) => v.trim()) })) setTab("steps"); }}>Save brief and prepare first step</Button>
      </> : <Alert severity="info">The case template is unavailable. Reopen the session after reviewing the workspace error.</Alert>)}

      {tab === "steps" && <>
        <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between" }}>
          <Typography variant="body2">Approve one bounded step at a time.</Typography>
          <Button size="small" disabled={busy || !snapshot.brief?.objective} onClick={() => { setCustomError(null); setCustomOpen(true); }}>Propose custom step</Button>
        </Stack>
        {!snapshot.steps.length && <Alert severity="info">Complete the case brief to prepare an initial inventory step.</Alert>}
        {[...snapshot.steps].reverse().map((step) => <Accordion key={step.proposal.id}
          expanded={expandedSteps[step.proposal.id] ?? ["pending_approval", "approved", "checkpoint", "running", "interrupted"].includes(step.state)}
          onChange={(_event, expanded) => setExpandedSteps((current) => ({ ...current, [step.proposal.id]: expanded }))} disableGutters>
          <AccordionSummary expandIcon={<ExpandMoreIcon />}>
            <Stack spacing={0.5} sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>{step.proposal.question}</Typography>
              <Stack direction="row" spacing={0.5}><Chip size="small" label={step.state.replace(/_/g, " ")} color={step.state === "pending_approval" ? "warning" : "default"} />{step.proposal.recommended && <Chip size="small" label="Recommended" variant="outlined" />}</Stack>
            </Stack>
          </AccordionSummary>
          <AccordionDetails><Stack spacing={1}>
            <Typography variant="body2">{step.proposal.rationale}</Typography>
            <Typography variant="caption">Sources: {step.proposal.evidence_ids.join(", ")} · Tools: {step.proposal.permitted_tools.join(", ")}</Typography>
            <Typography variant="caption">Limits: {step.proposal.limits.max_tool_calls} calls · {step.proposal.limits.max_retries_per_tool} retries per tool · {step.proposal.limits.max_duration_secs}s · {step.proposal.limits.max_output_bytes.toLocaleString()} output bytes</Typography>
            {step.proposal.estimated_effort && <Typography variant="caption">Effort: {step.proposal.estimated_effort}</Typography>}
            <TextList label="Stop conditions" items={step.proposal.stop_conditions} />
            <TextList label="Limitations" items={step.proposal.limitations} />
            {Object.keys(step.proposal.source_selectors ?? {}).length > 0 && <Box><Typography variant="caption" sx={{ fontWeight: 700 }}>Required source selectors</Typography><Typography component="pre" sx={mono}>{JSON.stringify(step.proposal.source_selectors, null, 2)}</Typography></Box>}
            {step.checkpoint && <><Divider /><TextList label="Observations" items={step.checkpoint.observations} /><TextList label="Interpretation (provisional)" items={step.checkpoint.interpretation} /><TextList label="Contradictions" items={step.checkpoint.contradictions} /><TextList label="Coverage and limitations" items={step.checkpoint.limitations} /><Typography variant="body2"><strong>Proposed next step:</strong> {step.checkpoint.proposed_next_step || "Awaiting an investigator decision."}</Typography></>}
            {step.state === "pending_approval" && <>
              <TextField size="small" label="Decision rationale (optional)" value={reasons[step.proposal.id] ?? ""} disabled={busy} onChange={(event) => setReason(step.proposal.id, event.target.value)} />
              <Typography variant="caption">Approval confirms the saved case brief and this step’s scope. It applies to one execution turn.</Typography>
              <Stack direction="row" spacing={1}><Button variant="contained" size="small" disabled={busy || !exported} onClick={() => void onDecide(step.proposal.id, "approve", reasons[step.proposal.id] ?? "Approved the displayed brief and step scope")}>Approve and run</Button><Button size="small" disabled={busy} onClick={() => void onDecide(step.proposal.id, "reject", reasons[step.proposal.id] ?? "Rejected by investigator")}>Reject</Button></Stack>
            </>}
            {step.state === "approved" && <Button variant="contained" size="small" disabled={busy || !exported} onClick={() => void onRun(`Execute the investigator-approved step ${step.proposal.id} within its recorded scope.`)}>Run approved step</Button>}
          </Stack></AccordionDetails>
        </Accordion>)}
      </>}

      {tab === "findings" && <>
        <Typography variant="body2" color="text.secondary">Tool success establishes the observed result. Interpretation remains provisional until investigator review.</Typography>
        {!snapshot.findings.length && <Alert severity="info">No material findings have been recorded.</Alert>}
        {snapshot.findings.map((finding) => <Accordion key={finding.id} defaultExpanded disableGutters>
          <AccordionSummary expandIcon={<ExpandMoreIcon />}><Stack spacing={0.5}><Typography variant="body2" sx={{ fontWeight: 700 }}>{finding.title}</Typography><Chip size="small" label={`${finding.kind.replace(/_/g, " ")} · ${finding.review.replace(/_/g, " ")}`} /></Stack></AccordionSummary>
          <AccordionDetails><Stack spacing={1}>
            <Typography variant="body2"><strong>Observation:</strong> {finding.observation}</Typography>
            {finding.interpretation && <Typography variant="body2"><strong>Interpretation:</strong> {finding.interpretation}</Typography>}
            {finding.sources.map((source, index) => <Box key={index}><Typography variant="caption">Evidence {source.evidence_id}: {source.location}</Typography><Typography component="pre" sx={mono}>{source.excerpt}</Typography>{source.sha256 && <Typography variant="caption" sx={mono}>SHA-256: {source.sha256}</Typography>}</Box>)}
            <TextList label="Reproduction steps" items={finding.reproduction_steps} /><TextList label="Contradictions" items={finding.contradictions} /><TextList label="Limitations" items={finding.limitations} />
            <TextField size="small" multiline label="Review rationale" value={reasons[finding.id] ?? ""} disabled={busy} onChange={(event) => setReason(finding.id, event.target.value)} />
            <Stack direction="row" spacing={0.5} sx={{ flexWrap: "wrap" }}>{([ ["accepted", "Accept"], ["rejected", "Reject"], ["needs_corroboration", "Needs corroboration"] ] as const).map(([review, label]) => <Button key={review} size="small" disabled={busy} onClick={() => void onReview(finding.id, review, reasons[finding.id] ?? "")}>{label}</Button>)}</Stack>
          </Stack></AccordionDetails>
        </Accordion>)}
      </>}

      {tab === "report" && <>
        <Alert severity={exported ? "success" : busy ? "info" : "error"}>{exported ? `Markdown report and full execution log saved at revision ${snapshot.revision}.` : "The current revision has not been fully exported."}</Alert>
        <Typography variant="caption" sx={mono}>{snapshot.report_path}</Typography>
        <Button size="small" disabled={!exported} onClick={() => void open(snapshot.report_path)}>Open Markdown report</Button>
        <Typography variant="caption" sx={mono}>{snapshot.execution_log_path}</Typography>
        <Button size="small" disabled={!exported} onClick={() => void open(snapshot.execution_log_path)}>Open full execution log</Button>
        <Divider />
        <InvestigationReport snapshot={snapshot} onRefresh={onRefresh} />
        <Divider /><Typography variant="subtitle2">Observed executions</Typography>
        {snapshot.executions.map((execution) => <Box key={execution.id}><Typography variant="body2">{execution.tool_name}: <strong>{execution.outcome?.status ?? "completion not observed"}</strong></Typography><Typography variant="caption" color="text.secondary">{execution.id} · {execution.step_id}{execution.outcome?.coverage.truncated ? " · truncated coverage" : ""}</Typography></Box>)}
        <Divider /><Typography variant="subtitle2">Provider provenance</Typography>
        {(snapshot.providers ?? []).map((provider, index) => <Typography variant="caption" key={index} sx={{ overflowWrap: "anywhere" }}>{provider.provider} · {provider.model}{provider.actual_model && provider.actual_model !== provider.model ? ` → ${provider.actual_model}` : ""} · {provider.authentication_mode} · {provider.usage_source ?? "usage source not recorded"} · {provider.endpoint}{provider.account ? ` · ${provider.account}` : ""}</Typography>)}
        <Divider /><Typography variant="subtitle2">Investigator decision history</Typography>
        {!snapshot.decisions.length && <Typography variant="body2" color="text.secondary">No decisions recorded.</Typography>}
        {snapshot.decisions.map((decision, index) => <Box key={index}><Typography variant="body2">{decision.decision} · {decision.target_id}</Typography><Typography variant="caption" color="text.secondary">{new Date(decision.recorded_unix_secs * 1000).toLocaleString()} · {decision.actor}</Typography><Typography variant="body2">{decision.rationale}</Typography></Box>)}
        {gaps.map((gap, index) => <Box key={index}><Divider sx={{ my: 1 }} /><Typography variant="subtitle2">Proposed toolkit feature: {gap.component}</Typography><Typography variant="body2">Review this draft and open a GitHub issue to help developers add the missing capability.</Typography><TextField sx={{ my: 1 }} label="Issue draft — review before sharing" fullWidth multiline minRows={8} value={issueDraft(gap)} slotProps={{ input: { readOnly: true } }} /><Stack direction="row" spacing={1}><Button size="small" onClick={() => void copy(issueDraft(gap))}>Copy draft</Button><Button size="small" onClick={() => void openUrl(`https://github.com/forensicxlab/${/^exhume_[a-z0-9_]+$/.test(gap.component) ? gap.component : "exhume_agent"}/issues/new`).catch((error) => setMessage(String(error)))}>Open GitHub issue form</Button></Stack></Box>)}
      </>}
    </Stack>
    <Dialog open={customOpen} onClose={() => !busy && setCustomOpen(false)} maxWidth="sm" fullWidth>
      <DialogTitle>Propose an investigative step</DialogTitle>
      <DialogContent><Stack spacing={1.25} sx={{ pt: 0.75 }}>
        <Typography variant="body2">A proposal defines a scope for review. Approval is a separate decision.</Typography>
        {customError && <Alert severity="error">{customError}</Alert>}
        <TextField size="small" required label="Question" value={question} onChange={(event) => setQuestion(event.target.value)} />
        <TextField size="small" required multiline label="Rationale" value={rationale} onChange={(event) => setRationale(event.target.value)} />
        <TextField size="small" required multiline label="Permitted tool names" helperText="One exact runtime tool name per line." value={toolNames} onChange={(event) => setToolNames(event.target.value)} />
        <Typography variant="caption">Selected evidence: {draft?.evidence.map((item) => item.id).join(", ")}</Typography>
        <Stack direction="row" spacing={1}><TextField size="small" type="number" label="Maximum calls" value={maxCalls} onChange={(event) => setMaxCalls(Number(event.target.value))} /><TextField size="small" type="number" label="Retries per tool" value={maxRetries} onChange={(event) => setMaxRetries(Number(event.target.value))} /></Stack>
        <Stack direction="row" spacing={1}><TextField size="small" type="number" label="Maximum seconds" value={maxSeconds} onChange={(event) => setMaxSeconds(Number(event.target.value))} /><TextField size="small" type="number" label="Maximum output bytes" value={maxOutput} onChange={(event) => setMaxOutput(Number(event.target.value))} /></Stack>
        <TextField size="small" multiline label="Stop conditions" value={stopConditions} onChange={(event) => setStopConditions(event.target.value)} />
        <TextField size="small" multiline minRows={3} label="Required source selectors (JSON)" helperText={'Example: {"extract_file": {"partition_id": [1], "file_id": [42]}}'} value={selectors} onChange={(event) => setSelectors(event.target.value)} />
      </Stack></DialogContent>
      <DialogActions><Button disabled={busy} onClick={() => setCustomOpen(false)}>Cancel</Button><Button variant="contained" disabled={busy} onClick={() => void proposeCustom()}>Save proposal for review</Button></DialogActions>
    </Dialog>
  </Paper>;
}
