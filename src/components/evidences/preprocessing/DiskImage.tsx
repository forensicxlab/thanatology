import React, { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Button,
  Stepper,
  Step,
  Box,
  StepLabel,
  Typography,
  StepContent,
  CircularProgress,
  List,
  ListItem,
  ListItemText,
  Divider,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  TextField,
  DialogActions,
  Alert,
} from "@mui/material";
import TerminalIcon from "@mui/icons-material/Terminal";
import ComputerIcon from "@mui/icons-material/Computer";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CancelIcon from "@mui/icons-material/Cancel";
import { useNavigate } from "react-router";

import {
  Evidence,
  ProcessedEvidenceMetadata,
  Module,
  Partitions,
  MBRPartitionEntry,
  GPTPartitionEntry,
  MBR,
} from "../../../dbutils/types";
import { useSnackbar } from "../../SnackbarProvider";

import PartitionComponent from "./PartitionsComponent";
import { savePreprocessingMetadata } from "../../../dbutils/sqlite";
import Database from "@tauri-apps/plugin-sql";
import ForensicGptInspection from "./ForensicGptInspection";
import { hasUsablePartitions } from "./forensicGpt";

/* ------------------------------------------------------------------ */

interface DiskImageProps {
  database: Database | null;
  evidenceData: Evidence;
}

interface PartitionReadResult {
  partitionLabel: string;
  success: boolean;
  message: string;
}

/* ------------------------------------------------------------------ */

