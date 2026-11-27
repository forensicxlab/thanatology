import * as React from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  CircularProgress,
  IconButton,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlineOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import {
  addItemComment,
  addTagToItem,
  deleteItemComment,
  getItemAnnotations,
  listCaseTags,
  MAX_COMMENT_LENGTH,
  removeTagFromItem,
  updateItemComment,
} from "../../../dbutils/annotations";
import type {
  AnnotationComment,
  AnnotationTarget,
  InvestigationTag,
  ItemAnnotations,
} from "../../../dbutils/types";
import TagChip from "./TagChip";

dayjs.extend(utc);

export function formatAnnotationTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = dayjs.utc(iso);
  return parsed.isValid() ? parsed.format("YYYY-MM-DD HH:mm:ss [UTC]") : iso;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

const EMPTY: ItemAnnotations = { itemId: null, tags: [], comments: [] };

interface AnnotationPanelProps {
  target: AnnotationTarget;
  /** Called after every tag or comment change so callers can refresh. */
  onChanged?: () => void;
}

/** Tags and comment thread for one file or parsed artefact object. */
export default function AnnotationPanel({ target, onChanged }: AnnotationPanelProps) {
  const [annotations, setAnnotations] = React.useState<ItemAnnotations>(EMPTY);
  const [caseTags, setCaseTags] = React.useState<InvestigationTag[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [tagInput, setTagInput] = React.useState("");
  const [draft, setDraft] = React.useState("");
  const [editing, setEditing] = React.useState<{ id: number; body: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<number | null>(null);
  const targetRef = React.useRef(target);
  targetRef.current = target;
  const loadSequence = React.useRef(0);

  const targetKey = `${target.evidenceId}:${target.partitionId}:${target.itemKind}:${target.locator}`;

  /** Resolves to an error message, null on success, or undefined when superseded. */
  const reload = React.useCallback(async (): Promise<string | null | undefined> => {
    const sequence = ++loadSequence.current;
    try {
      const [next, tags] = await Promise.all([
        getItemAnnotations(targetRef.current),
        listCaseTags(targetRef.current.evidenceId),
      ]);
      if (sequence !== loadSequence.current) return undefined;
      setAnnotations(next);
      setCaseTags(tags);
      return null;
    } catch (cause) {
      return sequence === loadSequence.current ? errorMessage(cause) : undefined;
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    setLoading(true);
    setAnnotations(EMPTY);
    setError(null);
    setDraft("");
    setTagInput("");
    setEditing(null);
    setConfirmDeleteId(null);
    void reload().then((failure) => {
      if (failure) setError(failure);
    });
  }, [reload, targetKey]);

  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    let failure: string | null = null;
    try {
      await action();
    } catch (cause) {
      failure = errorMessage(cause);
    }
    // Reload either way: a failed step may still have changed the database.
    const reloadFailure = await reload();
    setError(failure ?? reloadFailure ?? null);
    setBusy(false);
    onChanged?.();
    return failure == null;
  };

  const assigned = new Set(annotations.tags.map((tag) => tag.id));
  const tagOptions = caseTags.filter((tag) => !assigned.has(tag.id)).map((tag) => tag.name);

  const addTag = (name: string | null) => {
    const trimmed = name?.trim();
    if (!trimmed) return;
    setTagInput("");
    void run(() => addTagToItem(targetRef.current, trimmed));
  };

  const removeTag = (tag: InvestigationTag) => {
    const itemId = annotations.itemId;
    if (itemId == null) return;
    void run(() => removeTagFromItem(itemId, tag.id));
  };

  const submitComment = async () => {
    if (!draft.trim()) return;
    if (await run(() => addItemComment(targetRef.current, draft))) setDraft("");
  };

  const saveEdit = async () => {
    if (!editing) return;
    const { id, body } = editing;
    if (await run(() => updateItemComment(id, body))) setEditing(null);
  };

  const removeComment = (comment: AnnotationComment) => {
    setConfirmDeleteId(null);
    void run(() => deleteItemComment(comment.item_id, comment.id));
  };

  const submitOnShortcut = (event: React.KeyboardEvent, submit: () => void) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <Stack spacing={1.5} sx={{ minWidth: 0 }}>
      {error && (
        <Alert severity="error" variant="outlined" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 0.75 }}>
          <Typography variant="overline" sx={{ color: "text.secondary", lineHeight: 1.5 }}>
            Tags
          </Typography>
          {(loading || busy) && <CircularProgress size={12} />}
        </Stack>
        <Stack direction="row" useFlexGap spacing={0.75} sx={{ flexWrap: "wrap", mb: 1 }}>
          {annotations.tags.length === 0 && !loading && (
            <Typography variant="body2" sx={{ color: "text.secondary" }}>
              No tags on this item.
            </Typography>
          )}
          {annotations.tags.map((tag) => (
            <TagChip
              key={tag.id}
              tag={tag}
              onDelete={busy ? undefined : () => removeTag(tag)}
            />
          ))}
        </Stack>
        <Autocomplete
          freeSolo
          size="small"
          options={tagOptions}
          value={null}
          inputValue={tagInput}
          onInputChange={(_event, value, reason) => {
            if (reason !== "reset") setTagInput(value);
          }}
          onChange={(_event, value) => addTag(typeof value === "string" ? value : null)}
          disabled={busy || loading}
          renderInput={(params) => (
            <TextField
              {...params}
              label="Add tag"
              placeholder="Choose a case tag or type a new one"
              helperText="Press Enter to apply. New names create a tag for this case."
            />
          )}
        />
      </Box>

      <Box>
        <Typography
          variant="overline"
          sx={{ color: "text.secondary", lineHeight: 1.5, display: "block", mb: 0.75 }}
        >
          Comments ({annotations.comments.length})
        </Typography>
        <Stack spacing={1}>
          {annotations.comments.map((comment) => (
            <Paper key={comment.id} variant="outlined" sx={{ p: 1, minWidth: 0 }}>
              {editing?.id === comment.id ? (
                <Stack spacing={1}>
                  <TextField
                    value={editing.body}
                    onChange={(event) => setEditing({ id: comment.id, body: event.target.value })}
                    onKeyDown={(event) => submitOnShortcut(event, () => void saveEdit())}
                    multiline
                    minRows={2}
                    size="small"
                    autoFocus
                    error={editing.body.length > MAX_COMMENT_LENGTH}
                    label="Edit comment"
                  />
                  <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}>
                    <Button size="small" onClick={() => setEditing(null)} disabled={busy}>
                      Cancel
                    </Button>
                    <Button
                      size="small"
                      variant="contained"
                      onClick={() => void saveEdit()}
                      disabled={busy || !editing.body.trim()}
                    >
                      Save
                    </Button>
                  </Stack>
                </Stack>
              ) : (
                <>
                  <Typography
                    variant="body2"
                    sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                  >
                    {comment.body}
                  </Typography>
                  <Stack
                    direction="row"
                    spacing={0.5}
                    sx={{ alignItems: "center", justifyContent: "space-between", mt: 0.5 }}
                  >
                    <Typography variant="caption" sx={{ color: "text.secondary" }}>
                      {formatAnnotationTime(comment.created_at)}
                      {comment.updated_at
                        ? ` · edited ${formatAnnotationTime(comment.updated_at)}`
                        : ""}
                    </Typography>
                    {confirmDeleteId === comment.id ? (
                      <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
                        <Typography variant="caption">Delete this comment?</Typography>
                        <Button size="small" onClick={() => setConfirmDeleteId(null)}>
                          Cancel
                        </Button>
                        <Button
                          size="small"
                          color="error"
                          onClick={() => removeComment(comment)}
                          disabled={busy}
                        >
                          Delete
                        </Button>
                      </Stack>
                    ) : (
                      <Stack direction="row">
                        <Tooltip title="Edit comment">
                          <span>
                            <IconButton
                              size="small"
                              aria-label="Edit comment"
                              disabled={busy}
                              onClick={() => setEditing({ id: comment.id, body: comment.body })}
                            >
                              <EditOutlinedIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                          </span>
                        </Tooltip>
                        <Tooltip title="Delete comment">
                          <span>
                            <IconButton
                              size="small"
                              aria-label="Delete comment"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(comment.id)}
                            >
                              <DeleteOutlineIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </Stack>
                    )}
                  </Stack>
                </>
              )}
            </Paper>
          ))}
          <TextField
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => submitOnShortcut(event, () => void submitComment())}
            multiline
            minRows={2}
            size="small"
            label="New comment"
            disabled={loading}
            error={draft.length > MAX_COMMENT_LENGTH}
            helperText={
              draft.length > MAX_COMMENT_LENGTH
                ? `Limited to ${MAX_COMMENT_LENGTH.toLocaleString()} characters.`
                : "Comments are timestamped in UTC. ⌘/Ctrl+Enter to add."
            }
          />
          <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
            <Button
              size="small"
              variant="contained"
              onClick={() => void submitComment()}
              disabled={busy || loading || !draft.trim() || draft.length > MAX_COMMENT_LENGTH}
            >
              Add comment
            </Button>
          </Box>
        </Stack>
      </Box>
    </Stack>
  );
}
