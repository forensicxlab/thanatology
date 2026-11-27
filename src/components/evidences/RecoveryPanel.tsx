import * as React from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Alert, Box, Button, Chip, CircularProgress, Collapse, Dialog, DialogActions,
  DialogContent, DialogTitle, FormControl, InputLabel, LinearProgress, MenuItem,
  Select, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography,
} from "@mui/material";
import LockOpenIcon from "@mui/icons-material/LockOpen";
import RecoveryDiagnostics from "./RecoveryDiagnostics";
import {
  cancelRecovery, getRecovery, retryRecovery, recoveryError,
  recoveryStatusLabel, type RecoveryJob, type RecoveryView, type RecoveryInput, type RecoveryOptionValue,
} from "../../dbutils/recovery";

interface Props {
  evidenceId: number;
  partitionId?: number;
  offerAfterProcessing?: boolean;
  presentation?: "inline" | "dialog";
}

/** Passwords exist only in this dialog's state and the current IPC operation. */
function ScopedRecoveryPanel({ evidenceId, partitionId, offerAfterProcessing = false, presentation = "inline" }: Props) {
  const [view, setView] = React.useState<RecoveryView | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [expanded, setExpanded] = React.useState(presentation === "dialog");
  const [selection, setSelection] = React.useState("");
  const [mode, setMode] = React.useState<"password" | "secret" | "retry">("password");
  const [secret, setSecret] = React.useState("");
  const [secretOption,setSecretOption]=React.useState("");
  const [parameters,setParameters]=React.useState<Record<string,string>>({});
  const [submitting, setSubmitting] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [progress, setProgress] = React.useState("");
  const [notice, setNotice] = React.useState<string | null>(null);
  const offered = React.useRef(false);
  const alive = React.useRef(true);
  const requestSequence = React.useRef(0);
  const refresh = React.useCallback(async () => {
    const sequence = ++requestSequence.current;
    try {
      const next = await getRecovery(evidenceId, partitionId);
      if (alive.current && requestSequence.current === sequence) { setView(next); setError(null); }
      return next;
    } catch (err) {
      if (alive.current && requestSequence.current === sequence) setError(recoveryError(err).message);
      return null;
    }
  }, [evidenceId, partitionId]);

  React.useEffect(() => {
    alive.current = true;
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 3000);
    const changed = listen(`recovery_changed_${evidenceId}`, () => { void refresh(); });
    const pipeline = listen(`pipeline_complete_${evidenceId}`, () => { void refresh(); });
    const running = listen<string>(`recovery_progress_${evidenceId}`, ({ payload }) => {
      if (alive.current) setProgress(payload);
    });
    return () => {
      alive.current = false;
      ++requestSequence.current;
      window.clearInterval(interval);
      void changed.then((off) => off());
      void pipeline.then((off) => off());
      void running.then((off) => off());
    };
  }, [evidenceId, refresh]);

  const requests = view?.requests ?? [];
  const jobs = view?.jobs ?? [];
  const active = submitting || Boolean(view?.recovering);
  const busy = active || Boolean(view?.busy);
  React.useEffect(() => {
    if (!view?.recovering && !submitting) setCancelling(false);
  }, [view?.recovering, submitting]);
  const request = requests.find((item) => item.id === selection);
  const target = jobs.find((job) => job.target_id === selection);
  const selectedJobs = mode === "password"
    ? jobs.filter((job) => request?.targets.includes(job.target_id)) : target ? [target] : [];
  React.useEffect(() => {
    if (open && !active && mode === "password" && !request && jobs.length > 0) {
      setSecret("");
      setMode("retry");
      setSelection(jobs[0].target_id);

    }
  }, [open, active, mode, request, jobs]);

  const secretSpecs=target?.option_specs.filter((spec)=>spec.value_type==="secret")??[];
  const parameterSpecs=target?.option_specs.filter((spec)=>spec.value_type!=="secret")??[];
  React.useEffect(()=>{
    setSecret("");setSecretOption(secretSpecs[0]?.name??"");
    setParameters(Object.fromEntries((target?.option_specs??[]).filter((spec)=>spec.value_type!=="secret").map((spec)=>[spec.name,String(target?.parameters[spec.name]??spec.default??"")])));
  // Target changes discard unsent input; background polling preserves edits.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[target?.target_id]);
  const invalidParameter=parameterSpecs.some((spec)=>{
    const value=parameters[spec.name]??"";
    return (spec.required&&value==="")||(spec.value_type==="integer"&&value!==""&&(!/^-?\d+$/.test(value)||!Number.isSafeInteger(Number(value))));
  });
  const showDialog = React.useCallback((job?: RecoveryJob) => {
    setSecret(""); setNotice(null);
    if (job) {
      setSelection(job.target_id); setMode("retry"); 
    } else if (requests.length > 0) {
      setMode("password"); setSelection(requests[0].id);
    } else if (jobs.length > 0) {
      setMode("retry"); setSelection(jobs[0].target_id); 
    }
    setOpen(true);
  }, [requests, jobs]);

  React.useEffect(() => {
    if (offerAfterProcessing && !offered.current && view && view.evidenceStatus >= 5
      && !view.busy && (requests.length > 0 || jobs.some((job)=>job.inputs.length>0))) {
      offered.current = true;
      showDialog();
    }
  }, [offerAfterProcessing, view, requests.length, showDialog]);

  const close = () => { if (!active) { setSecret(""); setOpen(false); } };
  const changeMode = (next: typeof mode) => {
    setSecret(""); setNotice(null); setMode(next);
    const job = selectedJobs[0] ?? jobs[0];
    if (next === "password") setSelection(requests[0]?.id ?? "");
    else { setSelection(job?.target_id ?? "");  }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || selectedJobs.length === 0) return;
    if (invalidParameter && mode!=="password") return;
    const values:Record<string,RecoveryOptionValue>={};
    for (const spec of parameterSpecs) {
      const value=parameters[spec.name]??"";
      if(value==="")continue;
      values[spec.name]=spec.value_type==="integer"?Number(value):spec.value_type==="boolean"?value==="true":value;
    }
    const input:RecoveryInput = mode === "password"
      ? { targetIds: selectedJobs.map((job) => job.target_id), credentialId: selection, password: secret }
      : mode === "secret" ? { targetIds: [selection], secretOption, secret, parameters: values }
        : { targetIds: [selection], parameters: values };
    setSecret(""); setSubmitting(true); setNotice(null); setProgress("Preparing recovery…");
    try {
      const outcome = await retryRecovery(evidenceId, input);
      if (!alive.current) return;
      const result = await refresh();
      if (!alive.current || !result) return;
      const outcomes = result.jobs.filter((job) => input.targetIds.includes(job.target_id));
      if (outcome?.cancelled) {
        setNotice("Recovery cancelled. Previously published results and the inventory were retained.");
      } else if (outcomes.length > 0 && outcomes.every((job) => job.status === "complete")) {
        setOpen(false); setExpanded(true);
        setNotice("Recovery completed. Discussions and attachment references are available under Applications.");
      } else {
        const nextRequest = result.requests.find((item) => item.targets.some((id) => input.targetIds.includes(id)));
        if (nextRequest) { setMode("password"); setSelection(nextRequest.id); }
        setNotice(outcomes.map((job) => `${recoveryStatusLabel(job.status)} (${job.reason})`).join(" · "));
      }
    } catch (err) {
      if (alive.current) { setNotice(recoveryError(err).message); await refresh(); }
    } finally {
      if (alive.current) { setSubmitting(false); setCancelling(false); setProgress(""); }
    }
  };
  const cancel = async () => {
    if (!view?.recovering) return;
    setCancelling(true);
    try { await cancelRecovery(evidenceId); }
    catch (err) { if (alive.current) { setNotice(recoveryError(err).message); setCancelling(false); } }
  };

  if (!view && !error) return presentation === "dialog"
    ? <Stack direction="row" spacing={1} role="status" sx={{ alignItems: "center", py: 2 }}><CircularProgress size={18} /><Typography variant="body2">Loading recovery targets…</Typography></Stack>
    : null;
  if (jobs.length === 0 && !error) return presentation === "dialog"
    ? <Alert severity="info">No Recovery targets were found {partitionId === undefined ? "in this evidence" : "in the selected partition"}. Process the evidence to discover supported targets.</Alert>
    : null;
  const unresolved = jobs.filter((job) => job.status !== "complete").length;
  return (
    <Box sx={{ mb: 1, flexShrink: 0 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", px: 1, py: 0.5, border: 1, borderColor: "divider", bgcolor: "background.paper", flexWrap: "wrap" }}>
        <LockOpenIcon fontSize="small" />
        <Typography variant="body2" sx={{ fontWeight: 600 }}>Recovery</Typography>
        <Chip size="small" label={`${jobs.length} target${jobs.length === 1 ? "" : "s"} · ${unresolved} unresolved`} color={unresolved ? "warning" : "success"} />
        <Button size="small" onClick={() => setExpanded((value) => !value)}>{expanded ? "Hide targets" : "Show targets"}</Button>
        <Box sx={{ flex: 1 }} />
        {view?.recovering && !submitting && <Typography variant="caption">Recovery in progress</Typography>}
        {busy && !active && <Typography variant="caption">Waiting for processing to finish</Typography>}
        {active ? <Button size="small" onClick={() => void cancel()} disabled={cancelling || !view?.recovering}>Cancel recovery</Button>
          : <Button size="small" variant="outlined" disabled={busy || jobs.length === 0} onClick={() => showDialog()}>
            {requests.length ? "Enter credentials" : "Recover target"}
          </Button>}
        <Button size="small" onClick={() => void refresh()}>Refresh</Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mt: 0.5 }}>{error}</Alert>}
      {notice && !open && <Alert severity="info" onClose={() => setNotice(null)} sx={{ mt: 0.5 }}>{notice}</Alert>}
      {active && <LinearProgress aria-label="Recovery progress" />}
      <Collapse in={expanded} unmountOnExit>
        <Box sx={{ maxHeight: 270, overflow: "auto", border: 1, borderColor: "divider", borderTop: 0 }}>
          <Table size="small" aria-label="Recovery targets">
            <TableHead><TableRow><TableCell>Partition / platform</TableCell><TableCell>Application / source</TableCell><TableCell>Status</TableCell><TableCell>Published records</TableCell><TableCell>Recovery</TableCell></TableRow></TableHead>
            <TableBody>{jobs.map((job) => <TableRow key={job.target_id}>
              <TableCell>{job.scope.partition_id} / {job.platform}</TableCell>
              <TableCell sx={{ maxWidth: 530, overflowWrap: "anywhere" }}>
                <Typography variant="body2">{job.application}</Typography><Typography variant="caption" component="div">{job.primary_path}</Typography>
                <Typography variant="caption" color="text.secondary">{job.method ?? "Undetermined"} · inventory {job.inventory_run_id ?? "unreported"}</Typography>
                <Box component="details"><Typography component="summary" variant="caption" sx={{ cursor: "pointer" }}>Sources and provenance</Typography>
                  <Typography variant="caption" component="div">Store validation: {job.store_validation ?? "Undetermined"}</Typography>
                  <Typography variant="caption" component="div">Output validation: {job.output_validation ?? "Undetermined"}</Typography>
                  {job.sources.map((source, index) => <Box key={`${source.role}:${index}`} sx={{ fontFamily: "monospace", fontSize: 11, mt: 0.5 }}>
                    {source.role}: {source.path}<br />File {source.system_file_id} · {source.size_bytes} bytes<br />
                    SHA-256: {source.sha256 ?? "Not read"}
                    {source.record_offsets.length > 0 && <><br />Record offsets: {source.record_offsets.join(", ")}</>}
                  </Box>)}
                </Box>
              </TableCell>
              <TableCell><Typography variant="caption" component="div">{recoveryStatusLabel(job.status)}</Typography><Typography variant="caption" color="text.secondary">{job.reason}</Typography><br /><RecoveryDiagnostics job={job} /></TableCell>
              <TableCell>{job.published_attempt_id == null ? "None" : job.published_attempt_id === job.attempt_id
                ? `${job.object_count.toLocaleString()} · attempt ${job.published_attempt_id}` : `Retained · attempt ${job.published_attempt_id}`}
                {job.published_attempt_id != null && job.published_attempt_id !== job.attempt_id && <Typography variant="caption" component="div">Previous publication retained</Typography>}
                {job.issue_count > 0 && <Typography variant="caption" component="div">{job.issue_count} diagnostic(s)</Typography>}
              </TableCell>
              <TableCell><Button size="small" disabled={busy} onClick={() => showDialog(job)}>Retry / input</Button></TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </Box>
      </Collapse>
      <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
        <Box component="form" onSubmit={(event: React.FormEvent) => void submit(event)}>
          <DialogTitle>Recover artefacts</DialogTitle>
          <DialogContent>
            <Typography variant="body2" sx={{ mb: 2 }}>Evidence {evidenceId}. Use the acquired account’s credentials or a secret for the selected application. Inputs are used for this attempt and are not saved.</Typography>
            <Stack spacing={2}>
              <FormControl fullWidth size="small"><InputLabel id="recovery-input-mode">Recovery input</InputLabel>
                <Select labelId="recovery-input-mode" label="Recovery input" value={mode} disabled={busy} onChange={(event) => changeMode(event.target.value as typeof mode)}>
                  {(requests.length > 0 || mode === "password") && <MenuItem value="password">Credential-store password</MenuItem>}
                  <MenuItem value="secret">Application secret</MenuItem><MenuItem value="retry">Retry available evidence</MenuItem>
                </Select>
              </FormControl>
              <FormControl fullWidth size="small"><InputLabel id="recovery-store-target">{mode === "password" ? "Credential store" : "Recovery target"}</InputLabel>
                <Select labelId="recovery-store-target" label={mode === "password" ? "Credential store" : "Recovery target"} value={(mode === "password" ? request : target) ? selection : ""} disabled={busy}
                  onChange={(event) => { setSelection(event.target.value); setSecret(""); setNotice(null);  }}>
                  {mode === "password" ? requests.map((item) => <MenuItem key={item.id} value={item.id}>{item.label} · {item.targets.length} target(s)</MenuItem>)
                    : jobs.map((job) => <MenuItem key={job.target_id} value={job.target_id}>{job.application} · {job.platform} · partition {job.scope.partition_id} · {job.root_path}</MenuItem>)}
                </Select>
              </FormControl>
              <Box sx={{ maxHeight: 105, overflow: "auto" }}>
                {mode === "password" && request && <Typography variant="caption" component="div" sx={{ mb: 0.5, overflowWrap: "anywhere" }}>{request.label}</Typography>}
                {selectedJobs.map((job) => <Typography key={job.target_id} variant="caption" component="div" sx={{ overflowWrap: "anywhere" }}>Partition {job.scope.partition_id}: {job.primary_path}</Typography>)}
              </Box>
              {mode === "secret" && <FormControl fullWidth size="small"><InputLabel id="recovery-secret-option">Application secret</InputLabel>
                <Select labelId="recovery-secret-option" label="Application secret" value={secretSpecs.some((spec)=>spec.name===secretOption)?secretOption:""} disabled={busy} onChange={(event)=>{setSecretOption(event.target.value);setSecret("");}}>
                  {secretSpecs.map((spec)=><MenuItem key={spec.name} value={spec.name}>{spec.label}</MenuItem>)}
                </Select></FormControl>}
              {mode !== "retry" && <TextField autoFocus fullWidth size="small" type="password" label={mode === "password" ? "Store / account password" : secretSpecs.find((spec)=>spec.name===secretOption)?.label??"Application secret"}
                value={secret} disabled={busy} autoComplete="off" onChange={(event) => setSecret(event.target.value)}
                slotProps={{ htmlInput: { spellCheck: false, autoCapitalize: "none", maxLength: 65536 } }}
                helperText={mode === "password" ? "Enter the password for this acquired store. An empty password is allowed." : secretSpecs.find((spec)=>spec.name===secretOption)?.description} />}
              {mode !== "password" && parameterSpecs.map((spec)=>spec.value_type==="boolean"?
                <FormControl key={spec.name} fullWidth size="small"><InputLabel id={`option-${spec.name}`}>{spec.label}</InputLabel><Select labelId={`option-${spec.name}`} label={spec.label} value={parameters[spec.name]??""} disabled={busy} onChange={(event)=>setParameters((values)=>({...values,[spec.name]:event.target.value}))}>
                  {!spec.required&&<MenuItem value="">Default</MenuItem>}<MenuItem value="true">Yes</MenuItem><MenuItem value="false">No</MenuItem>
                </Select></FormControl>:
                <TextField key={spec.name} fullWidth size="small" label={spec.label} value={parameters[spec.name]??""} disabled={busy} helperText={spec.description} onChange={(event)=>setParameters((values)=>({...values,[spec.name]:event.target.value}))} slotProps={{htmlInput:{maxLength:65536,inputMode:spec.value_type==="integer"?"numeric":"text"}}}/>
              )}
              {notice && <Alert severity="info">{notice}</Alert>}
              {active && <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}><CircularProgress size={16} /><Typography variant="caption" sx={{ overflowWrap: "anywhere" }}>{cancelling ? "Cancelling safely; existing results are retained…" : progress || "Recovering artefacts…"}</Typography></Stack>}
              <Typography variant="caption" color="text.secondary">Missing, expired or deleted content may be unavailable. Review each target’s status and sources after recovery.</Typography>
            </Stack>
          </DialogContent>
          <DialogActions>
            {active ? <Button disabled={cancelling || !view?.recovering} onClick={() => void cancel()}>Cancel recovery</Button> : <Button onClick={close}>Not now</Button>}
            <Button type="submit" variant="contained" disabled={busy || selectedJobs.length === 0 || (mode !== "password" && invalidParameter) || (mode === "secret" && !secretOption)}>{mode === "retry" ? "Retry" : "Recover"}</Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
}

// Changing evidence/partition unmounts the dialog and discards its secret state.
export default function RecoveryPanel(props: Props) {
  return <ScopedRecoveryPanel key={`${props.evidenceId}:${props.partitionId ?? "all"}`} {...props} />;
}
