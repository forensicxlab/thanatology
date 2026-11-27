import { Alert, Box, Chip, Stack, Tooltip, Typography } from "@mui/material";
import type { ReactNode } from "react";
import CheckBoxOutlineBlankIcon from "@mui/icons-material/CheckBoxOutlineBlank";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import PollOutlinedIcon from "@mui/icons-material/PollOutlined";
import { recordedDuration, type DiscussionMessageView } from "../../../../../../dbutils/discussionModel";

/** Structured content is read-only: this is acquired evidence, not a live messenger. */
export default function MessageContent({ message, children }: { message: DiscussionMessageView; children?: ReactNode }) {
  const { presentation: view } = message;
  const poll = view.poll;
  const body = message.record_kind === "signal.expiration_timer_update" && view.expirySeconds !== null
    ? view.expirySeconds === 0 ? "Disappearing messages disabled" : `Disappearing messages: ${recordedDuration(view.expirySeconds)}`
    : message.text;
  const grouped = new Map<string, typeof view.reactions>();
  for (const reaction of view.reactions) {
    const list = grouped.get(reaction.emoji) ?? [];
    list.push(reaction);
    grouped.set(reaction.emoji, list);
  }
  return (
    <Stack spacing={0.75}>
      {view.notices.length > 0 || view.revisions.length > 0 ? (
        <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5 }}>
          {view.revisions.length > 0 && <Chip size="small" variant="outlined" label="Edited" sx={{ color: "inherit" }} />}
          {view.notices.map(notice => <Chip key={notice} size="small" variant="outlined" label={notice} sx={{ color: "inherit", height: "auto", "& .MuiChip-label": { whiteSpace: "normal" } }} />)}
        </Stack>
      ) : null}
      {view.quote && (
        <Box sx={{ borderLeft: 3, borderColor: "divider", pl: 1, py: 0.5, bgcolor: "action.hover" }}>
          <Typography variant="caption" sx={{ display: "block", opacity: 0.8, overflowWrap: "anywhere" }}>
            Quoted message{view.quote.author ? ` · ${view.quote.author}` : ""}
          </Typography>
          <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {view.quote.text ?? "Quoted text unavailable — inspect the record"}
          </Typography>
        </Box>
      )}
      {poll ? (
        <Box aria-label="Recorded poll" sx={{ minWidth: 200 }}>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", mb: 0.5 }}>
            <PollOutlinedIcon fontSize="small" />
            <Typography variant="caption">Poll · {poll.multiple === true ? "Multiple selections allowed" : poll.multiple === false ? "Single selection" : "Selection mode not recorded"}</Typography>
          </Stack>
          <Typography variant="body2" sx={{ fontWeight: 600, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{poll.question}</Typography>
          <Box component="ul" aria-label="Recorded poll options" sx={{ p: 0, m: 0, mt: 0.75, listStyle: "none" }}>
            {poll.options.slice(0, 50).map((option, index) => (
              <Stack component="li" key={index} direction="row" sx={{ gap: 0.75, alignItems: "flex-start", py: 0.5 }}>
                {poll.multiple === true ? <CheckBoxOutlineBlankIcon sx={{ fontSize: 17, mt: 0.2 }} /> : <RadioButtonUncheckedIcon sx={{ fontSize: 17, mt: 0.2 }} />}
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{option}</Typography>
              </Stack>
            ))}
          </Box>
          {poll.options.length > 50 && <Typography variant="caption">{poll.options.length - 50} more options retained in the parsed JSON.</Typography>}
          {!poll.options.length && <Typography variant="caption">Options unavailable</Typography>}
          <Typography variant="caption" sx={{ display: "block", mt: 0.5, opacity: 0.8 }}>Vote results unavailable in this view.</Typography>
          {message.text && message.text !== poll.question && <Typography variant="body2" sx={{ mt: 0.75, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</Typography>}
        </Box>
      ) : body ? (
        <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.45 }}>{body}</Typography>
      ) : null}
      {children}
      {grouped.size > 0 && (
        <Stack direction="row" aria-label="Recorded reactions" sx={{ gap: 0.5, flexWrap: "wrap" }}>
          {[...grouped].slice(0, 20).map(([emoji, entries]) => (
            <Tooltip key={emoji} title={`${entries.length} recorded reaction${entries.length === 1 ? "" : "s"}. ${entries.slice(0, 10).map(entry => entry.actor ?? "Actor not recorded").join(", ")}. Full details in the inspector.`}>
              <Chip size="small" variant="outlined" label={`${emoji} ${entries.length}`} sx={{ color: "inherit" }} />
            </Tooltip>
          ))}
          {grouped.size > 20 && <Typography variant="caption">More reactions in message details.</Typography>}
        </Stack>
      )}
      {view.warnings.length > 0 && (
        <Alert severity="warning" sx={{ py: 0, "& .MuiAlert-message": { fontSize: 12 } }}>
          Some structured details could not be interpreted. Inspect the parsed record.
        </Alert>
      )}
    </Stack>
  );
}
