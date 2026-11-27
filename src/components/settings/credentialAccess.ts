import { platform } from "@tauri-apps/plugin-os";

export function credentialStoreName(): string {
  try { return platform() === "macos" ? "Keychain" : "OS credential store"; }
  catch { return "OS credential store"; }
}

export function requiresCredentialAccess(reason: unknown): boolean {
  return /^credential_access_required(?:\s*:|$)/.test(String(reason));
}
