import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';

export interface AiConfig {
    provider: string;
    endpoint: string;
    api_key: string;
    model: string;
    auth_mode: "api_key" | "subscription";
    account_id: string | null;
    runtime_path: string | null;
    enable_text_specialist: boolean;
    enable_image_specialist: boolean;
    enable_audio_specialist: boolean;
    batch_size: number;
}

const DEFAULT_CONFIG: AiConfig = {
    provider: "copilot",
    endpoint: "http://10.0.0.198",
    api_key: "",
    model: "forensic-qwen",
    auth_mode: "api_key",
    account_id: null,
    runtime_path: null,
    enable_text_specialist: false,
    enable_image_specialist: false,
    enable_audio_specialist: false,
    batch_size: 10,
};

interface AiConfigState {
    config: AiConfig;
    loaded: boolean;
    loading: boolean;
    loadError: string | null;
    credentialMigrationRequired: boolean;
    setConfig: (partial: Partial<AiConfig>) => void;
    loadConfig: () => Promise<void>;
    saveConfig: () => Promise<void>;
    refreshCredentialStatus: () => Promise<void>;
}

export const useAiConfigStore = create<AiConfigState>((set, get) => ({
    config: DEFAULT_CONFIG,
    loaded: false,
    loading: false,
    loadError: null,
    credentialMigrationRequired: false,
    setConfig: (partial) => set((state) => ({ config: { ...state.config, ...partial } })),
    loadConfig: async () => {
        if (get().loading) return;
        set({ loading: true, loadError: null });
        try {
            const { credential_migration_required = false, ...config } = await invoke<AiConfig & { credential_migration_required?: boolean }>("load_ai_config");
            set({ config: { ...DEFAULT_CONFIG, ...config }, loaded: true, credentialMigrationRequired: credential_migration_required });
        } catch (reason) {
            set({ loaded: false, loadError: String(reason) });
        } finally {
            set({ loading: false });
        }
    },
    saveConfig: async () => {
        if (!get().loaded || get().loadError) throw new Error("Load the saved AI configuration successfully before saving changes.");
        const config = get().config;
        await invoke("save_ai_config", { config });
        set({ credentialMigrationRequired: false });
    },
    refreshCredentialStatus: async () => {
        try {
            const view = await invoke<{ credential_migration_required: boolean }>("load_ai_config");
            set({ credentialMigrationRequired: view.credential_migration_required });
        } catch (reason) {
            set({ loadError: String(reason) });
        }
    },
}));
