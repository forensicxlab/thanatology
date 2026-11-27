import assert from "node:assert/strict";
import test from "node:test";
import { useAiConfigStore } from "../src/store/aiConfigStore.ts";

const initial = useAiConfigStore.getState();
function setup(invoke) {
  useAiConfigStore.setState(initial, true);
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
}

test("a failed config read remains visible and blocks overwriting it with defaults", async () => {
  const calls = [];
  setup(async (command) => { calls.push(command); throw new Error("Synthetic unreadable config"); });
  await useAiConfigStore.getState().loadConfig();
  const state = useAiConfigStore.getState();
  assert.equal(state.loaded, false);
  assert.equal(state.loading, false);
  assert.match(state.loadError, /Synthetic unreadable config/);
  await assert.rejects(state.saveConfig(), /Load the saved AI configuration/);
  assert.deepEqual(calls, ["load_ai_config"]);
});

test("migration metadata does not expose a key or overwrite unsaved edits when refreshed", async () => {
  let migrationRequired = true;
  setup(async (command) => {
    assert.equal(command, "load_ai_config");
    return { ...initial.config, api_key: "", credential_migration_required: migrationRequired };
  });
  await useAiConfigStore.getState().loadConfig();
  assert.equal(useAiConfigStore.getState().credentialMigrationRequired, true);
  assert.equal(useAiConfigStore.getState().config.api_key, "");
  useAiConfigStore.getState().setConfig({ model: "unsaved-selection" });
  migrationRequired = false;
  await useAiConfigStore.getState().refreshCredentialStatus();
  assert.equal(useAiConfigStore.getState().credentialMigrationRequired, false);
  assert.equal(useAiConfigStore.getState().config.model, "unsaved-selection");
});

test("failed explicit save retains migration status and settings for retry", async () => {
  setup(async (command) => {
    if (command === "load_ai_config") return { ...initial.config, credential_migration_required: true };
    assert.equal(command, "save_ai_config");
    throw new Error("Synthetic secure-store denial");
  });
  await useAiConfigStore.getState().loadConfig();
  useAiConfigStore.getState().setConfig({ model: "unsaved-selection" });
  await assert.rejects(useAiConfigStore.getState().saveConfig(), /Synthetic secure-store denial/);
  assert.equal(useAiConfigStore.getState().credentialMigrationRequired, true);
  assert.equal(useAiConfigStore.getState().config.model, "unsaved-selection");
});
