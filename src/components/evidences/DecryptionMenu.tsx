import * as React from "react";
import {
  Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  Tooltip, Typography,
} from "@mui/material";
import LockOpenOutlinedIcon from "@mui/icons-material/LockOpenOutlined";
import { useEvidenceStore } from "../../store/evidenceStore";
import { useTimeFilterStore } from "../../store/timeFilterStore";
import RecoveryPanel from "./RecoveryPanel";

interface Props { evidenceId: number | null; partitionId?: number }

function ScopedDecryptionMenu({ evidenceId, partitionId }: Props) {
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <Tooltip title={evidenceId ? "Decryption and recovery" : "Open an evidence investigation to use decryption and recovery"}>
        <span style={{ display: "inline-flex" }}>
          <IconButton
            size="small"
            sx={{ width: 26, height: 26 }}
            aria-label="Open decryption and recovery"
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={evidenceId === null}
            onClick={() => setOpen(true)}
          >
            <LockOpenOutlinedIcon fontSize="small" color={open ? "primary" : "inherit"} />
          </IconButton>
        </span>
      </Tooltip>
      <Dialog open={open && evidenceId !== null} onClose={() => setOpen(false)} fullWidth maxWidth="lg" aria-labelledby="decryption-menu-title">
        <DialogTitle id="decryption-menu-title">
          Decryption and recovery
          <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
            Evidence {evidenceId} · {partitionId === undefined ? "All partitions" : `Partition ${partitionId}`}
          </Typography>
        </DialogTitle>
        <DialogContent dividers>
          {open && evidenceId !== null && (
            <RecoveryPanel evidenceId={evidenceId} partitionId={partitionId} presentation="dialog" />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** Reuse the investigation's existing scope. Switching scope unmounts the
 * workspace, clearing any credential input without cancelling backend work. */
export default function DecryptionMenu() {
  const evidenceId = useEvidenceStore((state) => state.activeEvidenceId);
  const scopeEvidenceId = useTimeFilterStore((state) => state.evidenceId);
  const scopePartitionId = useTimeFilterStore((state) => state.partitionId);
  const partitionId = evidenceId === scopeEvidenceId ? scopePartitionId ?? undefined : undefined;

  return <ScopedDecryptionMenu key={`${evidenceId}:${partitionId ?? "all"}`} evidenceId={evidenceId} partitionId={partitionId} />;
}
