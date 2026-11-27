import * as React from "react";
import { Alert, Box, Button, Divider, Drawer, IconButton, Stack, Tab, Tabs, Typography } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { recordedTimestamp, type DiscussionMessageView } from "../../../../../../dbutils/discussionModel";
import MessageContent from "./MessageContent";
import MessageStatus from "./MessageStatus";

const flag = (value: boolean | null) => value === null ? "Unknown / not recorded" : value ? "True" : "False";

function Fields({ rows }: { rows: [string, unknown][] }) {
  return <Box component="dl" sx={{ display: "grid", gridTemplateColumns: "135px minmax(0,1fr)", gap: 0.75, my: 1.5, fontSize: 12 }}>
    {rows.map(([name, value]) => <React.Fragment key={name}>
      <Box component="dt" sx={{ color: "text.secondary" }}>{name}</Box>
      <Box component="dd" sx={{ m: 0, overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{value == null ? "Not recorded" : String(value)}</Box>
    </React.Fragment>)}
  </Box>;
}

export default function MessageInspector({ message, onClose }: { message: DiscussionMessageView | null; onClose: () => void }) {
  const [tab, setTab] = React.useState(0);
  const [copyError, setCopyError] = React.useState<string | null>(null);
  React.useEffect(() => { setTab(0); setCopyError(null); }, [message?.id]);
  const view = message?.presentation;
  const raw = message?.json_raw ?? "No parsed JSON available.";
  const copy = async () => {
    try { await navigator.clipboard.writeText(message?.json_raw ?? ""); setCopyError(null); }
    catch { setCopyError("The parsed JSON could not be copied to the clipboard."); }
  };
  return (
    <Drawer anchor="right" open={message !== null} onClose={onClose}
      slotProps={{ paper: { role: "dialog", "aria-labelledby": "message-inspector-title", sx: { width: { xs: "96vw", md: 580 }, maxWidth: "100vw", p: 2, boxSizing: "border-box" } } }}>
      {message && view && <>
        <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "center" }}>
          <Typography id="message-inspector-title" variant="subtitle1">{view.system ? "Conversation event" : "Message details"}</Typography>
          <IconButton aria-label="Close message details" onClick={onClose}><CloseIcon /></IconButton>
        </Stack>
        <Typography variant="caption" sx={{ color: "text.secondary", mb: 1 }}>Record {message.id} · {message.parser}</Typography>
        <Tabs value={tab} onChange={(_, value: number) => setTab(value)} aria-label="Message inspector sections">
          <Tab id="message-inspector-tab-0" aria-controls="message-inspector-panel-0" label="Overview" />
          <Tab id="message-inspector-tab-1" aria-controls="message-inspector-panel-1" label={`History (${view.revisions.length})`} />
          <Tab id="message-inspector-tab-2" aria-controls="message-inspector-panel-2" label="Parsed JSON" />
        </Tabs>
        <Box role="tabpanel" id={`message-inspector-panel-${tab}`} aria-labelledby={`message-inspector-tab-${tab}`} sx={{ overflow: "auto", flex: 1, minHeight: 0, pt: 1.5 }}>
          {view.warnings.slice(0, 20).map(warning => <Alert key={warning} severity="warning" sx={{ mb: 1 }}>{warning}</Alert>)}
          {view.warnings.length > 20 && <Typography variant="caption">Additional structured-field warnings: {view.warnings.length - 20}. Inspect the parsed JSON.</Typography>}
          {tab === 0 && <>
            <MessageStatus receipt={view.receipt} />
            <Typography variant="caption" sx={{ display: "block", color: "text.secondary", my: 1 }}>{view.receipt.description}</Typography>
            <MessageContent message={message} />
            <Divider sx={{ my: 1.5 }} />
            <Typography variant="subtitle2">Recorded state</Typography>
            <Fields rows={[
              ["Direction", message.direction], ["Sender", message.sender], ["Sender ID", message.sender_jid],
              ["Read flag", flag(view.read)], ["Delivery flag", flag(view.delivered)],
              ["Deleted flag", flag(view.deleted)], ["App status code", view.rawStatus],
              ...view.nativeCodes.map<[string, unknown]>(code => [code.label, code.value]),
              ["Message time (UTC)", recordedTimestamp({ unix_ms: message.timestamp_ms })],
              ["Sent time (UTC)", view.sent], ["Receive time (UTC)", view.received],
              ["Expiry timer (sec)", view.expirySeconds], ["Expiry start (UTC)", view.expirationStart],
            ]} />
            <Typography variant="caption" color="text.secondary">App codes are preserved numerically. Timestamps and expiry settings do not establish delivery or actual deletion.</Typography>
            <Divider sx={{ my: 1.5 }} />
            <Typography variant="subtitle2">Source provenance</Typography>
            <Fields rows={[
              ["Source file", message.source_path ?? view.source.path], ["Table", view.source.table],
              ["Source row", message.message_rowid ?? view.source.rowid], ["Source record ID", view.source.id ?? view.source.record_id],
              ["Artefact ID", message.artifact_id], ["Record kind", message.record_kind], ["Record schema", view.source.schema_variant],
            ]} />
            {message.attachments.length > 0 && <>
              <Divider sx={{ my: 1.5 }} />
              <Typography variant="subtitle2">Attachment references</Typography>
              <Typography variant="caption" color="text.secondary">Media stays on demand. Use the conversation controls to preview or export it.</Typography>
              {message.attachments.slice(0, 100).map(attachment => <Fields key={attachment.id} rows={[
                ["File name", attachment.file_name], ["Kind / MIME", `${attachment.kind} · ${attachment.mime ?? "not recorded"}`],
                ["Size (bytes)", attachment.file_size], ["Duration (sec)", attachment.duration_seconds],
                ["Recorded path", attachment.local_path], ["Resolved file", attachment.absolute_path],
                ["Remote URL", attachment.remote_url], ["Reference ID", attachment.asset_source?.referenceId ?? attachment.id],
              ]} />)}
              {message.attachments.length > 100 && <Typography variant="caption">Additional references are retained in the parsed JSON.</Typography>}
            </>}
            {view.reactions.length > 0 && <>
              <Typography variant="subtitle2">Recorded reactions</Typography>
              {view.reactions.slice(0, 100).map((reaction, index) => <Fields key={index} rows={[["Reaction", reaction.emoji], ["Actor ID", reaction.actor], ["Time (UTC)", reaction.timestamp]]} />)}
              {view.reactions.length > 100 && <Typography variant="caption">Additional reactions are retained in the parsed JSON.</Typography>}
            </>}
          </>}
          {tab === 1 && <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Recorded edit history, in the parser's order. Receipts in the conversation refer to the current parsed revision.</Typography>
            {!view.revisions.length && <Typography variant="body2">No interpretable edit history is available in this record.</Typography>}
            {view.revisions.slice(0, 100).map((revision, index) => <Box key={index} sx={{ borderBottom: 1, borderColor: "divider", py: 1 }}>
              <Typography variant="subtitle2">Recorded revision {index + 1}</Typography>
              <Fields rows={[["Time (UTC)", revision.timestamp], ["App read code", revision.readCode]]} />
              <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{revision.body ?? "No text recorded for this revision."}</Typography>
            </Box>)}
            {view.revisions.length > 100 && <Typography variant="caption">Additional revisions are retained in the parsed JSON.</Typography>}
          </>}
          {tab === 2 && <>
            <Button size="small" disabled={!message.json_raw} startIcon={<ContentCopyIcon />} onClick={() => { void copy(); }}>Copy parsed JSON</Button>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", my: 1 }}>The parser's stored record, retained exactly. This is not a byte-for-byte dump of the acquired database row.</Typography>
            {copyError && <Alert severity="error">{copyError}</Alert>}
            {raw.length > 128000 && <Alert severity="info" sx={{ mb: 1 }}>Preview limited to the first 128,000 characters. Copy includes the complete stored record.</Alert>}
            <Box component="pre" sx={{ fontSize: 12, m: 0, p: 1, bgcolor: "action.hover", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{raw.slice(0, 128000)}</Box>
          </>}
        </Box>
      </>}
    </Drawer>
  );
}
