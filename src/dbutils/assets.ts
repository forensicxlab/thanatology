import { invoke } from "@tauri-apps/api/core";
import type { DiscussionAttachmentRow } from "./types";

export type AssetSource = NonNullable<DiscussionAttachmentRow["asset_source"]>;
export type AssetRendition = "original" | "thumbnail";
export interface RecoveredAsset {
  assetId: string;
  url: string;
  mime: string | null;
  size: number;
  sha256: string;
  sourceSha256: string;
  authentication: string;
  metadataHashChecked: boolean;
  cacheHit: boolean;
  rendition: AssetRendition;
}
export interface AssetFailure { code: string; message: string }
export function assetFailure(error: unknown): AssetFailure {
  if (error && typeof error === "object" && "code" in error && "message" in error
      && typeof error.code === "string" && typeof error.message === "string") return { code: error.code, message: error.message };
  return { code: "internal", message: "Could not recover this attachment. Refresh the conversation and retry." };
}
export const prepareAttachment = (source: AssetSource, rendition: AssetRendition, requestId: string) =>
  invoke<RecoveredAsset>("prepare_attachment", { request: { ...source, rendition, requestId } });
export const saveAttachment = (source: AssetSource, rendition: AssetRendition, requestId: string, destination: string) =>
  invoke<RecoveredAsset>("save_attachment", { request: { ...source, rendition, requestId }, destination });
export const cancelAttachment = (source: AssetSource, requestId: string) =>
  invoke<void>("cancel_attachment", { evidenceId: source.evidenceId, partitionId: source.partitionId, requestId });
