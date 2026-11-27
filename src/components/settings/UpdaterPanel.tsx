import { useEffect } from "react";
import { Alert, Box, Button, CircularProgress, Dialog, DialogContent, DialogTitle, LinearProgress, Stack, Typography } from "@mui/material";
import SystemUpdateAltIcon from "@mui/icons-material/SystemUpdateAlt";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useUpdaterStore } from "../../store/updaterStore";

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export default function UpdaterPanel() {
  const { info, update, operation, progress, downloaded, checked, error, refreshInfo, check, download, install } = useUpdaterStore();
  useEffect(() => { void refreshInfo(); }, [refreshInfo]);
  useEffect(() => {
    if (!downloaded || operation === "installing") return;
    // This only inspects local work; it never contacts the update server.
    const timer = window.setInterval(() => void refreshInfo(), 2000);
    return () => window.clearInterval(timer);
  }, [downloaded, operation, refreshInfo]);

  const busy = operation !== null;
  const blockers = info?.blockers ?? [];
  const percent = progress.total && progress.total > 0
    ? Math.min(100, progress.downloaded / progress.total * 100) : undefined;

  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" sx={{ color: "text.primary" }}>About</Typography>
      <Typography variant="body2" sx={{ color: "text.primary" }}>
        Thanatology{info ? ` ${info.currentVersion}` : ""}
      </Typography>
      <Typography variant="body2">Updates are checked only when you request them.</Typography>
      {error && <Alert severity="error" sx={{ overflowWrap: "anywhere" }}>{error}</Alert>}
      {info && !info.supported ? (
        <>
          <Typography variant="body2">{info.reason}</Typography>
          <Button size="small" variant="outlined" onClick={() => void openUrl(info.downloadPage).catch((error) => useUpdaterStore.setState({ error: String(error) }))}>
            Open download page
          </Button>
        </>
      ) : (
        <Button size="small" variant="outlined" disabled={busy || !info} onClick={() => void check()}
          startIcon={operation === "checking" ? <CircularProgress size={14} /> : <SystemUpdateAltIcon />}>
          {operation === "checking" ? "Checking…" : "Check for updates"}
        </Button>
      )}
      {checked && !update && <Alert severity="success">You’re up to date.</Alert>}
      {update && (
        <Box sx={{ borderTop: 1, borderColor: "divider", pt: 1.5 }}>
          <Stack spacing={1.5}>
            <Typography variant="subtitle2" color="text.primary">Version {update.version} is available</Typography>
            <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 240, overflow: "auto" }}>
              {update.notes || "No release notes were provided."}
            </Typography>
            {operation === "downloading" && (
              <Box role="status" aria-live="polite">
                <LinearProgress aria-label="Update download" variant={percent === undefined ? "indeterminate" : "determinate"} value={percent} />
                <Typography variant="caption">
                  {megabytes(progress.downloaded)}{progress.total ? ` / ${megabytes(progress.total)}` : " downloaded"}
                </Typography>
                {percent === 100 && <Typography variant="caption" sx={{ display: "block" }}>Verifying download…</Typography>}
              </Box>
            )}
            {downloaded ? (
              <>
                <Typography variant="body2">Download verified. Installation will restart Thanatology.</Typography>
                {blockers.length > 0 && (
                  <Alert severity="info">
                    Finish active work and close terminal tabs and other workspaces before installing:
                    <Box component="ul" sx={{ m: 0, pl: 2 }}>{blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</Box>
                  </Alert>
                )}
                <Button size="small" variant="contained" disabled={busy || !info || blockers.length > 0} onClick={() => void install()}>
                  Install and restart
                </Button>
              </>
            ) : (
              <Button size="small" variant="contained" disabled={busy} onClick={() => void download()}>
                {operation === "downloading" ? "Downloading…" : "Download update"}
              </Button>
            )}
          </Stack>
        </Box>
      )}
      <Dialog open={operation === "installing"} aria-labelledby="update-install-title">
        <DialogTitle id="update-install-title">Installing update</DialogTitle>
        <DialogContent>
          <LinearProgress sx={{ mb: 2 }} />
          <Typography variant="body2">Thanatology will restart when installation finishes. Leave the application open.</Typography>
        </DialogContent>
      </Dialog>
    </Stack>
  );
}
