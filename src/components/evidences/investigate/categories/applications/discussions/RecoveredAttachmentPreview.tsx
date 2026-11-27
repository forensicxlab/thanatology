import * as React from "react";
import { Box, Button, CircularProgress, Stack, Tooltip, Typography } from "@mui/material";
import { save } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import type { DiscussionAttachmentRow } from "../../../../../../dbutils/types";
import {
  assetFailure, cancelAttachment, prepareAttachment, saveAttachment,
  type AssetSource, type AssetRendition, type RecoveredAsset, type AssetFailure,
} from "../../../../../../dbutils/assets";

interface Props { attachment: DiscussionAttachmentRow; source: AssetSource }

/** Only visible previews request bytes. Message paging remains SQL-backed and
 * independent of media recovery; one damaged file cannot remove a message. */
export default function RecoveredAttachmentPreview({ attachment, source }: Props) {
  const element = React.useRef<HTMLDivElement>(null);
  const alive = React.useRef(true);
  const sequence = React.useRef(0);
  const pending = React.useRef<string | null>(null);
  const attempted = React.useRef(false);
  const [visible, setVisible] = React.useState(false);
  const [asset, setAsset] = React.useState<RecoveredAsset | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [phase, setPhase] = React.useState("");
  const [error, setError] = React.useState<AssetFailure | null>(null);
  const [displayFailed, setDisplayFailed] = React.useState(false);
  const image = attachment.kind === "image" || attachment.kind === "sticker";
  const video = attachment.kind === "video";
  const label = attachment.file_name ?? attachment.local_path ?? "Recovered attachment";

  React.useEffect(() => {
    alive.current = true;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "128px" });
    if (element.current) observer.observe(element.current);
    return () => {
      alive.current = false;
      ++sequence.current;
      observer.disconnect();
      if (pending.current) void cancelAttachment(source, pending.current).catch(() => {});
    };
  }, [source.evidenceId, source.partitionId, source.referenceId, source.generation]);

  const recover = React.useCallback(async (rendition: AssetRendition) => {
    const current = ++sequence.current;
    setBusy(true); setError(null); setDisplayFailed(false); setPhase("Queued for media recovery…");
    let id = crypto.randomUUID(); pending.current = id;
    let stop: (() => void) | undefined;
    try {
      stop = await listen<string>(`attachment_progress_${id}`, () => {
        if (alive.current && sequence.current === current) setPhase("Reading and verifying media…");
      });
      if (!alive.current || sequence.current !== current) return;
      let recovered: RecoveredAsset;
      try {
        recovered = await prepareAttachment(source, rendition, id);
      } catch (err) {
        const failure = assetFailure(err);
        if (rendition !== "thumbnail" || !image || !["missing_evidence", "invalid_metadata", "unsupported"].includes(failure.code)) throw err;
        // A missing/unsupported thumbnail can use the original image. An
        // authentication failure remains explicit instead of being hidden.
        if (!alive.current || sequence.current !== current) return;
        try { stop(); } catch { /* Listener may already be removed during navigation. */ }
        stop = undefined;
        id = crypto.randomUUID(); pending.current = id;
        recovered = await prepareAttachment(source, "original", id);
      }
      if (alive.current && sequence.current === current) setAsset(recovered);
    } catch (err) {
      if (alive.current && sequence.current === current) setError(assetFailure(err));
    } finally {
      try { stop?.(); } catch { /* Listener may already be removed during navigation. */ }
      if (alive.current && sequence.current === current) { pending.current = null; setBusy(false); setPhase(""); }
    }
  }, [source.evidenceId, source.partitionId, source.referenceId, source.generation, image]);

  React.useEffect(() => {
    if (!visible || attempted.current || (!image && !(video && attachment.thumbnail_path))) return;
    attempted.current = true;
    void recover(attachment.thumbnail_path ? "thumbnail" : "original");
  }, [visible, image, video, attachment.thumbnail_path, recover]);

  const cancel = () => {
    const id = pending.current;
    ++sequence.current; pending.current = null;
    setBusy(false); setSaving(false); setPhase("");
    setError({ code: "cancelled", message: "Media recovery cancelled. The message is retained." });
    if (id) void cancelAttachment(source, id).catch(() => {});
  };

  const saveFile = async () => {
    const rendition = asset?.rendition ?? "original";
    const name = (attachment.file_name ?? "Recovered attachment").split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, "_").slice(0, 180) || "Recovered attachment";
    setSaving(true); setError(null);
    const current = ++sequence.current;
    try {
      const destination = await save({ title: "Save recovered Recovered media", defaultPath: `${rendition === "thumbnail" ? "thumbnail-" : ""}${name}` });
      if (!destination || !alive.current || sequence.current !== current) return;
      const id = crypto.randomUUID(); pending.current = id;
      const recovered = await saveAttachment(source, rendition, id, destination);
      if (alive.current && sequence.current === current) setAsset(recovered);
    } catch (err) {
      if (alive.current && sequence.current === current) setError(assetFailure(err));
    } finally {
      if (alive.current && sequence.current === current) { pending.current = null; setSaving(false); }
    }
  };

  const loadLabel = video ? "Load video" : attachment.kind === "audio" ? "Load audio" : image ? "Load original" : "Recover file";
  const original = asset?.rendition === "original";
  return (
    <Box ref={element} sx={{ mt: 1, maxWidth: { xs: 260, sm: 340 }, minHeight: image ? 100 : 56, border: 1, borderColor: "divider", bgcolor: "background.default", p: 0.75 }}>
      <Tooltip title={attachment.absolute_path ?? attachment.local_path ?? label}>
        <Typography variant="body2" noWrap>{label}</Typography>
      </Tooltip>
      {asset && !displayFailed && (image || asset.rendition === "thumbnail") && (
        <Box component="img" src={asset.url} alt={label} onError={() => setDisplayFailed(true)}
          sx={{ display: "block", maxWidth: "100%", maxHeight: 260, mt: 0.75, objectFit: "contain" }} />
      )}
      {asset && original && video && !displayFailed && (
        <Box component="video" src={asset.url} controls preload="metadata" onError={() => setDisplayFailed(true)}
          onClick={(event) => event.stopPropagation()} sx={{ display: "block", maxWidth: "100%", maxHeight: 260, mt: 0.75 }} />
      )}
      {asset && original && attachment.kind === "audio" && !displayFailed && (
        <Box component="audio" src={asset.url} controls preload="metadata" onError={() => setDisplayFailed(true)}
          onClick={(event) => event.stopPropagation()} sx={{ display: "block", width: "100%", mt: 0.75 }} />
      )}
      {!asset && !image && <AttachFileIcon fontSize="small" sx={{ mt: 0.75, color: "text.secondary" }} />}
      {busy && <Stack direction="row" spacing={1} sx={{ alignItems: "center", mt: 0.75 }}><CircularProgress size={14} /><Typography variant="caption">{phase}</Typography></Stack>}
      {error && <Typography variant="caption" component="div" color="error.main" sx={{ mt: 0.5 }}>{error.message}</Typography>}
      {displayFailed && <Typography variant="caption" component="div" color="text.secondary">Preview unavailable. The verified file can be saved.</Typography>}
      {asset && <Tooltip title={`Plaintext SHA-256: ${asset.sha256}\nAcquired file SHA-256: ${asset.sourceSha256}\nValidation: ${asset.authentication}${asset.metadataHashChecked ? " + recorded plaintext hash" : ""}`}>
        <Typography variant="caption" component="div" color="text.secondary" sx={{ mt: 0.5 }}>{asset.rendition === "thumbnail" ? "Recovered thumbnail" : "Recovered original"} · {asset.size.toLocaleString()} bytes{asset.cacheHit ? " · cache verified" : " · verified"}</Typography>
      </Tooltip>}
      <Stack direction="row" spacing={0.5} sx={{ mt: 0.5 }} onClick={(event) => event.stopPropagation()}>
        {busy || saving ? <Button size="small" onClick={cancel}>{saving ? "Cancel save" : "Cancel recovery"}</Button> : <>
          {(!asset || !original || displayFailed) && <Button size="small" onClick={() => void recover("original")}>{error ? "Retry original" : loadLabel}</Button>}
          {asset && <Button size="small" onClick={() => void saveFile()}>Save {asset.rendition === "thumbnail" ? "thumbnail" : "file"}</Button>}
        </>}
      </Stack>
    </Box>
  );
}
