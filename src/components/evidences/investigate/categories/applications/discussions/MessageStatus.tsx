import { Stack, Tooltip, Typography } from "@mui/material";
import DoneAllIcon from "@mui/icons-material/DoneAll";
import DoneIcon from "@mui/icons-material/Done";
import HelpOutlineIcon from "@mui/icons-material/InfoOutlined";
import ScheduleIcon from "@mui/icons-material/Schedule";
import VisibilityIcon from "@mui/icons-material/Visibility";
import MarkChatUnreadIcon from "@mui/icons-material/MarkChatUnread";
import type { MessageReceipt } from "../../../../../../dbutils/discussionModel";

export default function MessageStatus({ receipt }: { receipt: MessageReceipt }) {
  const Icon = ({ read: DoneAllIcon, delivered: DoneIcon, local_read: VisibilityIcon,
    local_unread: MarkChatUnreadIcon, unconfirmed: ScheduleIcon, unknown: HelpOutlineIcon,
    system: ScheduleIcon })[receipt.kind];
  return (
    <Tooltip title={receipt.description}>
      <Stack component="span" direction="row" aria-label={receipt.label}
        sx={{ alignItems: "center", gap: 0.5, opacity: 0.85 }}>
        <Icon sx={{ fontSize: 15 }} />
        <Typography component="span" variant="caption">{receipt.label}</Typography>
      </Stack>
    </Tooltip>
  );
}
