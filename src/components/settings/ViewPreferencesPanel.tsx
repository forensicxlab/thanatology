import { useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { useSnackbar } from "../SnackbarProvider";
import { resetAllViewPreferences } from "../../store/viewStateStore";

/** Settings › escape hatch for remembered investigation views. */
export default function ViewPreferencesPanel() {
  const { display_message } = useSnackbar();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const reset = () => {
    resetAllViewPreferences();
    setConfirmOpen(false);
    display_message?.("success", "Views preferences cache reset.");
  };

  return (
    <>
      <Typography variant="h6" gutterBottom sx={{ color: "text.primary" }}>
        Investigation views
      </Typography>
      <Typography variant="body2" sx={{ mb: 2 }}>
        Filters, searches, sorting, pages, tabs and column layouts are remembered
        per evidence and partition, across restarts.
      </Typography>
      <Button
        variant="outlined"
        color="error"
        startIcon={<RestartAltIcon />}
        onClick={() => setConfirmOpen(true)}
        fullWidth
      >
        Reset views preferences cache
      </Button>

      <Dialog open={confirmOpen} onClose={() => setConfirmOpen(false)}>
        <DialogTitle>Reset views preferences cache?</DialogTitle>
        <DialogContent>
          <DialogContentText component="div">
            This forgets, for every evidence:
            <Box component="ul" sx={{ my: 1, pl: 3 }}>
              <li>remembered filters, searches, sorting, pages and selected tabs</li>
              <li>the last tab and partition opened</li>
              <li>all column layouts (shown columns, widths and order)</li>
              <li>File Viewer parsed-object grid settings</li>
              <li>investigation time windows</li>
              <li>the Investigation Scope panel collapsed state</li>
            </Box>
            The theme and evidence data are not affected. This cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmOpen(false)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={reset}>
            Reset
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
