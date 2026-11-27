import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Alert, Box, Button, Chip, LinearProgress, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useAiConfigStore } from "../../store/aiConfigStore";
import { trackPendingSignIn, type SignInRequest } from "./pendingSignIn";
import { credentialStoreName } from "./credentialAccess";

interface AccountStatus {
  provider: string;
  account_id: string;
  email: string | null;
  subject: string;
  connected: boolean;
  expires_at: number | null;
  plan_usage_enabled: boolean;
  usage_source: string;
}
interface DisconnectResult { locally_disconnected: boolean; remote_revocation_confirmed: boolean }
interface NativeStatus {
  provider: string;
  connected: boolean;
  authentication: string;
  account_label: string | null;
  account_id: string | null;
  detail: string;
}

export default function AgentAccountsPanel({ onBusyChange, onConnectionChange }: {
  onBusyChange: (busy: boolean) => void;
  onConnectionChange: () => void;
}) {
  const { config, credentialMigrationRequired, setConfig } = useAiConfigStore();
  const [accounts, setAccounts] = useState<AccountStatus[]>([]);
  const [native, setNative] = useState<NativeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [label, setLabel] = useState("Mistral account");
  const [signingIn, setSigningIn] = useState(false);
  const pendingSignIn = useRef<ReturnType<typeof trackPendingSignIn> | null>(null);
  const generation = useRef(0);
  const accountsRequest = useRef(0);
  const mounted = useRef(true);
  const cloudProvider = ["openai", "mistral", "claude", "anthropic"].includes(config.provider);
  const selectedAccounts = accounts.filter((account) => account.provider === config.provider);
  const selected = selectedAccounts.find((account) => account.account_id === config.account_id);
  const unlistedSelection = config.account_id && !selected ? config.account_id : null;
  const credentialStore = credentialStoreName();

  const refresh = useCallback(async (reloadCredentials = false) => {
    const request = ++accountsRequest.current;
    try {
      const result = await invoke<AccountStatus[]>("list_agent_accounts", { reloadCredentials });
      if (mounted.current && request === accountsRequest.current) setAccounts(result);
    } catch (reason) {
      if (mounted.current && request === accountsRequest.current) throw reason;
    }
  }, []);

  const cancelPending = useCallback(async () => {
    const pending = pendingSignIn.current;
    pendingSignIn.current = null;
    return pending ? pending.cancel() : true;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      accountsRequest.current += 1;
      void cancelPending().catch(() => { /* Backend also expires abandoned sign-ins. */ });
    };
  }, [cancelPending]);

  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);

  useEffect(() => {
    const operation = ++generation.current;
    const context = useAiConfigStore.getState().config;
    let active = true;
    accountsRequest.current += 1;
    setBusy(false);
    setSigningIn(false);
    void cancelPending().catch((reason: unknown) => {
      const current = useAiConfigStore.getState().config;
      if (active && mounted.current && generation.current === operation
        && context.provider === current.provider && context.auth_mode === current.auth_mode
        && context.account_id === current.account_id && context.runtime_path === current.runtime_path
        && context.endpoint === current.endpoint && context.api_key === current.api_key) setError(String(reason));
    });
    return () => { active = false; };
  }, [config.provider, config.auth_mode, config.account_id, cancelPending]);

  useEffect(() => {
    let current = true;
    setNative(null);
    setNotice(null);
    setError(null);
    if (cloudProvider && config.auth_mode === "subscription") {
      void refresh().catch((reason: unknown) => { if (current) setError(String(reason)); });
    }
    return () => { current = false; };
  }, [config.provider, config.auth_mode, cloudProvider, refresh]);

  const operationIsCurrent = (operation: number, context: typeof config) => {
    const current = useAiConfigStore.getState().config;
    return mounted.current && generation.current === operation && context.provider === current.provider
      && context.auth_mode === current.auth_mode && context.account_id === current.account_id
      && context.runtime_path === current.runtime_path && context.endpoint === current.endpoint
      && context.api_key === current.api_key;
  };

  const run = async (action: (isCurrent: () => boolean) => Promise<void>) => {
    const operation = ++generation.current;
    accountsRequest.current += 1;
    const context = useAiConfigStore.getState().config;
    const isCurrent = () => operationIsCurrent(operation, context);
    setBusy(true);
    setError(null);
    setNotice(null);
    try { await action(isCurrent); }
    catch (reason) { if (isCurrent()) setError(String(reason)); }
    finally { if (mounted.current && generation.current === operation) { setBusy(false); setSigningIn(false); } }
  };

  const selectAccount = (account: AccountStatus) => {
    const current = useAiConfigStore.getState().config;
    if (current.provider !== account.provider || current.auth_mode !== "subscription") {
      setNotice("Account connected. Return to that provider's settings to select it.");
      return;
    }
    setConfig({ account_id: account.account_id, api_key: "", model: "" });
    onConnectionChange();
    setNotice("Connection selected. Choose a model and save settings before investigating.");
  };

  const signInChatGPT = (accountId: string | null) => run(async (isCurrent) => {
    setSigningIn(true);
    setNotice("Opening your default browser for ChatGPT authorization…");
    const pending = trackPendingSignIn(
      invoke<SignInRequest>("begin_agent_sign_in", { accountId }),
      (requestId) => invoke<boolean>("cancel_agent_sign_in", { requestId }),
    );
    pendingSignIn.current = pending;
    try {
      const { requestId } = await pending.ready;
      if (!isCurrent()) { await pending.cancel(); return; }
      setNotice("Complete sign-in and authorization in your default browser, then return here. Exhume is waiting for the result.");
      // The backend opens the browser and owns the temporary callback listener.
      // Never log, persist or display its authorization URL in investigation history.
      const account = await invoke<AccountStatus>("complete_agent_sign_in", { requestId });
      if (!isCurrent()) return;
      await refresh();
      if (isCurrent()) selectAccount(account);
    } finally {
      if (pendingSignIn.current === pending) pendingSignIn.current = null;
    }
  });

  const cancelSignIn = async () => {
    const operation = ++generation.current;
    const context = useAiConfigStore.getState().config;
    setBusy(true);
    setSigningIn(false);
    setNotice("Cancelling sign-in…");
    try {
      const cancelled = await cancelPending();
      if (operationIsCurrent(operation, context)) setNotice(cancelled ? "Sign-in cancelled. You can close the browser authorization tab." : "The sign-in already finished. Refresh connections to review its result.");
    } catch (reason) { if (operationIsCurrent(operation, context)) setError(String(reason)); }
    finally { if (mounted.current && generation.current === operation) setBusy(false); }
  };

  const nativeAction = (action: "login" | "logout" | "status") => run(async (isCurrent) => {
    const result = await invoke<NativeStatus>("native_agent_account_action", {
      provider: config.provider, action, runtimePath: config.runtime_path,
    });
    if (!isCurrent()) return;
    setNative(result);
    if (useAiConfigStore.getState().config.provider === result.provider) {
      if (result.connected && result.account_id) setConfig({ account_id: result.account_id, api_key: "" });
      if (action === "logout") setConfig({ account_id: null });
    }
    setNotice(result.detail);
  });

  if (!cloudProvider) return null;
  return (
    <Stack spacing={1.5}>
      <TextField select size="small" label="Authentication" value={config.auth_mode}
        disabled={busy} onChange={(event) => setConfig({
          auth_mode: event.target.value as "api_key" | "subscription",
          account_id: null, api_key: "",
          ...(event.target.value === "subscription" && config.provider === "openai" ? { model: "", endpoint: "https://api.openai.com/v1" } : {}),
          ...(event.target.value === "subscription" && config.provider === "mistral" ? { model: "", endpoint: "https://api.mistral.ai/v1" } : {}),
        })}>
        <MenuItem value="api_key">API key</MenuItem>
        <MenuItem value="subscription">{config.provider === "openai" ? "ChatGPT subscription (browser sign-in)" : "Provider account"}</MenuItem>
      </TextField>
      {busy && <LinearProgress aria-label="Account operation in progress" />}
      {signingIn && <Button size="small" sx={{ alignSelf: "flex-start" }} onClick={() => void cancelSignIn()}>Cancel sign-in</Button>}
      {error && <Alert severity="error">{error}</Alert>}
      {notice && <Alert severity="info">{notice}</Alert>}
      {config.auth_mode === "api_key" && <Button size="small" color="warning" sx={{ alignSelf: "flex-start" }} disabled={busy || credentialMigrationRequired}
        onClick={() => void run(async (isCurrent) => {
          const provider = config.provider;
          await invoke("delete_agent_api_key", { provider });
          if (!isCurrent()) return;
          setConfig({ api_key: "" });
          onConnectionChange();
          setNotice("Saved API key removed from the OS credential store.");
        })}>Remove saved API key</Button>}
      {config.auth_mode === "api_key" && credentialMigrationRequired && <Typography variant="caption" color="text.secondary">
        Migrate the legacy key by loading its models or saving its settings before removing saved API keys.
      </Typography>}
      {config.auth_mode === "subscription" && <>
        <Typography variant="body2" color="text.secondary">
          Case processing still requires an approved provider and destination. Expired credentials and usage limits pause the affected operation.
        </Typography>

        {(config.provider === "openai" || config.provider === "mistral") && <>
          <TextField select size="small" label="Account connection" value={config.account_id ?? ""} disabled={busy}
            helperText={unlistedSelection
              ? `Saved account selection retained. Allow ${credentialStore} access to refresh its details.`
              : !selectedAccounts.length
              ? `No saved connection details are available. Allow ${credentialStore} access to refresh connections, or connect an account.`
              : `Connection details are cached. Refreshing connections requires ${credentialStore} access.`}
            onChange={(event) => {
              if (!event.target.value) {
                setConfig({ account_id: null, model: "" });
                onConnectionChange();
                setNotice("No account selected.");
                return;
              }
              const account = selectedAccounts.find((entry) => entry.account_id === event.target.value);
              if (account) selectAccount(account);
            }}>
            <MenuItem value="">Select a connection</MenuItem>
            {unlistedSelection && <MenuItem value={unlistedSelection}>Saved selection · {unlistedSelection.slice(-8)} · details not loaded</MenuItem>}
            {selectedAccounts.map((account) => <MenuItem key={account.account_id} value={account.account_id}>
              {account.email ?? account.subject} · {account.account_id.slice(-8)}{account.connected ? "" : " · disconnected"}
            </MenuItem>)}
          </TextField>
          {selected && <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
            <Chip size="small" label={selected.connected ? "Connected" : "Disconnected"} color={selected.connected ? "success" : "default"} />
            <Typography variant="caption" color="text.secondary">
              {config.provider === "openai" ? "ChatGPT plan usage" : "Mistral account API allowance / enabled pay-as-you-go"}
            </Typography>
          </Stack>}
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
            <Button size="small" disabled={busy} onClick={() => void run(async (isCurrent) => {
              await refresh(true);
              if (isCurrent()) onConnectionChange();
            })}>Allow {credentialStore} access and refresh connections</Button>
            <Button size="small" disabled={busy || !selected?.connected} onClick={() => void run(async (isCurrent) => {
              if (!config.account_id) return;
              const result = await invoke<DisconnectResult>("disconnect_agent_account", { provider: config.provider, accountId: config.account_id });
              if (!isCurrent()) return;
              await refresh();
              if (!isCurrent()) return;
              setConfig({ account_id: null, model: "" });
              onConnectionChange();
              setNotice(result.remote_revocation_confirmed ? "Account disconnected." : "Disconnected in Exhume. Remote revocation was not confirmed; review app access in your provider account settings.");
            })}>Disconnect</Button>
          </Stack>
        </>}

        {config.provider === "openai" && <>
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="contained" disabled={busy} onClick={() => void signInChatGPT(null)}>Sign in with ChatGPT</Button>
            {config.account_id && <Button size="small" disabled={busy} onClick={() => void signInChatGPT(config.account_id)}>Reconnect selected account</Button>}
          </Stack>
          <Typography variant="caption" color="text.secondary">Opens your default browser to authorize eligible ChatGPT subscription access. No API key is needed. Available models load automatically after sign-in.</Typography>
        </>}

        {config.provider === "mistral" && <>
          <Typography variant="body2">Complete the official Vibe account sign-in in a terminal:</Typography>
          <Box component="code" sx={{ fontSize: 12, overflowWrap: "anywhere", p: 1, bgcolor: "action.hover" }}>
            exhume-agent --provider mistral --auth login
          </Box>
          <Typography variant="caption" color="text.secondary">
            Vibe provisions a standard Mistral API credential. Exhume uses that credential directly with Mistral and stores its copy in the OS credential store. Included usage and any pay-as-you-go settings belong to your Mistral account.
          </Typography>
          <TextField size="small" label="Connection label" value={label} disabled={busy} onChange={(event) => setLabel(event.target.value)} />
          <Button size="small" variant="outlined" disabled={busy || !label.trim()} sx={{ alignSelf: "flex-start" }} onClick={() => void run(async (isCurrent) => {
            const account = await invoke<AccountStatus>("import_mistral_agent_account", { accountId: label.trim() });
            if (!isCurrent()) return;
            await refresh();
            if (isCurrent()) selectAccount(account);
          })}>Connect credential from completed Vibe sign-in</Button>
        </>}

        {(config.provider === "claude" || config.provider === "anthropic") && <>
          <Typography variant="body2">Connect and check an account through the installed, unmodified Claude Code runtime. This connection cannot currently run investigations.</Typography>
          <Alert severity="warning">Claude account inference is unavailable: the official runtime cannot attest that managed startup hooks and plugins are disabled before receiving evidence. Use an explicitly approved API-key connection for Claude investigations. Saving this account selection does not enable inference.</Alert>
          <TextField size="small" label="Claude executable (optional)" value={config.runtime_path ?? ""} disabled={busy}
            onChange={(event) => setConfig({ runtime_path: event.target.value || null })} helperText="Leave empty to use claude from PATH." />
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="outlined" disabled={busy} onClick={() => void nativeAction("login")}>Connect Claude account only</Button>
            <Button size="small" disabled={busy} onClick={() => void nativeAction("status")}>Check account</Button>
            <Button size="small" disabled={busy || !config.account_id} onClick={() => void nativeAction("logout")}>Disconnect</Button>
          </Stack>
          {native && <Typography variant="caption">{native.account_label ?? "No verified account"} · {native.authentication}</Typography>}
        </>}
      </>}
    </Stack>
  );
}
