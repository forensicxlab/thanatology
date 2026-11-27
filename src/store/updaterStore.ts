import { Channel, invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

export interface UpdaterInfo {
  currentVersion: string;
  supported: boolean;
  reason: string | null;
  downloadPage: string;
  blockers: string[];
}

interface AvailableUpdate { version: string; notes: string }
interface DownloadProgress { downloaded: number; total: number | null }
type Operation = "checking" | "downloading" | "installing" | null;

interface UpdaterState {
  info: UpdaterInfo | null;
  update: AvailableUpdate | null;
  operation: Operation;
  progress: DownloadProgress;
  downloaded: boolean;
  checked: boolean;
  error: string | null;
  refreshInfo: () => Promise<void>;
  check: () => Promise<void>;
  download: () => Promise<void>;
  install: () => Promise<void>;
}

// Retain the download and progress when the user leaves Settings. None of these
// actions runs a network check until the user presses Check for updates.
export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  info: null, update: null, operation: null,
  progress: { downloaded: 0, total: null },
  downloaded: false, checked: false, error: null,
  refreshInfo: async () => {
    try { set({ info: await invoke<UpdaterInfo>("updater_info") }); }
    catch (error) { set({ info: null, error: String(error) }); }
  },
  check: async () => {
    if (get().operation) return;
    set({ operation: "checking", error: null, update: null, downloaded: false, checked: false });
    try {
      const update = await invoke<AvailableUpdate | null>("check_app_update");
      set({ update, checked: true });
    } catch (error) { set({ error: String(error) }); }
    finally { set({ operation: null }); }
  },
  download: async () => {
    if (get().operation || !get().update) return;
    set({ operation: "downloading", error: null, downloaded: false, progress: { downloaded: 0, total: null } });
    const onProgress = new Channel<DownloadProgress>();
    onProgress.onmessage = (progress) => set({ progress });
    try {
      await invoke("download_app_update", { onProgress });
      set({ downloaded: true });
      await get().refreshInfo();
    } catch (error) { set({ error: String(error) }); }
    finally { set({ operation: null }); }
  },
  install: async () => {
    if (get().operation || !get().downloaded) return;
    set({ operation: "installing", error: null });
    try { await invoke("install_app_update"); }
    catch (error) {
      set({ operation: null, error: String(error) });
      await get().refreshInfo();
    }
  },
}));
