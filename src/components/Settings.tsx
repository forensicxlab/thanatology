import { useCallback, useEffect, useState } from "react";
import { styled } from "@mui/material/styles";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Grid from "@mui/material/Grid";
import Typography from "@mui/material/Typography";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Button from "@mui/material/Button";
import Alert from "@mui/material/Alert";
import Select from "@mui/material/Select";
import InputLabel from "@mui/material/InputLabel";
import FormControl from "@mui/material/FormControl";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import LightModeIcon from "@mui/icons-material/LightMode";
import DarkModeIcon from "@mui/icons-material/DarkMode";
import { useSnackbar } from "./SnackbarProvider";
import { useThemeMode } from "../ThemeContext";
import { useAiConfigStore } from "../store/aiConfigStore";
import MapSettingsPanel from "./settings/MapSettingsPanel";
import ExternalApplicationsSettingsPanel from "./settings/ExternalApplicationsSettingsPanel";
import UpdaterPanel from "./settings/UpdaterPanel";
import ViewPreferencesPanel from "./settings/ViewPreferencesPanel";
import AgentAccountsPanel from "./settings/AgentAccountsPanel";
import AgentModelPicker from "./settings/AgentModelPicker";
import { credentialStoreName } from "./settings/credentialAccess";

const Item = styled(Paper)(({ theme }) => ({
  ...theme.typography.body2,
  padding: theme.spacing(3),
  textAlign: "left",
  color: theme.palette.text.secondary,
}));

