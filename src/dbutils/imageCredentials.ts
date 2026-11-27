import { invoke } from "@tauri-apps/api/core";

export interface ImageAccessStatus {
  path: string;
  encrypted: boolean;
  unlocked: boolean;
  passwordSupported: boolean;
  format: string | null;
  scheme: string | null;
}

export interface ImageAccessError {
  code: string;
  message: string;
}

export function imageAccessError(error: unknown): ImageAccessError {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const typed = error as ImageAccessError;
    if (typeof typed.code === "string" && typeof typed.message === "string") return typed;
  }
  // Do not stringify unknown invoke errors: a transport error may include its
  // request payload. In particular, never log a failed password submission.
  return { code: "internal", message: "Could not access the evidence image. Please retry." };
}

export function getImageAccess(evidenceId: number): Promise<ImageAccessStatus> {
  return invoke("get_evidence_container_status", { evidenceId });
}

export function unlockImage(evidenceId: number, password: string): Promise<ImageAccessStatus> {
  return invoke("unlock_evidence_container", { evidenceId, password });
}
