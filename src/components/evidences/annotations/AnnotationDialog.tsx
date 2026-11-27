import {
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from "@mui/material";
import type { AnnotationTarget } from "../../../dbutils/types";
import AnnotationPanel from "./AnnotationPanel";

interface AnnotationDialogProps {
  target: AnnotationTarget | null;
  onClose: () => void;
  onChanged?: () => void;
}

/** Tags and comments for one item, opened from a grid row. */
export default function AnnotationDialog({ target, onClose, onChanged }: AnnotationDialogProps) {
  return (
    <Dialog open={target != null} onClose={onClose} fullWidth maxWidth="sm">
      {target && (
        <>
          <DialogTitle sx={{ pb: 1 }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <span>Tags & comments</span>
              <Chip
                size="small"
                variant="outlined"
                label={target.itemKind === "file" ? "File" : "Parsed artefact"}
              />
            </Stack>
            <Typography
              variant="body2"
              sx={{
                color: "text.secondary",
                fontFamily: "monospace",
                wordBreak: "break-all",
                mt: 0.5,
              }}
            >
              {target.label}
            </Typography>
          </DialogTitle>
          <DialogContent dividers>
            <AnnotationPanel target={target} onChanged={onChanged} />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Close</Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}
