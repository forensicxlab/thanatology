import * as React from "react";
import {
  DataGridPro,
  GridActionsCellItem,
  type GridColDef,
  type GridRenderCellParams,
} from "@mui/x-data-grid-pro";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlineOutlined";
import FolderOpenOutlinedIcon from "@mui/icons-material/FolderOpenOutlined";
import LocalOfferOutlinedIcon from "@mui/icons-material/LocalOfferOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import VisibilityIcon from "@mui/icons-material/Visibility";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import {
  countAnnotatedItems,
  deleteTag,
  listAnnotatedItems,
  listTagSummaries,
} from "../../../../../dbutils/annotations";
import type {
  AnnotatedItemRow,
  AnnotationTarget,
  InvestigationTagSummary,
} from "../../../../../dbutils/types";
import AnnotationDialog from "../../../annotations/AnnotationDialog";
import { formatAnnotationTime } from "../../../annotations/AnnotationPanel";
import TagChip from "../../../annotations/TagChip";
import TagChips from "../../../annotations/TagChips";
import { usePersistedViewState } from "../../../../../store/viewStateStore";
import { FilteredBar, usePersistentDataGrid } from "../common/persistentGrid";

const DEFAULT_VISIBILITY = { file_size: false, sig_mime: false };
const DEFAULT_SORT = [{ field: "created_at", sort: "desc" as const }];

function sanitizeTagId(stored: unknown): number | null | undefined {
  return stored === null || (typeof stored === "number" && Number.isInteger(stored))
    ? (stored as number | null)
    : undefined;
}

interface TaggedItemsProps {
  evidenceId: number;
  partitionId: number;
  onRevealFile?: (fileId: number) => void;
}

const RESOLUTION_CHIPS: Record<
  AnnotatedItemRow["resolution"],
  { label: string; color: "success" | "info" | "error"; help: string }
> = {
  resolved: {
    label: "Indexed",
    color: "success",
    help: "Present in the current evidence database.",
  },
  relocated: {
    label: "Re-matched",
    color: "info",
    help: "Found again after re-processing: same path and filesystem id for files, identical parser output for artefacts.",
  },
  unresolved: {
    // The glass theme only tints success/error chips; a missing item must stand out.
    label: "Not found",
    color: "error",
    help: "Absent from the current evidence database (re-processed differently or not indexed). The record captured when it was annotated is kept.",
  },
};

async function openInFileViewer(
  evidenceId: number,
  partitionId: number,
  row: AnnotatedItemRow,
): Promise<void> {
  if (row.file_id == null || row.file_identifier == null || row.file_path == null) {
    throw new Error("The file is not available in the current evidence database.");
  }
  const payload = {
    evidenceId,
    partitionId,
    Identifier: row.file_identifier,
    fileId: row.file_id,
    fileSize: row.file_size ?? 0,
    path: row.file_path,
  };
  localStorage.setItem("pending_fileviewer_payload", JSON.stringify(payload));
  try {
    await invoke("new_fileviewer");
  } finally {
    await emitTo("fileviewer", "message", payload);
  }
}

function targetOf(evidenceId: number, row: AnnotatedItemRow): AnnotationTarget {
  return {
    itemKind: row.item_kind,
    evidenceId,
    partitionId: row.partition_id,
    itemRef: row.current_ref ?? row.item_ref,
    locator: row.locator,
    label: row.label,
    snapshot: row.snapshot,
  };
}

