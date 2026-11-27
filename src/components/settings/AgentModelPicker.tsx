import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Alert, Autocomplete, Button, CircularProgress, Stack, TextField, Typography } from "@mui/material";
import { useAiConfigStore, type AiConfig } from "../../store/aiConfigStore";
import { credentialStoreName, requiresCredentialAccess } from "./credentialAccess";
import { createAutomaticModelLoader } from "./automaticModelLoader";

interface AccountModel { id: string; display_name: string }
const loadAutomaticModels = createAutomaticModelLoader((config: AiConfig) =>
  invoke<AccountModel[]>("list_agent_models", { config, allowCredentialAccess: false }));
interface Props {
  disabled?: boolean;
  connectionRevision: number;
  onReadyChange: (ready: boolean) => void;
}

// Model changes do not invalidate discovery; connection changes always do.
function sameConnection(left: AiConfig, right: AiConfig) {
  return left.provider === right.provider && left.auth_mode === right.auth_mode
    && left.endpoint === right.endpoint && left.account_id === right.account_id
    && left.api_key === right.api_key;
}

export default function AgentModelPicker({ disabled = false, connectionRevision, onReadyChange }: Props) {
  const { config, loaded, setConfig } = useAiConfigStore();
  const [models, setModels] = useState<AccountModel[]>([]);
  const [catalogConnection, setCatalogConnection] = useState<AiConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credentialAccessRequired, setCredentialAccessRequired] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const subscription = config.auth_mode === "subscription";
  const unavailable = subscription && ["claude", "anthropic"].includes(config.provider);
  const needsAccount = subscription && !config.account_id;
  const currentCatalog = catalogConnection && sameConnection(config, catalogConnection);
  const visibleModels = currentCatalog ? models : [];
  const selected = visibleModels.find((model) => model.id === config.model) ?? null;
  const credentialStore = credentialStoreName();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);

  const loadModels = useCallback(async (allowCredentialAccess = false, revision = 0) => {
    const connection = { ...useAiConfigStore.getState().config };
    if (connection.auth_mode === "subscription" && (!connection.account_id || ["claude", "anthropic"].includes(connection.provider))) return;
    const request = ++generation.current;
    setLoading(true);
    setError(null);
    setAttempted(true);
    try {
      const result = await (allowCredentialAccess
        ? invoke<AccountModel[]>("list_agent_models", { config: connection, allowCredentialAccess: true })
        : loadAutomaticModels(connection, revision));
      if (!mounted.current || request !== generation.current || !sameConnection(connection, useAiConfigStore.getState().config)) return;
      const unique = result.filter((model, index, all) => model.id && all.findIndex((entry) => entry.id === model.id) === index);
      setModels(unique);
      setCatalogConnection(connection);
      setCredentialAccessRequired(false);
      // Never silently choose another model or overwrite the investigator's selection.
      if (!unique.length) setError("This connection returned no available models. Check your account access or server configuration, then refresh.");
    } catch (reason) {
      if (mounted.current && request === generation.current && sameConnection(connection, useAiConfigStore.getState().config)) {
        setModels([]);
        setCatalogConnection(null);
        const needsAccess = requiresCredentialAccess(reason);
        setCredentialAccessRequired(needsAccess);
        if (!needsAccess) setError(String(reason));
      }
    } finally {
      if (mounted.current && request === generation.current) setLoading(false);
      // Explicit loading may have securely migrated a legacy key even if the catalog failed.
      if (allowCredentialAccess) await useAiConfigStore.getState().refreshCredentialStatus();
    }
  }, []);

  useEffect(() => {
    generation.current += 1;
    setModels([]);
    setCatalogConnection(null);
    setLoading(false);
    setError(null);
    setCredentialAccessRequired(false);
    setAttempted(false);
    // Automatic discovery can use cached access, but never opens the credential store.
    // Only the explicit load button below authorizes credential access.
    if (loaded && subscription && !needsAccount && !unavailable) void loadModels(false, connectionRevision);
    return () => { generation.current += 1; };
  }, [loaded, config.provider, config.auth_mode, config.account_id, config.endpoint, config.api_key, connectionRevision, subscription, needsAccount, unavailable, loadModels]);

  useEffect(() => {
    onReadyChange(Boolean(selected) && !loading && !disabled && !unavailable);
  }, [selected, loading, disabled, unavailable, onReadyChange]);

  return <Stack spacing={1}>
    <Autocomplete<AccountModel>
      size="small"
      options={visibleModels}
      value={selected}
      loading={loading}
      disabled={disabled || loading || needsAccount || unavailable || !visibleModels.length}
      getOptionLabel={(model) => model.display_name || model.id}
      getOptionKey={(model) => model.id}
      isOptionEqualToValue={(option, value) => option.id === value.id}
      onChange={(_event, model) => setConfig({ model: model?.id ?? "" })}
      renderOption={(props, model) => {
        const { key, ...optionProps } = props;
        return <li {...optionProps} key={key}><Stack>
          <Typography variant="body2">{model.display_name || model.id}</Typography>
          {model.display_name && model.display_name !== model.id && <Typography variant="caption" color="text.secondary">{model.id}</Typography>}
        </Stack></li>;
      }}
      noOptionsText="No matching models"
      renderInput={(params) => <TextField {...params} label="Model" placeholder="Select a model"
        helperText={unavailable ? "Claude account inference is unavailable. Select API-key authentication to load Claude models."
          : needsAccount ? "Sign in or select an account to load its available models."
          : loading ? "Loading available models…"
          : selected ? `Selected model: ${selected.id}`
          : currentCatalog && config.model ? `The saved model ${config.model} is not in this catalog. Select an available model.`
          : !currentCatalog && config.model ? `Saved selection: ${config.model}. Load models to verify it or choose another.`
          : visibleModels.length ? "Choose a model from this connection. You can type to filter the list."
          : "Load the provider's model catalog to choose a model."}
      />}
    />
    {!unavailable && <Button size="small" sx={{ alignSelf: "flex-start" }} disabled={disabled || loading || needsAccount || !loaded}
      startIcon={loading ? <CircularProgress size={14} color="inherit" /> : undefined}
      onClick={() => void loadModels(true)}>{loading ? "Loading models…"
        : credentialAccessRequired ? `Allow ${credentialStore} access and load models`
        : attempted ? "Refresh models" : "Load models"}</Button>}
    {credentialAccessRequired && !error && <Alert severity="info">
      Automatic model discovery could not use cached credentials. Use the button above to load models with {credentialStore} access. Opening Settings does not request access.
    </Alert>}
    {!unavailable && !needsAccount && !credentialAccessRequired
      && !["ollama", "copilot"].includes(config.provider) && <Typography variant="caption" color="text.secondary">
      Loading or refreshing models may ask you to allow {credentialStore} access.
    </Typography>}
    {error && <Alert severity="error">{error}</Alert>}
  </Stack>;
}
