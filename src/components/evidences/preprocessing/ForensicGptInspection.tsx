import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip,
  CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Stack, Tab, Table, TableBody, TableCell, TableRow, Tabs, TextField, Typography,
} from "@mui/material";
import ExpandMore from "@mui/icons-material/ExpandMore";
import { DataGridPro, type GridColDef, type GridRowSelectionModel } from "@mui/x-data-grid-pro";
import {
  compareWideNumbers, hexAddress, observationKey, readableSelections, selectedObservations,
  type ForensicRequest, type ForensicResponse, type GptCopySource,
  type GptInspectionView, type GptProbeResult,
} from "./forensicGpt";

interface Props {
  evidenceId: number;
  onBack: () => void;
  onSaved: (count: number, warnings: string[]) => void;
}

export default function ForensicGptInspection({ evidenceId, onBack, onSaved }: Props) {
  const [report, setReport] = useState<GptInspectionView | null>(null);
  const [viewCopy, setViewCopy] = useState<GptCopySource>("primary");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [results, setResults] = useState<GptProbeResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyTarget, setKeyTarget] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const mounted = useRef(false);
  const active = useRef<{ id: string; started: boolean; cancelled: boolean } | null>(null);

  const cancel = () => {
    const operation = active.current;
    if (!operation) return;
    operation.cancelled = true;
    if (mounted.current) setCancelling(true);
    if (operation.started) {
      void invoke("cancel_forensic_gpt", { evidenceId, requestId: operation.id }).catch(() => {});
    }
  };

  const run = async (request: ForensicRequest): Promise<ForensicResponse | null> => {
    if (active.current) return null;
    const operation = { id: crypto.randomUUID(), started: false, cancelled: false };
    active.current = operation;
    setBusy(true); setStarted(false); setCancelling(false); setError(null);
    const onStarted = new Channel<void>();
    onStarted.onmessage = () => {
      operation.started = true;
      if (operation.cancelled || !mounted.current) {
        void invoke("cancel_forensic_gpt", { evidenceId, requestId: operation.id }).catch(() => {});
      } else { setStarted(true); }
    };
    try {
      const response = await invoke<ForensicResponse>("forensic_gpt", {
        evidenceId, requestId: operation.id, request, onStarted,
      });
      // A committed save remains committed, even if cancellation arrived too late.
      if (mounted.current && response.kind === "saved") return response;
      return mounted.current && !operation.cancelled ? response : null;
    } catch (cause) {
      if (mounted.current && !operation.cancelled) setError(String(cause));
      return null;
    } finally {
      if (active.current === operation) active.current = null;
      if (mounted.current) { setBusy(false); setStarted(false); setCancelling(false); }
    }
  };

  const inspect = async () => {
    setReport(null); setSelected(new Set()); setResults(null); setKeys({});
    setKeyTarget(null); setKeyInput("");
    const response = await run({ action: "inspect" });
    if (response?.kind === "inspection") {
      setReport(response.report);
      setViewCopy(response.report.selected_source ?? "primary");
    }
  };

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    // Avoid starting an abandoned worker during React's development effect replay.
    queueMicrotask(() => { if (!disposed) void inspect(); });
    return () => { disposed = true; mounted.current = false; cancel(); };
    // This workspace is keyed by evidence ID/path in its parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evidenceId]);

  const selections = report ? selectedObservations(report, selected, keys) : [];
  const eligibleCount = report?.copies.find(copy => copy.source === report.selected_source)
    ?.entries.filter(entry => entry.extent).length ?? 0;
  const probe = async (updatedKeys = keys) => {
    if (!report) return;
    setResults(null);
    const response = await run({ action: "probe", fingerprint: report.fingerprint,
      selections: selectedObservations(report, selected, updatedKeys) });
    if (response?.kind === "probed") setResults(response.results);
  };
  const save = async () => {
    if (!report || !results) return;
    const response = await run({ action: "save", fingerprint: report.fingerprint,
      selections: readableSelections(selections, results) });
    if (response?.kind === "saved") {
      onSaved(response.partition_ids.length, response.results.filter(r => r.error)
        .map(r => `${r.source} slot ${r.slot}: ${r.error}`));
    } else if (response?.kind === "probed") {
      setResults(response.results);
      setError("None of the selected partitions could still be read. No metadata was saved.");
    }
  };

  const copy = report?.copies.find(copy => copy.source === viewCopy);
  const rows = copy?.entries.map(entry => ({ ...entry, id: observationKey(copy.source, entry.slot),
    eligibility: entry.extent && report?.selected_source === copy.source ? "Eligible" : "Excluded",
    findings: entry.issues.join(", ") || (!entry.extent ? "Copy integrity/geometry failed" : report?.selected_source !== copy.source ? "Copy not selected" : ""),
    start_bytes: entry.extent?.start_bytes ?? null, length_bytes: entry.extent?.length_bytes ?? null,
  })) ?? [];
  const address = (value: unknown) => value === null || value === undefined ? "—" : hexAddress(String(value));
  const columns: GridColDef[] = [
    { field: "slot", headerName: "GPT slot", width: 85 },
    { field: "name", headerName: "Name", width: 150 },
    { field: "eligibility", headerName: "Analysis", width: 90 },
    { field: "starting_lba", headerName: "Start LBA", width: 140, sortComparator: compareWideNumbers, renderCell: p => address(p.value) },
    { field: "ending_lba", headerName: "End LBA", width: 140, sortComparator: compareWideNumbers, renderCell: p => address(p.value) },
    { field: "length_bytes", headerName: "Size (bytes)", width: 140, sortComparator: compareWideNumbers },
    { field: "start_bytes", headerName: "Byte offset", width: 140, sortComparator: compareWideNumbers, renderCell: p => address(p.value) },
    { field: "findings", headerName: "Findings", width: 270 },
    { field: "description", headerName: "Type", width: 180 },
    { field: "partition_guid", headerName: "Partition GUID", width: 310 },
    { field: "partition_type_guid", headerName: "Type GUID", width: 310 },
    { field: "attributes", headerName: "Attributes", width: 130, sortComparator: compareWideNumbers, renderCell: p => address(p.value) },
  ];
  const rowIds = new Set(rows.map(row => row.id));
  const selectionModel: GridRowSelectionModel = { type: "include", ids: new Set([...selected].filter(id => rowIds.has(id))) };

  return <Stack spacing={1.5} data-testid="forensic-gpt-workspace" sx={{ minWidth: 0 }}>
    <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
      <Typography variant="h6" sx={{ flex: 1 }}>GPT forensic inspection</Typography>
      <Button disabled={busy} onClick={onBack}>Return to normal discovery</Button>
      <Button disabled={busy} onClick={() => void inspect()}>Inspect again</Button>
    </Stack>
    <Typography variant="body2" color="text.secondary">
      Read-only observations of both GPT copies. Only validated entries from the selected copy can be analyzed.
      This report is temporary; only readable selected partitions will be saved.
    </Typography>
    {busy && <Stack direction="row" spacing={1} sx={{ alignItems: "center" }} role="status">
      <CircularProgress size={20} /><Typography variant="body2">{cancelling ? "Cancelling after the current read/parser returns…" : "Inspecting and validating partitions…"}</Typography>
      <Button size="small" disabled={!started || cancelling} onClick={cancel}>Cancel operation</Button>
    </Stack>}
    {error && <Alert severity="error">{error}</Alert>}
    {report && <>
      <Typography variant="body2">Status: {report.status.replace(/_/g, " ")} · Image: {report.image_size_bytes} bytes · Sector: {report.sector_size} bytes · Source schema: {report.source_schema}</Typography>
      <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }}>
        {report.copies.map(table => <Box key={table.source} sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 1, flex: 1, minWidth: 260 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <Typography variant="subtitle2" sx={{ textTransform: "capitalize" }}>{table.source} GPT · {hexAddress(table.header_lba)}</Typography>
            {report.selected_source === table.source && <Chip size="small" color="success" label="Selected source" />}
          </Stack>
          <Typography variant="body2">Integrity: {table.integrity_valid ? "valid" : "invalid"} · Used entries: {table.entries.length}</Typography>
          {([['Header CRC', table.header_checksum], ['Entry array CRC', table.entry_array_checksum]] as const).map(([label, check]) =>
            <Typography key={label} variant="caption" component="div">{label}: {check.status.replace(/_/g, ' ')} · stored {check.stored === null ? "—" : hexAddress(String(check.stored))} · computed {check.computed === null ? "—" : hexAddress(String(check.computed))}</Typography>)}
        </Box>)}
      </Stack>
      {!report.selected_source && <Alert severity="warning">No GPT copy is eligible for analysis. Review the findings below; partition processing is unavailable.</Alert>}
      {report.selected_source && eligibleCount === 0 && <Alert severity="warning">The selected GPT copy has no validated partition extents. Review the findings below; partition processing is unavailable.</Alert>}
      {report.selected_source && eligibleCount > 0 && selections.length === 0 && <Alert severity="info">Select eligible entries from the {report.selected_source} GPT to read their filesystems.</Alert>}
      <Tabs value={viewCopy} onChange={(_, value: GptCopySource) => setViewCopy(value)}>
        <Tab value="primary" label="Primary GPT entries" /><Tab value="backup" label="Backup GPT entries" />
      </Tabs>
      <Box sx={{ height: 360, width: "100%" }}>
        <DataGridPro rows={rows} columns={columns} density="compact" checkboxSelection
          disableRowSelectionOnClick disableRowSelectionExcludeModel rowSelectionModel={selectionModel}
          isRowSelectable={p => !busy && p.row.eligibility === "Eligible"}
          onRowSelectionModelChange={model => {
            if (busy || copy?.source !== report.selected_source) return;
            setSelected(new Set([...model.ids].map(String))); setResults(null); setError(null);
          }}
          localeText={{ noRowsLabel: "No used GPT entries could be decoded in this copy" }} />
      </Box>
      {copy?.header && <Accordion disableGutters>
        <AccordionSummary expandIcon={<ExpandMore />}><Typography variant="body2">Decoded {viewCopy} GPT header</Typography></AccordionSummary>
        <AccordionDetails sx={{ overflowX: "auto" }}><Table size="small"><TableBody>
          {Object.entries(copy.header).map(([key, value]) => <TableRow key={key}><TableCell>{key}</TableCell><TableCell sx={{ fontFamily: "monospace" }}>{typeof value === "string" ? value : JSON.stringify(value)}</TableCell></TableRow>)}
        </TableBody></Table></AccordionDetails>
      </Accordion>}
      <Typography variant="subtitle2">Inspection findings ({report.issues.length})</Typography>
      {report.issues.length ? <Box sx={{ height: 220 }}><DataGridPro density="compact"
        rows={report.issues.map((issue, id) => ({ ...issue, id }))}
        columns={[
          { field: "source", headerName: "Copy", width: 85 }, { field: "slot", headerName: "GPT slot", width: 85 },
          { field: "code", headerName: "Finding", width: 230 }, { field: "related_slot", headerName: "Related slot", width: 100 },
          { field: "message", headerName: "Details", minWidth: 400, flex: 1 },
        ]} disableRowSelectionOnClick /></Box> : <Typography variant="body2">No findings.</Typography>}
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Button variant="contained" disabled={busy || !selections.length} onClick={() => void probe()}>Read selected partitions ({selections.length})</Button>
        {results && <Button variant="contained" color="success" disabled={busy || !results.some(r => r.filesystem)} onClick={() => void save()}>Save readable selections</Button>}
      </Stack>
      {results && <Box data-testid="forensic-probe-results">
        <Box sx={{ height: 220, mb: 1 }}><DataGridPro density="compact" disableRowSelectionOnClick
          rows={results.map(result => ({ ...result, id: observationKey(result.source, result.slot) }))}
          columns={[
            { field: "source", headerName: "Copy", width: 90 },
            { field: "slot", headerName: "GPT slot", width: 85 },
            { field: "filesystem", headerName: "Readable filesystem", width: 210 },
            { field: "error", headerName: "Read error", minWidth: 300, flex: 1 },
            { field: "needs_fvek", headerName: "Key", width: 145, sortable: false, renderCell: p => p.value
              ? <Button size="small" disabled={busy} onClick={() => { setKeyTarget(observationKey(p.row.source, p.row.slot)); setKeyInput(""); }}>Provide FVEK</Button>
              : null },
          ]} /></Box>
        {!results.some(r => r.filesystem) && <Alert severity="warning">No selected filesystem could be read. Reselect entries or provide a key and retry; nothing has been saved.</Alert>}
        {results.some(r => r.filesystem) && results.some(r => !r.filesystem) && <Alert severity="warning">Only successfully read selections will be saved and processed. Unreadable selections will be skipped.</Alert>}
      </Box>}
    </>}
    <Dialog open={keyTarget !== null} onClose={() => { setKeyTarget(null); setKeyInput(""); }}>
      <DialogTitle>BitLocker key for {keyTarget}</DialogTitle>
      <DialogContent><TextField autoFocus fullWidth type="password" label="FVEK (hexadecimal)" margin="dense" value={keyInput} onChange={e => setKeyInput(e.target.value)} helperText="16, 32 or 64 bytes encoded as hexadecimal." /></DialogContent>
      <DialogActions>
        <Button onClick={() => { setKeyTarget(null); setKeyInput(""); }}>Cancel</Button>
        <Button disabled={!/^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{64}|[a-fA-F0-9]{128})$/.test(keyInput)} onClick={() => {
          if (!keyTarget) return;
          const updated = { ...keys, [keyTarget]: keyInput };
          setKeys(updated); setKeyTarget(null); setKeyInput(""); void probe(updated);
        }}>Retry with key</Button>
      </DialogActions>
    </Dialog>
  </Stack>;
}