/** Every tagged or commented file and parsed artefact of the partition, by tag. */
export default function TaggedItems({ evidenceId, partitionId, onRevealFile }: TaggedItemsProps) {
  const [tags, setTags] = React.useState<InvestigationTagSummary[]>([]);
  const [annotatedCount, setAnnotatedCount] = React.useState(0);
  const grid = usePersistentDataGrid({
    evidenceId,
    partitionId,
    viewId: "tags",
    defaultVisibility: DEFAULT_VISIBILITY,
    defaultSort: DEFAULT_SORT,
  });
  const [selectedTagId, setSelectedTagId] = usePersistedViewState<number | null>(
    grid.scope,
    "selectedTagId",
    null,
    sanitizeTagId,
  );
  const [rows, setRows] = React.useState<AnnotatedItemRow[]>([]);
  const [truncated, setTruncated] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [annotationTarget, setAnnotationTarget] = React.useState<AnnotationTarget | null>(null);
  const [tagToDelete, setTagToDelete] = React.useState<InvestigationTagSummary | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const loadSequence = React.useRef(0);

  const reload = React.useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    try {
      const [summaries, count] = await Promise.all([
        listTagSummaries(evidenceId, partitionId),
        countAnnotatedItems(evidenceId, partitionId),
      ]);
      const tagId =
        selectedTagId != null && summaries.some((tag) => tag.id === selectedTagId)
          ? selectedTagId
          : null;
      const listing = await listAnnotatedItems(evidenceId, partitionId, tagId);
      if (sequence !== loadSequence.current) return;
      setTags(summaries);
      setAnnotatedCount(count);
      if (tagId !== selectedTagId) setSelectedTagId(tagId);
      setRows(listing.rows);
      setTruncated(listing.truncated);
      setError(null);
    } catch (cause) {
      if (sequence === loadSequence.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [evidenceId, partitionId, selectedTagId]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  const confirmDeleteTag = async () => {
    if (!tagToDelete) return;
    setDeleting(true);
    try {
      await deleteTag(evidenceId, tagToDelete.id);
      setTagToDelete(null);
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDeleting(false);
    }
  };

  const baseColumns = React.useMemo<GridColDef<AnnotatedItemRow>[]>(
    () => [
      {
        field: "item_kind",
        headerName: "Kind",
        width: 105,
        renderCell: ({ row }) => (
          <Chip
            size="small"
            variant="outlined"
            label={row.item_kind === "file" ? "File" : "Artefact"}
          />
        ),
      },
      {
        field: "label",
        headerName: "Item",
        flex: 1.4,
        minWidth: 260,
        renderCell: ({ row }: GridRenderCellParams<AnnotatedItemRow>) => (
          <Tooltip
            title={
              row.item_kind === "artifact" && row.artifact_parser
                ? `${row.label} — ${row.artifact_parser} · ${row.artifact_kind ?? ""}`
                : row.label
            }
            placement="bottom-start"
          >
            <span>{row.label}</span>
          </Tooltip>
        ),
      },
      {
        field: "tags",
        headerName: "Tags",
        width: 220,
        sortable: false,
        valueGetter: (_value, row) => row.tags.map((tag) => tag.name).join(", "),
        renderCell: ({ row }: GridRenderCellParams<AnnotatedItemRow>) => (
          <TagChips tags={row.tags} max={3} />
        ),
      },
      {
        field: "latest_comment",
        headerName: "Comments",
        flex: 1,
        minWidth: 220,
        renderCell: ({ row }: GridRenderCellParams<AnnotatedItemRow>) =>
          row.comment_count > 0 ? (
            <Tooltip
              title={`${row.latest_comment ?? ""} (${formatAnnotationTime(row.latest_comment_at)})`}
              placement="bottom-start"
            >
              <span>
                <strong>{row.comment_count}</strong> · {row.latest_comment}
              </span>
            </Tooltip>
          ) : (
            <Typography variant="body2" component="span" sx={{ color: "text.secondary" }}>
              —
            </Typography>
          ),
      },
      {
        field: "file_path",
        headerName: "Source file",
        flex: 1,
        minWidth: 200,
        valueGetter: (_value, row) => (row.item_kind === "artifact" ? row.file_path : null),
      },
      {
        field: "file_size",
        headerName: "Size (B)",
        type: "number",
        width: 110,
      },
      {
        field: "sig_mime",
        headerName: "MIME",
        width: 150,
      },
      {
        field: "created_at",
        headerName: "Annotated (UTC)",
        width: 190,
        valueFormatter: (value: string) => formatAnnotationTime(value),
      },
      {
        field: "resolution",
        headerName: "Status",
        width: 120,
        renderCell: ({ row }: GridRenderCellParams<AnnotatedItemRow>) => {
          const chip = RESOLUTION_CHIPS[row.resolution];
          return (
            <Tooltip title={chip.help}>
              <Chip size="small" variant="outlined" color={chip.color} label={chip.label} />
            </Tooltip>
          );
        },
      },
      {
        field: "actions",
        type: "actions",
        headerName: "Actions",
        width: 120,
        getActions: ({ row }) => {
          const fileAvailable = row.file_id != null;
          return [
            <GridActionsCellItem
              key="open"
              icon={
                <Tooltip title={row.item_kind === "file" ? "Open in File Viewer" : "Open source file"}>
                  <VisibilityIcon fontSize="small" />
                </Tooltip>
              }
              label="Open"
              disabled={!fileAvailable}
              onClick={() =>
                void openInFileViewer(evidenceId, partitionId, row).catch((cause) =>
                  setError(cause instanceof Error ? cause.message : String(cause)),
                )
              }
            />,
            <GridActionsCellItem
              key="reveal"
              icon={
                <Tooltip title="Reveal in Files">
                  <FolderOpenOutlinedIcon fontSize="small" />
                </Tooltip>
              }
              label="Reveal in Files"
              disabled={!fileAvailable || !onRevealFile}
              onClick={() => row.file_id != null && onRevealFile?.(row.file_id)}
            />,
            <GridActionsCellItem
              key="annotate"
              icon={
                <Tooltip title="Tags & comments">
                  <LocalOfferOutlinedIcon fontSize="small" />
                </Tooltip>
              }
              label="Tags & comments"
              onClick={() => setAnnotationTarget(targetOf(evidenceId, row))}
            />,
          ];
        },
      },
    ],
    [evidenceId, onRevealFile, partitionId],
  );
  const columns = React.useMemo(
    () => grid.layout.applyLayout(baseColumns),
    [baseColumns, grid.layout.applyLayout],
  );

  const selectedTag = tags.find((tag) => tag.id === selectedTagId) ?? null;

  return (
    <>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", lg: "260px minmax(0, 1fr)" },
          gridTemplateRows: { xs: "auto minmax(0, 1fr)", lg: "1fr" },
          gap: 2,
          minHeight: 0,
          height: "100%",
        }}
      >
        <Paper
          variant="outlined"
          sx={{ display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}
        >
          <Stack
            direction="row"
            sx={{ alignItems: "center", justifyContent: "space-between", px: 1.5, py: 1 }}
          >
            <Typography variant="subtitle2">Case tags</Typography>
            <Tooltip title="Refresh">
              <IconButton size="small" onClick={() => void reload()} aria-label="Refresh tags">
                <RefreshIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
          <Divider />
          <List dense sx={{ overflow: "auto", flexGrow: 1, minHeight: 0 }}>
            <ListItemButton
              selected={selectedTagId == null}
              onClick={() => setSelectedTagId(null)}
            >
              <ListItemText
                primary="All annotated items"
                secondary="Tagged or commented"
              />
              <Chip size="small" label={annotatedCount} />
            </ListItemButton>
            {tags.map((tag) => (
              <ListItemButton
                key={tag.id}
                selected={selectedTagId === tag.id}
                onClick={() => setSelectedTagId(tag.id)}
                sx={{ gap: 1, "&:hover .tag-delete": { visibility: "visible" } }}
              >
                <TagChip tag={tag} sx={{ maxWidth: 150 }} />
                <Box sx={{ flexGrow: 1 }} />
                <Typography variant="caption" sx={{ color: "text.secondary" }}>
                  {tag.item_count}
                </Typography>
                <Tooltip title="Delete tag from the case">
                  <IconButton
                    className="tag-delete"
                    size="small"
                    aria-label={`Delete tag ${tag.name}`}
                    sx={{ visibility: "hidden" }}
                    onClick={(event) => {
                      event.stopPropagation();
                      setTagToDelete(tag);
                    }}
                  >
                    <DeleteOutlineIcon sx={{ fontSize: 16 }} />
                  </IconButton>
                </Tooltip>
              </ListItemButton>
            ))}
          </List>
          {tags.length === 0 && !loading && (
            <Typography variant="body2" sx={{ color: "text.secondary", px: 1.5, pb: 1.5 }}>
              No tags in this case yet.
            </Typography>
          )}
        </Paper>

        <Paper
          variant="outlined"
          sx={{ display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden" }}
        >
          <Stack spacing={0.25} sx={{ px: 1.5, py: 1, flexShrink: 0 }}>
            <Typography variant="subtitle2">
              {selectedTag ? `Tagged “${selectedTag.name}”` : "All annotated items"}
            </Typography>
            <Typography variant="body2" sx={{ color: "text.secondary" }}>
              {rows.length.toLocaleString()} item{rows.length === 1 ? "" : "s"} in partition #
              {partitionId}. Tags are shared across this case; annotations survive
              re-processing and are re-matched to the indexed data.
            </Typography>
          </Stack>
          <Divider />
          {error && (
            <Alert severity="error" variant="outlined" sx={{ m: 1, flexShrink: 0 }} onClose={() => setError(null)}>
              {error}
            </Alert>
          )}
          {truncated && (
            <Alert severity="warning" variant="outlined" sx={{ m: 1, flexShrink: 0 }}>
              Only the 5,000 most recently annotated items are listed. Select a tag to narrow the list.
            </Alert>
          )}
          <Box sx={{ flexGrow: 1, minHeight: 0, p: 1, display: "flex", flexDirection: "column" }}>
            <FilteredBar active={grid.filtered} onClear={grid.clearFilters} />
            <DataGridPro
              key={grid.layout.key}
              {...grid.gridProps}
              rows={rows}
              columns={columns}
              loading={loading}
              density="compact"
              showToolbar
              disableRowSelectionOnClick
              localeText={{
                noRowsLabel:
                  "No tagged or commented items yet. Use the tag action in Files, the File Viewer or parsed objects.",
              }}
              style={{ flex: 1, minHeight: 0 }}
            />
          </Box>
        </Paper>
      </Box>

      <AnnotationDialog
        target={annotationTarget}
        onClose={() => {
          setAnnotationTarget(null);
          void reload();
        }}
      />

      <Dialog open={tagToDelete != null} onClose={() => !deleting && setTagToDelete(null)}>
        <DialogTitle>Delete tag “{tagToDelete?.name}”?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            The tag is removed from every item in this case ({tagToDelete?.item_count ?? 0} in
            this partition). Comments are not affected. This cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTagToDelete(null)} disabled={deleting}>
            Cancel
          </Button>
          <Button color="error" variant="contained" onClick={() => void confirmDeleteTag()} disabled={deleting}>
            Delete tag
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
