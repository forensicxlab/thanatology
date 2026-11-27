import { Chip, Stack, Tooltip, Typography } from "@mui/material";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutlineOutlined";
import type { InvestigationTag } from "../../../dbutils/types";
import TagChip from "./TagChip";

interface TagChipsProps {
  tags: InvestigationTag[];
  commentCount?: number;
  /** Chips shown before collapsing the rest into "+n". */
  max?: number;
}

/** Compact tag and comment indicators for data-grid cells. */
export default function TagChips({ tags, commentCount = 0, max = 3 }: TagChipsProps) {
  if (tags.length === 0 && commentCount === 0) return null;
  const shown = tags.slice(0, max);
  const hidden = tags.slice(max);

  return (
    <Stack
      direction="row"
      spacing={0.5}
      sx={{ alignItems: "center", minWidth: 0, overflow: "hidden", height: "100%" }}
    >
      {shown.map((tag) => (
        <TagChip
          key={tag.id}
          tag={tag}
          sx={{ height: 20, maxWidth: 140, fontSize: "0.7rem" }}
        />
      ))}
      {hidden.length > 0 && (
        <Tooltip title={hidden.map((tag) => tag.name).join(", ")}>
          <Chip
            size="small"
            label={`+${hidden.length}`}
            sx={{ height: 20, fontSize: "0.7rem" }}
          />
        </Tooltip>
      )}
      {commentCount > 0 && (
        <Tooltip title={`${commentCount} comment${commentCount === 1 ? "" : "s"}`}>
          <Stack
            direction="row"
            spacing={0.25}
            sx={{ alignItems: "center", color: "text.secondary", flexShrink: 0 }}
          >
            <ChatBubbleOutlineIcon sx={{ fontSize: 14 }} />
            <Typography variant="caption">{commentCount}</Typography>
          </Stack>
        </Tooltip>
      )}
    </Stack>
  );
}
