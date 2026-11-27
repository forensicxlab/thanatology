import { Chip, type ChipProps } from "@mui/material";
import CircleIcon from "@mui/icons-material/Circle";
import type { InvestigationTag } from "../../../dbutils/types";

type TagChipProps = Omit<ChipProps, "label" | "color" | "icon"> & {
  tag: Pick<InvestigationTag, "name" | "color">;
};

/**
 * One investigator tag. The glass theme deliberately neutralises chip
 * colours, so the tag colour is carried by a dot instead.
 */
export default function TagChip({ tag, sx, ...props }: TagChipProps) {
  return (
    <Chip
      size="small"
      variant="outlined"
      label={tag.name}
      icon={<CircleIcon />}
      {...props}
      sx={[
        {
          "& .MuiChip-icon": {
            fontSize: 10,
            ml: "6px",
            color: tag.color === "default" ? "text.secondary" : `${tag.color}.main`,
          },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    />
  );
}
