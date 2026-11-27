import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";

import { coverageLabel, type Coverage } from "../../dbutils/coverage";
export { coverageLabel } from "../../dbutils/coverage";
export function useCoverage(evidenceId: number, partitionId?: number, status?: number) {
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  useEffect(() => {
    let active = true;
    let latest = 0;
    const refresh = () => {
      const version = ++latest;
      return invoke<Coverage>("get_processing_coverage", { evidenceId, partitionId })
        .then(value => { if (active && version === latest) setCoverage(value); })
        .catch(() => { if (active && version === latest) setCoverage(null); });
    };
    setCoverage(null);
    void refresh();
    const events = ["pipeline_complete", "artefacts_complete", "recovery_changed"];
    const subscriptions = events.map(event => listen(`${event}_${evidenceId}`, refresh));
    return () => {
      active = false;
      subscriptions.forEach(pending => { void pending.then(unlisten => unlisten()); });
    };
  }, [evidenceId, partitionId, status]);
  return coverage;
}
export default function CoverageStatus({ evidenceId, partitionId, status, onAssessment }: {
  evidenceId: number; partitionId?: number; status?: number; onAssessment?: (value: Coverage | null) => void;
}) {
  const coverage = useCoverage(evidenceId, partitionId, status);
  useEffect(() => { onAssessment?.(coverage); }, [coverage, onAssessment]);
  const requestVersion = useRef(0);
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Coverage | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(async (next: number) => {
    const version = ++requestVersion.current;
    setError(false);
    try {
      const value = await invoke<Coverage>("get_processing_coverage", { evidenceId, partitionId, offset: next });
      if (version !== requestVersion.current) return;
      setPage(value);
      setOffset(next);
    } catch { if (version === requestVersion.current) setError(true); }
  }, [evidenceId, partitionId]);
  useEffect(() => { requestVersion.current += 1; setOpen(false); setPage(null); setOffset(0); }, [evidenceId, partitionId]);
  const severity = coverage?.state === "complete" ? "success"
    : coverage?.state === "failed" ? "error"
    : coverage?.state === "completed_with_issues" || coverage?.state === "cancelled" || coverage?.state === "stopped" ? "warning" : "info";
  return <>
    <Alert severity={severity} sx={{ my: 1 }} action={
      <Button color="inherit" size="small" onClick={() => { setOpen(true); void load(0); }}>Diagnostics</Button>
    }>{coverageLabel(coverage)}</Alert>
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="md">
      <DialogTitle>Processing coverage</DialogTitle>
      <DialogContent>
        <Typography>{coverageLabel(page ?? coverage)}</Typography>
        <Typography variant="body2" sx={{ mb: 1 }}>Recovery input and credential attempts are available in the decryption menu.</Typography>
        {page?.partitions?.map(item => <Typography key={item.partitionId} variant="body2" sx={{ mb: 1 }}>
          Partition {item.partitionId} · {item.runId == null ? "No recorded run" : `Run ${item.runId}`} · {item.status}
          {item.reason ? ` · ${item.reason}` : ""}
        </Typography>)}
        {error && <Alert severity="error">Could not load diagnostics. Retry this page.</Alert>}
        {page?.diagnostics.map((item, index) => <Box key={index} sx={{ py: 1, borderBottom: 1, borderColor: "divider", overflowWrap: "anywhere" }}>
          <Typography variant="caption">Partition {item.partitionId} · {item.phase} · {item.code}</Typography>
          <Typography variant="body2">{item.path}</Typography>
          <Typography variant="body2">{item.message}</Typography>
        </Box>)}
        {page && page.diagnostics.length === 0 && <Typography>No diagnostic records on this page.</Typography>}
      </DialogContent>
      <DialogActions>
        <Button disabled={offset === 0} onClick={() => void load(Math.max(0, offset - 100))}>Previous</Button>
        <Button onClick={() => void load(offset)}>Refresh</Button>
        <Button disabled={page?.nextOffset == null} onClick={() => void load(page?.nextOffset ?? 0)}>Next</Button>
        <Button onClick={() => setOpen(false)}>Close</Button>
      </DialogActions>
    </Dialog>
  </>;
}
