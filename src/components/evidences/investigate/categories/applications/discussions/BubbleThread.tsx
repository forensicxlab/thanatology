import * as React from "react";
import { Box, CircularProgress, Stack, Typography, IconButton, Tooltip } from "@mui/material";

import { recordedTimestamp, type DiscussionMessageView } from "../../../../../../dbutils/discussionModel";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import MessageContent from "./MessageContent";
import MessageStatus from "./MessageStatus";
import MediaAttachmentPreview from "./MediaAttachmentPreview";

interface BubbleThreadProps {
  messages: DiscussionMessageView[];
  loading?: boolean;
  selectedMessageId: number | null;
  onSelectMessage: (message: DiscussionMessageView) => void;
}

function directionOf(message: DiscussionMessageView) {
  if (
    message.presentation.system
  ) {
    return "system";
  }
  if (message.direction === "outgoing") return "outgoing";
  if (message.direction === "incoming") return "incoming";
  return "unknown";
}

function bodyFallback(message: DiscussionMessageView) {
  if (message.type_family === "reaction") return "Reaction";
  if (message.type_family === "link_preview") return "Link preview";
  if (message.type_family === "media_reference") return "Media reference";
  return message.type_family || "Media message";
}

function timestampLabel(value: number | null) {
  return value == null ? "" : recordedTimestamp({ unix_ms: value }) ?? "Unrecognized timestamp";
}

function MessageBubble({
  message,
  selected,
  onSelect,
}: {
  message: DiscussionMessageView;
  selected: boolean;
  onSelect: (message: DiscussionMessageView) => void;
}) {
  const direction = directionOf(message);
  const outgoing = direction === "outgoing";
  const system = direction === "system";
  const body = message.text || bodyFallback(message);
  const inspect = (event: React.MouseEvent) => {
    if (event.target instanceof Element && event.target.closest("button, a, audio, video, input, summary, img, [role='button']")) return;
    if (window.getSelection()?.toString()) return;
    onSelect(message);
  };
  const detailsButton = <Tooltip title="Inspect record">
    <IconButton size="small" aria-label={system ? "Inspect conversation event" : "Inspect message"}
      onClick={(event) => { event.stopPropagation(); onSelect(message); }} sx={{ color: "inherit", p: 0.25 }}>
      <InfoOutlinedIcon sx={{ fontSize: 16 }} />
    </IconButton>
  </Tooltip>;

  if (system) {
    return (
      <Box sx={{ display: "flex", justifyContent: "center", my: 1 }}>
        <Box
          onClick={inspect}
          sx={{
            px: 1.25,
            py: 0.5,
            maxWidth: "78%",
            bgcolor: selected ? "action.selected" : "background.default",
            border: 1,
            borderColor: selected ? "primary.main" : "divider",
            cursor: "pointer",
          }}
        >
          <MessageContent message={message} />
          {!message.text && <Typography variant="body2">{body}</Typography>}
          <Stack direction="row" sx={{ mt: 0.5, gap: 1, alignItems: "center", justifyContent: "center", color: "text.secondary" }}>
            <Typography variant="caption">{timestampLabel(message.timestamp_ms)}</Typography>
            {detailsButton}
          </Stack>
        </Box>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: outgoing ? "flex-end" : "flex-start",
        my: 0.75,
      }}
    >
      <Box
        onClick={inspect}
        sx={{
          maxWidth: { xs: "88%", md: "72%" },
          minWidth: 120,
          px: 1.25,
          py: 0.85,
          bgcolor: outgoing ? "primary.dark" : "background.paper",
          color: outgoing ? "primary.contrastText" : "text.primary",
          border: 1,
          borderColor: selected
            ? "primary.light"
            : outgoing
              ? "primary.dark"
              : "divider",
          borderRadius: 2,
          borderTopRightRadius: outgoing ? 0.5 : 2,
          borderTopLeftRadius: outgoing ? 2 : 0.5,
          cursor: "pointer",
          boxShadow: selected ? 2 : 0,
        }}
      >
        {!outgoing && message.sender ? (
          <Typography
            variant="caption"
            sx={{
              display: "block",
              color: "text.secondary",
              mb: 0.25,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {message.sender}
          </Typography>
        ) : null}

        <MessageContent message={message}>
          {message.attachments.map((attachment) => (
            <MediaAttachmentPreview key={attachment.id} attachment={attachment} />
          ))}
        </MessageContent>

        {!message.text && !message.presentation.poll && message.attachments.length === 0 ? (
          <Typography variant="body2">{body}</Typography>
        ) : null}

        <Stack
          direction="row"
          sx={{
            mt: 0.5,
            gap: 0.75,
            justifyContent: "flex-end",
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <MessageStatus receipt={message.presentation.receipt} />
          <Typography
            variant="caption"
            sx={{
              color: outgoing ? "rgba(255,255,255,0.72)" : "text.secondary",
            }}
          >
            {timestampLabel(message.timestamp_ms)}
          </Typography>
          {detailsButton}
        </Stack>
      </Box>
    </Box>
  );
}

export default function BubbleThread({
  messages,
  loading = false,
  selectedMessageId,
  onSelectMessage,
}: BubbleThreadProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [messages[0]?.id]);

  return (
    <Box
      ref={scrollRef}
      sx={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        px: { xs: 1, md: 2 },
        py: 1.5,
        bgcolor: "background.default",
      }}
    >
      {loading && messages.length === 0 ? (
        <Box
          sx={{
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <CircularProgress size={24} />
        </Box>
      ) : (
        messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            selected={message.id === selectedMessageId}
            onSelect={onSelectMessage}
          />
        ))
      )}
    </Box>
  );
}
