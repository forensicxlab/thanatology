import * as React from "react";
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { getRecoveryDiagnostics, type RecoveryJob } from "../../dbutils/recovery";

/** Keep exact serialized unit numbers available, including rowids above JS's safe integer range. */
export default function RecoveryDiagnostics({ job }: { job: RecoveryJob }) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<Awaited<ReturnType<typeof getRecoveryDiagnostics>> | null>(null);
  const [error, setError] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    let alive = true;
    setResult(null); setError(false);
    getRecoveryDiagnostics(job).then((rows) => { if (alive) setResult(rows); })
      .catch (() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [open, job.scope.evidence_id, job.scope.partition_id, job.target_id, job.attempt_id, job.published_attempt_id]);
  return <>
    <Button size="small" onClick={() => setOpen(true)}>Diagnostics</Button>
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="md">
      <DialogTitle>Recovery diagnostics</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ overflowWrap: "anywhere", mb: 1 }}>Evidence {job.scope.evidence_id} · partition {job.scope.partition_id}<br />{job.primary_path}</Typography>
        <Typography variant="caption" component="div" sx={{ mb: 1 }}>Latest attempt: {job.attempt_id ?? "none"} · Published attempt: {job.published_attempt_id ?? "none"}</Typography>
        {error ? <Alert severity="error">Could not read the stored diagnostics. Close and reopen this view to retry.</Alert>
          : result ? result.rows.length === 0 ? <Typography variant="body2">No parser diagnostics were recorded for these attempts. The profile's status and reason describe credential and input failures.</Typography>
            : <>{result.rows.map((row) => <Box key={row.id} sx={{ borderTop: 1, borderColor: "divider", py: 1 }}>
              <Typography variant="caption">Diagnostic {row.id} · attempt {row.attempt_id}{row.attempt_id === job.published_attempt_id ? " · published" : ""}</Typography>
              <Box component="pre" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12, m: 0, mt: 0.5 }}>{row.issue_json}</Box>
            </Box>)}{result.truncated && <Alert severity="info">Showing the first 200 diagnostics. The complete set is retained in the evidence database.</Alert>}</>
            : <CircularProgress size={20} />}
      </DialogContent>
      <DialogActions><Button onClick={() => setOpen(false)}>Close</Button></DialogActions>
    </Dialog>
  </>;
}