export default function Settings() {
  const { display_message } = useSnackbar();
  const { themeMode, setThemeMode } = useThemeMode();
  const { config, loaded, loading, loadError, credentialMigrationRequired, setConfig, loadConfig, saveConfig } = useAiConfigStore();
  const [accountBusy, setAccountBusy] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const connectionChanged = useCallback(() => setConnectionRevision((revision) => revision + 1), []);

  useEffect(() => {
    if (!loaded && !loadError) void loadConfig();
  }, [loaded, loadError, loadConfig]);

  const handleSaveAIConfig = async () => {
    if (!loaded || loadError || accountBusy || !modelReady) return;
    try {
      await saveConfig();
      display_message?.("success", "AI Configuration saved.");
    } catch (error) {
      display_message?.("error", String(error));
    }
  };

  const handleThemeChange = (_: React.MouseEvent<HTMLElement>, newMode: "light" | "dark" | null) => {
    if (newMode) setThemeMode(newMode);
  };

  const handleProviderChange = (newProv: string) => {
    setConfig({ auth_mode: "api_key", account_id: null, api_key: "", runtime_path: null });
    if (newProv === "copilot") {
      setConfig({ provider: newProv, endpoint: "http://10.0.0.198", model: "forensic-qwen" });
    } else if (newProv === "openai") {
      setConfig({ provider: newProv, endpoint: "https://api.openai.com/v1", model: "" });
    } else if (newProv === "ollama") {
      setConfig({ provider: newProv, endpoint: "http://localhost:11434", model: "llama3.1:latest" });
    } else if (newProv === "mistral") {
      setConfig({ provider: newProv, endpoint: "https://api.mistral.ai/v1", model: "" });
    } else if (newProv === "claude") {
      setConfig({ provider: newProv, endpoint: "https://api.anthropic.com/v1", model: "" });
    }
  };

  return (
    <Box sx={{ flexGrow: 1, p: 3 }}>
      <Typography variant="h4" gutterBottom>
        Settings
      </Typography>
      <Grid container spacing={3}>
        <Grid size={{ xs: 12, md: 8 }}>
          <Item>
            <Typography variant="h6" gutterBottom sx={{ color: "text.primary" }}>
              AI Copilot Configuration
            </Typography>
            <Typography variant="body2" sx={{ mb: 3 }}>
              Configure the background AI provider used to investigate the loaded cases.
            </Typography>

            <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {loadError && <Alert severity="error" action={<Button color="inherit" size="small" disabled={loading} onClick={() => void loadConfig()}>Retry loading</Button>}>
                Saved AI settings could not be read. Changes cannot be saved until loading succeeds. {loadError}
              </Alert>}
              {loading && <Typography variant="body2">Loading saved AI settings…</Typography>}
              {credentialMigrationRequired && <Alert severity="warning">
                A legacy API key is stored in the settings file. Explicitly loading models for that connection or saving settings moves it to {credentialStoreName()}. If secure storage fails, the original file is retained. Opening Settings does not access {credentialStoreName()}.
              </Alert>}
              <FormControl fullWidth>
                <InputLabel id="ai-provider-label">Provider</InputLabel>
                <Select
                  labelId="ai-provider-label"
                  id="ai-provider-select"
                  value={config.provider}
                  label="Provider"
                  disabled={!loaded || accountBusy}
                  onChange={(e) => handleProviderChange(e.target.value)}
                >
                  <MenuItem value={"copilot"}>DFI Copilot (Local GPU Stack)</MenuItem>
                  <MenuItem value={"ollama"}>Ollama (Local / Private)</MenuItem>
                  <MenuItem value={"openai"}>OpenAI (Cloud)</MenuItem>
                  <MenuItem value={"mistral"}>Mistral (Cloud)</MenuItem>
                  <MenuItem value={"claude"}>Claude (Cloud)</MenuItem>
                </Select>
              </FormControl>

              {loaded && <AgentAccountsPanel onBusyChange={setAccountBusy} onConnectionChange={connectionChanged} />}

              <TextField
                fullWidth
                label="Endpoint URL"
                variant="outlined"
                value={config.endpoint}
                disabled={!loaded || accountBusy || config.auth_mode === "subscription"}
                onChange={(e) => setConfig({ endpoint: e.target.value })}
                helperText={
                  config.provider === "copilot"
                    ? "Base IP/hostname of the dfi-copilot stack (e.g. http://10.0.0.198). Services are auto-discovered on :8000–:8002."
                    : config.provider === "openai"
                    ? "OpenAI API base: https://api.openai.com/v1"
                    : config.provider === "mistral"
                    ? "Mistral API base: https://api.mistral.ai/v1"
                    : config.provider === "claude"
                    ? "Anthropic API base: https://api.anthropic.com/v1"
                    : "Ollama base URL: http://localhost:11434"
                }
              />

              {["openai", "mistral", "claude"].includes(config.provider) && config.auth_mode === "api_key" && (
                <TextField
                  fullWidth
                  label="API Token"
                  variant="outlined"
                  type="password"
                  disabled={!loaded || accountBusy}
                  value={config.api_key}
                  onChange={(e) => setConfig({ api_key: e.target.value })}
                  helperText={credentialMigrationRequired
                    ? `Leave empty to retain the legacy key. Loading models or saving settings will move it to ${credentialStoreName()}.`
                    : `Stored in ${credentialStoreName()}. Leave empty to keep the saved key.`}
                />
              )}

              <AgentModelPicker disabled={!loaded || Boolean(loadError) || accountBusy} connectionRevision={connectionRevision} onReadyChange={setModelReady} />

              <Button
                variant="contained"
                color="primary"
                onClick={handleSaveAIConfig}
                disabled={!loaded || Boolean(loadError) || accountBusy || !modelReady}
                sx={{ alignSelf: "flex-start", mt: 2 }}
              >
                Save Settings
              </Button>
            </Box>
          </Item>

          <Item sx={{ mt: 3 }}>
            <Typography variant="h6" gutterBottom sx={{ color: "text.primary" }}>
              Post-Processing AI Specialists
            </Typography>
            <Typography variant="body2" sx={{ mb: 3 }}>
              Enable these background agents to autonomously analyze extracted evidence files during indexation.
            </Typography>

            <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <Box>
                  <Typography variant="subtitle1">Image Specialist</Typography>
                  <Typography variant="body2" sx={{ color: "text.secondary" }}>
                    Uses a vision model (OpenAI gpt-4o or dfi-copilot image2text) to scan photos and graphics for forensic relevance.
                  </Typography>
                </Box>
                <input
                  type="checkbox"
                  disabled={!loaded}
                  checked={config.enable_image_specialist}
                  onChange={(e) => setConfig({ enable_image_specialist: e.target.checked })}
                  style={{ transform: "scale(1.5)" }}
                />
              </Box>

              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <Box>
                  <Typography variant="subtitle1">Text Specialist</Typography>
                  <Typography variant="body2" sx={{ color: "text.secondary" }}>
                    Scans configuration files, scripts, and pure text files for credentials or suspicious traits.
                  </Typography>
                </Box>
                <input
                  type="checkbox"
                  disabled={!loaded}
                  checked={config.enable_text_specialist}
                  onChange={(e) => setConfig({ enable_text_specialist: e.target.checked })}
                  style={{ transform: "scale(1.5)" }}
                />
              </Box>

              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <Box>
                  <Typography variant="subtitle1">Audio Specialist</Typography>
                  <Typography variant="body2" sx={{ color: "text.secondary" }}>
                    Transcribes audio recordings via Whisper (OpenAI or dfi-copilot audio2text) and scores forensic relevance.
                  </Typography>
                </Box>
                <input
                  type="checkbox"
                  disabled={!loaded}
                  checked={config.enable_audio_specialist}
                  onChange={(e) => setConfig({ enable_audio_specialist: e.target.checked })}
                  style={{ transform: "scale(1.5)" }}
                />
              </Box>

              <TextField
                label="Batch Size"
                type="number"
                disabled={!loaded}
                variant="outlined"
                value={config.batch_size}
                onChange={(e) => setConfig({ batch_size: Math.max(1, parseInt(e.target.value) || 1) })}
                slotProps={{ htmlInput: { min: 1, max: 100 } }}
                helperText="Number of files processed per AI batch. Lower values reduce GPU pressure."
                sx={{ maxWidth: 200 }}
              />

              <Button
                variant="contained"
                color="primary"
                onClick={handleSaveAIConfig}
                disabled={!loaded || Boolean(loadError) || accountBusy || !modelReady}
                sx={{ alignSelf: "flex-start", mt: 1 }}
              >
                Save Settings
              </Button>
            </Box>
          </Item>

          <Item sx={{ mt: 3 }}>
            <ExternalApplicationsSettingsPanel />
          </Item>
        </Grid>

        <Grid size={{ xs: 12, md: 4 }}>
          <Item>
            <Typography variant="h6" gutterBottom sx={{ color: "text.primary" }}>
              Appearance
            </Typography>
            <Typography variant="body2" sx={{ mb: 2 }}>
              Choose the application colour theme.
            </Typography>
            <ToggleButtonGroup
              value={themeMode}
              exclusive
              onChange={handleThemeChange}
              aria-label="theme mode"
              fullWidth
            >
              <ToggleButton value="light" aria-label="light mode">
                <LightModeIcon sx={{ mr: 1, fontSize: 18 }} />
                Light
              </ToggleButton>
              <ToggleButton value="dark" aria-label="dark mode">
                <DarkModeIcon sx={{ mr: 1, fontSize: 18 }} />
                Dark
              </ToggleButton>
            </ToggleButtonGroup>
          </Item>

          <Item sx={{ mt: 3 }}>
            <ViewPreferencesPanel />
          </Item>

          <Item sx={{ mt: 3 }}>
            <MapSettingsPanel />
          </Item>

          <Item sx={{ mt: 3 }}>
            <UpdaterPanel />
          </Item>
        </Grid>
      </Grid>
    </Box>
  );
}