const DiskImage: React.FC<DiskImageProps> = ({ database, evidenceData }) => {
  const { display_message } = useSnackbar();
  const navigate = useNavigate();

  const steps = [
    "Check Evidence Existence",
    "Autocheck Disk Image Format",
    "Partition Discovery & Selection",
    "Read Partition(s)",
  ];

  /* ---------------------------------------------------------------
   *  Local state
   * ------------------------------------------------------------- */
  const [activeStep, setActiveStep] = useState<number>(0);

  const [diskImageFormat, setDiskImageFormat] = useState<string>("");

  const [partitions, setPartitions] = useState<Partitions | undefined>(
    undefined,
  );

  const [selectedMbrPartitions, setSelectedMbrPartitions] = useState<
    MBRPartitionEntry[]
  >([]);
  const [selectedGptPartitions, setSelectedGptPartitions] = useState<
    GPTPartitionEntry[]
  >([]);
  const [partitionsLocked, setPartitionsLocked] = useState<boolean>(false);

  const [partitionReadResults, setPartitionReadResults] = useState<
    PartitionReadResult[]
  >([]);

  const [currentError, setCurrentError] = useState<string | null>(null);
  const [forensicMode, setForensicMode] = useState(false);
  const [forensicSaved, setForensicSaved] = useState<{ count: number; warnings: string[] } | null>(null);

  const [finalInsertStatus, setFinalInsertStatus] = useState<
    "idle" | "loading" | "success" | "error"
  >("idle");

  const [fvekPromptOpen, setFvekPromptOpen] = useState(false);
  const [fvekInput, setFvekInput] = useState("");
  const [pendingFvekPartitionIndex, setPendingFvekPartitionIndex] = useState<{ type: 'mbr' | 'gpt', index: number } | null>(null);
  const [isRetryingWithFvek, setIsRetryingWithFvek] = useState(false);

  /* ---------------------------------------------------------------
   *  Partition selection callback
   * ------------------------------------------------------------- */
  const handleSelectPartitions = useCallback(
    (
      mbrPartitions: MBRPartitionEntry[],
      gptPartitions: GPTPartitionEntry[],
    ) => {
      setSelectedMbrPartitions(mbrPartitions);
      setSelectedGptPartitions(gptPartitions);
    },
    [],
  );

  /* ---------------------------------------------------------------
   *  Step 0 & 1 – auto run
   * ------------------------------------------------------------- */
  const runAutoStep = async (step: number) => {
    if (step === 0) {
      try {
        const exists: boolean = await invoke("check_evidence_exists", {
          path: evidenceData.path,
        });
        if (!exists) {
          setCurrentError("Evidence not found at the specified location.");
        } else {
          setCurrentError(null);
          setActiveStep(1);
        }
      } catch (error) {
        console.error("Error checking evidence existence:", error);
        setCurrentError(`Error checking evidence existence: ${error}`);
      }
    } else if (step === 1) {
      try {
        const format: string = await invoke("check_disk_image_format", {
          path: evidenceData.path,
        });
        setDiskImageFormat(format);
        setCurrentError(null);
        setActiveStep(2);
      } catch (error) {
        console.error("Error in disk image format check:", error);
        setCurrentError(`Error in disk image format check: ${error}`);
      }
    }
  };

  useEffect(() => {
    if (activeStep < 2) runAutoStep(activeStep);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep]);

  /* ---------------------------------------------------------------
   *  Step 2 – partition discovery
   * ------------------------------------------------------------- */
  useEffect(() => {
    let cancelled = false;
    if (activeStep === 2 && !partitions && !forensicMode) {
      (async () => {
        try {
          const discovered: Partitions = await invoke("discover_partitions", {
            path: evidenceData.path,
          });
          if (!cancelled) {
            setPartitions(discovered);
            setCurrentError(null);
          }
        } catch (error) {
          console.error("Error during partition discovery:", error);
          if (!cancelled) setCurrentError(`An error during partition discovery: ${error}`);
        }
      })();
    }
    return () => { cancelled = true; };
  }, [activeStep, partitions, evidenceData.path, forensicMode]);

  /* ---------------------------------------------------------------
   *  Step 3 – read selected partitions
   * ------------------------------------------------------------- */
  useEffect(() => {
    if (activeStep !== 3 || partitionReadResults.length !== 0) return;

    if (
      selectedMbrPartitions.length === 0 &&
      selectedGptPartitions.length === 0
    ) {
      setCurrentError("No partition selected.");
      return;
    }

    (async () => {
      const results: PartitionReadResult[] = [];

      /* ---- MBR / EBR ---- */
      for (let i = 0; i < selectedMbrPartitions.length; i++) {
        const partition = selectedMbrPartitions[i];
        try {
          const res = await invoke("read_mbr_partition", {
            partition,
            path: evidenceData.path,
          });
          results.push({
            partitionLabel: `MBR Partition ${i + 1} (${partition.description})`,
            success: res === true,
            message: res === true ? "Success" : String(res),
          });
        } catch (error: any) {
          results.push({
            partitionLabel: `MBR Partition ${i + 1} (${partition.description})`,
            success: false,
            message: error.toString(),
          });
        }
      }

      /* ---- GPT ---- */
      for (let i = 0; i < selectedGptPartitions.length; i++) {
        const partition = selectedGptPartitions[i];
        try {
          const res = await invoke("read_gpt_partition", {
            partition,
            path: evidenceData.path,
          });
          results.push({
            partitionLabel: `GPT Partition ${i + 1} (${partition.description})`,
            success: res === true,
            message: res === true ? "Success" : String(res),
          });
        } catch (error: any) {
          results.push({
            partitionLabel: `GPT Partition ${i + 1} (${partition.description})`,
            success: false,
            message: error.toString(),
          });
        }
      }


      setPartitionReadResults(results);
      if (!isRetryingWithFvek) {
        // check if any errors mention BitLocker
        const bitlockerErrors = results.filter(r => !r.success && r.message.toLowerCase().includes("bitlocker"));
        if (bitlockerErrors.length > 0) {
          // Find the first partition that failed due to BitLocker to prompt for FVEK
          let found = false;
          for (let i = 0; i < selectedMbrPartitions.length; i++) {
            if (results[i] && !results[i].success && results[i].message.toLowerCase().includes("bitlocker")) {
              setPendingFvekPartitionIndex({ type: 'mbr', index: i });
              setFvekPromptOpen(true);
              found = true;
              break;
            }
          }
          if (!found) {
            for (let i = 0; i < selectedGptPartitions.length; i++) {
              const resultIdx = selectedMbrPartitions.length + i;
              if (results[resultIdx] && !results[resultIdx].success && results[resultIdx].message.toLowerCase().includes("bitlocker")) {
                setPendingFvekPartitionIndex({ type: 'gpt', index: i });
                setFvekPromptOpen(true);
                break;
              }
            }
          }
        } else if (!results.some((r) => r.success)) {
          setCurrentError("None of the selected partitions were successfully read.");
        } else {
          setCurrentError(null);
        }
      } else {
        setIsRetryingWithFvek(false);
        const activeErrors = results.filter(r => !r.success && r.message.toLowerCase().includes("bitlocker"));
        if (activeErrors.length > 0) {
          setFvekPromptOpen(true);
        } else if (!results.some((r) => r.success)) {
          setCurrentError("None of the selected partitions were successfully read.");
        } else {
          setCurrentError(null);
        }
      }
    })();
  }, [
    activeStep,
    selectedMbrPartitions,
    selectedGptPartitions,
    partitionReadResults.length,
    evidenceData.path,
    isRetryingWithFvek
  ]);

  const handleFvekSubmit = () => {
    if (pendingFvekPartitionIndex) {
      if (pendingFvekPartitionIndex.type === 'mbr') {
        const newMbr = [...selectedMbrPartitions];
        newMbr[pendingFvekPartitionIndex.index].fvek = fvekInput;
        setSelectedMbrPartitions(newMbr);
      } else {
        const newGpt = [...selectedGptPartitions];
        newGpt[pendingFvekPartitionIndex.index].fvek = fvekInput;
        setSelectedGptPartitions(newGpt);
      }
    }
    setFvekPromptOpen(false);
    setFvekInput("");
    setPendingFvekPartitionIndex(null);
    setPartitionReadResults([]);
    setIsRetryingWithFvek(true);
    setCurrentError(null);
  };

  const handleFvekCancel = () => {
    setFvekPromptOpen(false);
    setFvekInput("");
    setPendingFvekPartitionIndex(null);
    // We don't retry, just leave the error as is.
    setCurrentError("BitLocker Decryption key required for one or more partitions.");
  };


  /* ---------------------------------------------------------------
   *  Navigation buttons
   * ------------------------------------------------------------- */
  const handleNext = () => {
    setCurrentError(null);

    /* validate */
    if (activeStep === 2) {
      if (
        selectedMbrPartitions.length === 0 &&
        selectedGptPartitions.length === 0
      ) {
        setCurrentError("No partition selected.");
        return;
      }
      setPartitionsLocked(true);
    } else if (activeStep === 3) {
      if (partitionReadResults.length === 0) {
        setCurrentError("Still reading partitions, please wait…");
        return;
      }
      if (!partitionReadResults.some((r) => r.success)) {
        setCurrentError(
          "None of the selected partitions were successfully read.",
        );
        return;
      }
    }

    setActiveStep((prev) => prev + 1);
  };

  const handleBack = () => {
    setCurrentError(null);
    if (activeStep === 3) {
      setPartitionReadResults([]);
      setPartitionsLocked(false);
    }
    setActiveStep((prev) => prev - 1);
  };

  /* ---------------------------------------------------------------
   *  Finish – persist metadata
   * ------------------------------------------------------------- */
  const handleFinish = async () => {
    setFinalInsertStatus("loading");
    setCurrentError(null);

    const metadata: ProcessedEvidenceMetadata = {
      evidenceData,
      diskImageFormat,
      selectedMbrPartitions,
      selectedGptPartitions,
    };

    savePreprocessingMetadata(metadata, database)
      .then(() => setFinalInsertStatus("success"))
      .catch((err: any) => {
        console.error("Error saving preprocessing metadata:", err);
        display_message("error", `Error saving metadata: ${err}`);
        setFinalInsertStatus("error");
      });
  };

  /* ---------------------------------------------------------------
   *  Helpers
   * ------------------------------------------------------------- */
  const moduleIcon = (os: string) =>
    os.toLowerCase() === "linux" ? (
      <TerminalIcon sx={{ mr: 1 }} />
    ) : (
      <ComputerIcon sx={{ mr: 1 }} />
    );

  const renderModuleList = (
    modulesByParent: Record<string, Module[]>,
    parentId: string = "0",
  ) =>
    modulesByParent[parentId] ? (
      <List disablePadding>
        {modulesByParent[parentId].map((mod) => (
          <React.Fragment key={mod.id}>
            <ListItem disablePadding>
              {moduleIcon(mod.os)}
              <ListItemText primary={mod.name} secondary={mod.description} />
            </ListItem>
            <Divider component="li" />
            {modulesByParent[mod.id.toString()] && (
              <Box sx={{ pl: 4 }}>
                {renderModuleList(modulesByParent, mod.id.toString())}
              </Box>
            )}
          </React.Fragment>
        ))}
      </List>
    ) : null;

  /* ---------------------------------------------------------------
   *  Partition counters (new safer logic)
   * ------------------------------------------------------------- */
  const mbrCount = partitions?.mbr?.partition_table.length ?? 0;
  const ebrCount =
    partitions?.ebr?.reduce(
      (acc: number, ebr: MBR) => acc + ebr.partition_table.length,
      0,
    ) ?? 0;
  const gptCount = partitions?.gpt?.partition_entries.length ?? 0;
  const allPartitionsCount = mbrCount + ebrCount + gptCount;

  /* ---------------------------------------------------------------
   *  Step content renderer
   * ------------------------------------------------------------- */
  const getStepContent = (step: number) => {
    switch (step) {
      case 0:
        return (
          <Typography variant="body1">
            Checked evidence existence at: {evidenceData.path}
          </Typography>
        );
      case 1:
        return (
          <Typography variant="body1">
            Disk image format: {diskImageFormat || "Checking…"}
          </Typography>
        );
      case 2:
        if (currentError)
          return <Typography variant="body1">{steps[2]}</Typography>;

        return (
          <Box>
            {partitions ? (
              <>
                <Typography variant="body1">
                  Partition discovery: found {allPartitionsCount} partition
                  {allPartitionsCount !== 1 && "s"}.
                </Typography>

                {!partitionsLocked ? (
                  <>
                    <Typography variant="body2" sx={{ mb: 1 }}>
                      Select the partition(s) to analyse (MBR/EBR and/or GPT).
                    </Typography>
                    <PartitionComponent
                      partitions={partitions}
                      locked={partitionsLocked}
                      onSelectPartitions={handleSelectPartitions}
                    />
                  </>
                ) : (
                  <Typography variant="body2">
                    Partition selection completed. MBR/EBR&nbsp;[
                    {selectedMbrPartitions
                      .map((p, i) => `Partition ${i + 1} (${p.description})`)
                      .join(", ")}
                    ] – GPT&nbsp;[
                    {selectedGptPartitions
                      .map(
                        (p, i) =>
                          `Partition ${i + 1} (${p.partition_name || "Unnamed"})`,
                      )
                      .join(", ")}
                    ]
                  </Typography>
                )}
              </>
            ) : (
              <Box sx={{ display: "flex", alignItems: "center", mt: 2 }}>
                <CircularProgress size={30} />
                <Typography variant="body2" sx={{ ml: 1 }}>
                  Discovering partitions…
                </Typography>
              </Box>
            )}
          </Box>
        );
      case 3:
        return (
          <Box>
            {partitionReadResults.length === 0 ? (
              <Box sx={{ display: "flex", alignItems: "center", mt: 2 }}>
                <CircularProgress size={30} />
                <Typography variant="body2" sx={{ ml: 1 }}>
                  Reading selected partition(s)…
                </Typography>
              </Box>
            ) : (
              partitionReadResults.map((r, i) => (
                <Typography
                  key={i}
                  variant="body2"
                  color={r.success ? "success.main" : "warning.main"}
                >
                  {r.partitionLabel}: {r.success ? "Success" : r.message}
                </Typography>
              ))
            )}
          </Box>
        );
      default:
        return <Typography variant="body1">Unknown step.</Typography>;
    }
  };

  /* ---------------------------------------------------------------
   *  Final status UI
   * ------------------------------------------------------------- */
  if (finalInsertStatus === "loading") {
    return (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          flexDirection: "column",
          mt: 2
        }}>
        <CircularProgress size={40} />
        <Typography variant="body2" sx={{ mt: 1 }}>
          Saving preprocessing metadata…
        </Typography>
      </Box>
    );
  }

  if (finalInsertStatus === "success") {
    return (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          flexDirection: "column",
          mt: 2
        }}>
        <CheckCircleIcon fontSize="large" />
        <Typography variant="h6" sx={{ mt: 1 }}>
          Preprocessing metadata saved successfully!
        </Typography>
        {forensicSaved && <Typography variant="body2">Saved {forensicSaved.count} readable GPT partition(s) for processing.</Typography>}
        {forensicSaved?.warnings.map(warning => <Alert key={warning} severity="warning">{warning}</Alert>)}
        <Box sx={{
          mt: 2
        }}>
          <Button
            variant="contained"
            onClick={() => navigate(`/evidences/process/${evidenceData.id}`)}
            sx={{ mr: 2 }}
          >
            Launch Processing Action
          </Button>
          <Button variant="outlined" onClick={() => navigate("/cases/")}>
            I will start processing later
          </Button>
        </Box>
      </Box>
    );
  }

  if (finalInsertStatus === "error") {
    return (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          flexDirection: "column",
          mt: 2
        }}>
        <CancelIcon fontSize="large" color="error" />
        <Typography variant="h6" color="error" sx={{ mt: 1 }}>
          Error saving preprocessing metadata
        </Typography>
        <Typography variant="body2" sx={{ mt: 1 }}>
          Please check the logs or try again.
        </Typography>
        <Box sx={{
          mt: 2
        }}>
          <Button
            variant="contained"
            onClick={() => setFinalInsertStatus("idle")}
          >
            Return
          </Button>
        </Box>
      </Box>
    );
  }

  /* ---------------------------------------------------------------
   *  Main render (stepper)
   * ------------------------------------------------------------- */
  if (forensicMode) {
    return <ForensicGptInspection key={`${evidenceData.id}:${evidenceData.path}`}
      evidenceId={evidenceData.id}
      onBack={() => { setForensicMode(false); setCurrentError(null); }}
      onSaved={(count, warnings) => {
        setForensicSaved({ count, warnings }); setFinalInsertStatus("success"); setForensicMode(false);
      }} />;
  }

  return (
    <Box>
      {activeStep === 2 && <Box sx={{ mb: 2 }}>
        {(currentError || (partitions && !hasUsablePartitions(partitions))) && <Alert severity="warning" sx={{ mb: 1 }}>
          Normal discovery found no usable partition layout or could not complete. Forensic GPT inspection can retain nonconforming entries and assess the backup GPT.
        </Alert>}
        <Button variant={currentError || (partitions && !hasUsablePartitions(partitions)) ? "contained" : "outlined"}
          onClick={() => {
            setSelectedMbrPartitions([]); setSelectedGptPartitions([]); setPartitionReadResults([]);
            setPartitionsLocked(false); setCurrentError(null); setFvekPromptOpen(false);
            setFvekInput(""); setPendingFvekPartitionIndex(null); setIsRetryingWithFvek(false);
            setForensicMode(true);
          }}>Inspect GPT in forensic mode</Button>
      </Box>}
      <Stepper activeStep={activeStep} orientation="vertical">
        {steps.map((label, idx) => (
          <Step key={idx}>
            <StepLabel error={idx === activeStep && currentError !== null}>
              {idx > activeStep ? label : getStepContent(idx)}
            </StepLabel>
            {idx <= activeStep && (
              <StepContent>
                {idx === activeStep && currentError && (
                  <Box sx={{ mt: 1 }}>
                    <Typography variant="body2" color="error">
                      {currentError}
                    </Typography>
                    {activeStep < 2 && (
                      <Button
                        variant="outlined"
                        color="error"
                        size="small"
                        onClick={() => runAutoStep(activeStep)}
                        sx={{ mt: 1 }}
                      >
                        Retry
                      </Button>
                    )}
                  </Box>
                )}
              </StepContent>
            )}
          </Step>
        ))}
      </Stepper>

      {/* Navigation */}
      {activeStep >= 3 && activeStep < steps.length && (
        <Button onClick={handleBack} sx={{ mr: 2 }}>
          Back
        </Button>
      )}

      {activeStep >= 2 && activeStep < steps.length && (
        <Button
          variant="contained"
          onClick={handleNext}
          disabled={
            (activeStep === 2 &&
              selectedMbrPartitions.length === 0 &&
              selectedGptPartitions.length === 0) ||
            (activeStep === 2 && currentError !== null)
          }
        >
          Next
        </Button>
      )}

      {activeStep === steps.length && (
        <Button variant="contained" onClick={handleFinish}>
          Finish
        </Button>
      )}

      {/* Auto-step spinner for the first two steps */}
      {activeStep < 2 && !currentError && (
        <Box sx={{ display: "flex", alignItems: "center", mt: 2 }}>
          <CircularProgress size={30} />
          <Typography variant="body2" sx={{ ml: 1 }}>
            Processing…
          </Typography>
        </Box>
      )}

      {/* BitLocker FVEK Dialog */}
      <Dialog open={fvekPromptOpen} onClose={handleFvekCancel}>
        <DialogTitle>BitLocker Detected</DialogTitle>
        <DialogContent>
          <DialogContentText>
            BitLocker encryption was detected on a selected partition. Please enter the Full Volume Encryption Key (FVEK) in hexadecimal format to decrypt it.
          </DialogContentText>
          <TextField
            autoFocus
            margin="dense"
            label="FVEK (Hexadecimal)"
            type="text"
            fullWidth
            variant="outlined"
            value={fvekInput}
            onChange={(e) => setFvekInput(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleFvekCancel}>Skip</Button>
          <Button onClick={handleFvekSubmit} variant="contained" disabled={!fvekInput}>
            Decrypt & Retry
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default DiskImage;
