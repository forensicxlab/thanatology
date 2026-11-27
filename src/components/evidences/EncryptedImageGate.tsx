import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, Stack, TextField, Typography,
} from "@mui/material";
import LockOutlined from "@mui/icons-material/LockOutlined";
import {
  getImageAccess, imageAccessError, unlockImage,
  type ImageAccessError, type ImageAccessStatus,
} from "../../dbutils/imageCredentials";

interface Props {
  evidenceId: number;
  sourceKey?: string;
  children: ReactNode;
  renderLocked?: (content: ReactNode) => ReactNode;
}

// Changing evidence or relinking its source discards the entire prompt state.
export default function EncryptedImageGate(props: Props) {
  return <ImageGate key={`${props.evidenceId}:${props.sourceKey ?? ""}`} {...props} />;
}

function ImageGate({ evidenceId, children, renderLocked }: Props) {
  const [status, setStatus] = useState<ImageAccessStatus | null>(null);
  const [error, setError] = useState<ImageAccessError | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [retry, setRetry] = useState(0);
  const request = useRef(0);

  useEffect(() => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    getImageAccess(evidenceId).then((next) => {
      if (request.current !== current) return;
      setStatus(next);
      setDialogOpen(next.encrypted && !next.unlocked && next.passwordSupported);
    }).catch((reason: unknown) => {
      if (request.current === current) setError(imageAccessError(reason));
    }).finally(() => {
      if (request.current === current) setLoading(false);
    });
    return () => { request.current++; };
  }, [evidenceId, retry]);

  const cancel = () => {
    if (busy) return;
    setPassword("");
    setDialogOpen(false);
    setError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (new TextEncoder().encode(password).length > 65_536) {
      setPassword("");
      setError({ code: "invalidPassword", message: "Image passwords must not exceed 64 KiB." });
      return;
    }
    const current = ++request.current;
    setBusy(true);
    setError(null);
    const pending = unlockImage(evidenceId, password);
    setPassword("");
    try {
      const next = await pending;
      if (request.current !== current) return;
      setStatus(next);
      setDialogOpen(!next.unlocked);
    } catch (reason: unknown) {
      if (request.current === current) setError(imageAccessError(reason));
    } finally {
      if (request.current === current) setBusy(false);
    }
  };

  if (status?.unlocked) return <>{children}</>;

  const unsupported = status?.encrypted && !status.passwordSupported;
  const content = (
    <Box sx={{ p: 2 }}>
      {loading ? (
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }} role="status">
          <CircularProgress size={18} />
          <Typography variant="body2">Checking evidence image…</Typography>
        </Stack>
      ) : (
        <Alert
          severity={unsupported || (!status && error) ? "error" : "info"}
          icon={status && !unsupported ? <LockOutlined fontSize="inherit" /> : undefined}
          action={status?.passwordSupported ? (
            <Button size="small" onClick={() => setDialogOpen(true)}>Unlock image</Button>
          ) : (
            <Button size="small" onClick={() => setRetry((value) => value + 1)}>Retry</Button>
          )}
        >
          {unsupported
            ? `${status.format} / ${status.scheme} encryption is not supported by Exhume.`
            : status
              ? "This evidence image is encrypted. Enter its container password to continue."
              : error?.message}
        </Alert>
      )}
      <Dialog open={dialogOpen} onClose={cancel} fullWidth maxWidth="sm" aria-labelledby="image-password-title">
        <Box component="form" onSubmit={submit}>
          <DialogTitle id="image-password-title">Unlock encrypted image</DialogTitle>
          <DialogContent>
            <Typography variant="body2" sx={{ mb: 1 }}>
              Evidence {evidenceId} · {status?.format} / {status?.scheme}
            </Typography>
            <Typography variant="caption" component="p" sx={{ overflowWrap: "anywhere", mb: 2 }}>
              {status?.path}
            </Typography>
            {error && <Alert severity="error" sx={{ mb: 2 }}>
              {error.code === "credentialVerificationFailed"
                ? "The password could not be verified. Try again; a damaged encryption header can also cause this error."
                : error.message}
            </Alert>}
            <TextField
              autoFocus fullWidth size="small" type="password" label="Image password"
              autoComplete="off" value={password} disabled={busy}
              onChange={(event) => setPassword(event.target.value)}
              slotProps={{ htmlInput: { spellCheck: false, autoCapitalize: "none" } }}
              helperText="Spaces are significant. Use the container password; BitLocker keys are entered separately."
            />
            <Typography variant="caption" component="p" sx={{ mt: 2, color: "text.secondary" }}>
              Kept in memory for this app session. Enter it again after restarting Thanatology.
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button onClick={cancel} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={14} /> : undefined}>
              {busy ? "Unlocking…" : "Unlock"}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
  return <>{renderLocked ? renderLocked(content) : content}</>;
}
