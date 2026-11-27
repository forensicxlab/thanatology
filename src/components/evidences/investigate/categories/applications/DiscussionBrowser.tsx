import * as React from "react";
import {
  DataGridPro,
  GridColDef,
  GridFilterModel,
  GridSortModel,
  GridPaginationModel,
  GridRenderCellParams,
} from "@mui/x-data-grid-pro";
import {
  Box,
  Chip,
  Divider,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  Pagination,
  Stack,
  TextField,
  Tooltip,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutlineOutlined";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import SearchIcon from "@mui/icons-material/Search";
import TableRowsIcon from "@mui/icons-material/TableRows";

import type {
  DiscussionConversationRow,
  DiscussionMessageRow,
} from "../../../../../dbutils/types";
import BubbleThread from "./discussions/BubbleThread";
import MessageInspector from "./discussions/MessageInspector";
import MessageStatus from "./discussions/MessageStatus";
import { presentDiscussionMessage, recordedTimestamp, type DiscussionMessageView } from "../../../../../dbutils/discussionModel";
import { DISCUSSION_PAGE_SIZES } from "../../../../../dbutils/discussionQuery";
import {
  type ViewScope,
} from "../../../../../store/viewStateStore";
import {
  EMPTY_FILTER_MODEL,
  FilteredChip,
  isFilterModelActive,
  usePersistentColumns,
} from "../common/persistentGrid";

export type DiscussionViewMode = "bubbles" | "table";

interface DiscussionBrowserProps {
  conversations: DiscussionConversationRow[];
  messages: DiscussionMessageRow[];
  selectedConversationId: string | null;
  messageRowCount: number;
  conversationsLoading?: boolean;
  messagesLoading?: boolean;
  paginationModel: GridPaginationModel;
  searchValue: string;
  filterModel: GridFilterModel;
  sortModel: GridSortModel;
  onFilterModelChange: (model: GridFilterModel) => void;
  onSortModelChange: (model: GridSortModel) => void;
  onSearchChange: (value: string) => void;
  onPaginationModelChange: (model: GridPaginationModel) => void;
  onSelectConversation: (conversationId: string) => void;
  onRefresh: () => void;
  /** Controlled view mode; uncontrolled (bubbles first) when omitted. */
  viewMode?: DiscussionViewMode;
  onViewModeChange?: (mode: DiscussionViewMode) => void;
  /** Remembers the messages table's filters, sort and column layout. */
  persistence?: { scope: ViewScope; layoutId: string };
}

function displayTimestamp(value: number | null | undefined) {
  return <span>{value == null ? "-" : recordedTimestamp({ unix_ms: value }) ?? "Unrecognized timestamp"}</span>;
}

export default function DiscussionBrowser({
  conversations,
  messages,
  selectedConversationId,
  messageRowCount,
  conversationsLoading = false,
  messagesLoading = false,
  paginationModel,
  searchValue,
  filterModel: tableFilterModel,
  sortModel: tableSortModel,
  onFilterModelChange,
  onSortModelChange,
  onSearchChange,
  onPaginationModelChange,
  onSelectConversation,
  onRefresh,
  viewMode: controlledViewMode,
  onViewModeChange,
  persistence,
}: DiscussionBrowserProps) {
  const [localViewMode, setLocalViewMode] = React.useState<DiscussionViewMode>("bubbles");
  const viewMode = controlledViewMode ?? localViewMode;
  const setViewMode = onViewModeChange ?? setLocalViewMode;
  const layout = usePersistentColumns(persistence?.layoutId ?? "discussions.messages");
  const messageViews = React.useMemo(() => messages.map(presentDiscussionMessage), [messages]);
  const filtered = searchValue.trim() !== "" || isFilterModelActive(tableFilterModel);
  const [selectedMessageId, setSelectedMessageId] = React.useState<
    number | null
  >(null);

  const baseColumns = React.useMemo<GridColDef<DiscussionMessageView>[]>(
    () => [
      {
        field: "timestamp_ms",
        headerName: "Timestamp (UTC)",
        minWidth: 210,
        type: "dateTime",
        valueGetter: (_value, row) => row.timestamp_ms == null ? null : new Date(row.timestamp_ms),
        renderCell: (params: GridRenderCellParams<DiscussionMessageView>) =>
          displayTimestamp(params.row.timestamp_ms),
      },
      {
        field: "direction",
        headerName: "Direction",
        minWidth: 120,
        renderCell: (params) => (
          <Chip
            size="small"
            variant="outlined"
            label={params.value ?? "unknown"}
            color={params.value === "outgoing" ? "primary" : "default"}
          />
        ),
      },
      {
        field: "sender",
        headerName: "Sender",
        flex: 0.8,
        minWidth: 180,
        valueGetter: (_value, row) => row.sender ?? row.sender_jid ?? "-",
      },
      {
        field: "text",
        headerName: "Message",
        flex: 1.5,
        minWidth: 280,
        renderCell: (params) => (
          <Typography
            variant="body2"
            sx={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {params.value || params.row.type_family || "-"}
          </Typography>
        ),
      },
      {
        field: "receipt_status", headerName: "Receipt / local state", minWidth: 200,
        type: "singleSelect",
        valueOptions: ["Read", "Delivered", "No delivery confirmation", "Receipt unknown", "Read locally", "Unread locally", "Read state unknown", "State unknown", "System event"],
        renderCell: (params) => <MessageStatus receipt={params.row.presentation.receipt} />,
      },
      {
        field: "type_family",
        headerName: "Type",
        minWidth: 150,
        renderCell: (params) => (
          <Chip size="small" variant="outlined" label={params.value ?? "-"} />
        ),
      },
      {
        field: "media_path",
        headerName: "Media",
        filterable: false,
        sortable: false,
        minWidth: 90,
        renderCell: (params) =>
          params.row.attachments.length > 0 ? (
            <Tooltip
              title={params.row.attachments
                .map((attachment) => attachment.file_name ?? attachment.local_path)
                .filter(Boolean)
                .join(", ")}
            >
              <Stack direction="row" sx={{ alignItems: "center", gap: 0.5 }}>
                <AttachFileIcon fontSize="small" />
                <span>{params.row.attachments.length}</span>
              </Stack>
            </Tooltip>
          ) : (
            <span>-</span>
          ),
      },
      {
        field: "inspect", headerName: "", width: 48, sortable: false, filterable: false, disableColumnMenu: true,
        renderCell: (params) => <IconButton size="small" aria-label="Inspect record" onClick={() => setSelectedMessageId(params.row.id)}><InfoOutlinedIcon fontSize="small" /></IconButton>,
      },
    ],
    [],
  );
  const columns = React.useMemo(
    () => layout.applyLayout(baseColumns),
    [baseColumns, layout.applyLayout],
  );

  const selectedConversation = conversations.find(
    (conversation) => conversation.id === selectedConversationId,
  );
  const totalBubblePages = Math.max(
    1,
    Math.ceil(messageRowCount / paginationModel.pageSize),
  );

  React.useEffect(() => {
    setSelectedMessageId(null);
  }, [selectedConversationId, paginationModel.page, viewMode]);

  return (
    <Box
      sx={{
        flex: 1,
        minHeight: 0,
        display: "grid",
        gridTemplateColumns: { xs: "1fr", lg: "340px minmax(0, 1fr)" },
        gridTemplateRows: { xs: "280px minmax(0, 1fr)", lg: "1fr" },
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Box
        sx={{
          minHeight: 0,
          overflow: "auto",
          borderRight: { lg: 1 },
          borderBottom: { xs: 1, lg: 0 },
          borderColor: "divider",
        }}
      >
        <Stack
          direction="row"
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
            px: 1.5,
            py: 1,
          }}
        >
          <Typography variant="subtitle2">
            Discussions ({conversations.length})
          </Typography>
          <Tooltip title="Refresh">
            <IconButton size="small" onClick={onRefresh}>
              <RefreshIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
        <Divider />
        <List dense disablePadding aria-busy={conversationsLoading}>
          {conversations.map((conversation) => (
            <ListItemButton
              key={conversation.id}
              selected={conversation.id === selectedConversationId}
              onClick={() => onSelectConversation(conversation.id)}
              sx={{
                alignItems: "flex-start",
                py: 1,
                // Correspondents are never hidden by the time scope — a quiet
                // contact is still evidence the relationship exists — but ones
                // with nothing in the window are de-emphasised.
                opacity: conversation.in_window_count + (conversation.in_window_event_count ?? 0) === 0 ? 0.45 : 1,
              }}
            >
              <Box sx={{ minWidth: 0, width: "100%" }}>
                <Stack
                  direction="row"
                  sx={{ alignItems: "center", justifyContent: "space-between" }}
                >
                  <Typography
                    variant="body2"
                    sx={{
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      pr: 1,
                    }}
                  >
                    {conversation.title || conversation.chat_jid || "Unknown"}
                  </Typography>
                  <Typography variant="caption" sx={{ color: "text.secondary" }}>
                    {conversation.in_window_count !== conversation.message_count
                      ? `${conversation.in_window_count} of ${conversation.message_count}`
                      : conversation.message_count}
                  </Typography>
                </Stack>
                <Typography
                  variant="caption"
                  sx={{
                    display: "block",
                    color: "text.secondary",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {conversation.subtitle || conversation.source_path || "-"}
                </Typography>
                <Stack
                  direction="row"
                  sx={{ gap: 0.5, mt: 0.5, flexWrap: "wrap" }}
                >
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`in ${conversation.incoming_count}`}
                  />
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`out ${conversation.outgoing_count}`}
                  />
                  {(conversation.event_count ?? 0) > 0 && <Chip size="small" variant="outlined" label={`${conversation.event_count} event${conversation.event_count === 1 ? "" : "s"}`} />}
                  {conversation.media_count > 0 ? (
                    <Chip
                      size="small"
                      variant="outlined"
                      icon={<AttachFileIcon />}
                      label={conversation.media_count}
                    />
                  ) : null}
                </Stack>
              </Box>
            </ListItemButton>
          ))}
        </List>
      </Box>

      <Box
        sx={{
          minHeight: 0,
          width: "100%",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <Stack
          direction={{ xs: "column", md: "row" }}
          sx={{
            gap: 1,
            alignItems: { xs: "stretch", md: "center" },
            justifyContent: "space-between",
            px: 1.5,
            py: 1,
            flexShrink: 0,
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" noWrap>
              {selectedConversation?.title ||
                selectedConversation?.chat_jid ||
                "No discussion selected"}
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              {selectedConversation?.last_timestamp_ms
                ? displayTimestamp(selectedConversation.last_timestamp_ms)
                : null}
            </Typography>
          </Box>
          <Stack
            direction="row"
            sx={{
              gap: 1,
              alignItems: "center",
              width: { xs: "100%", md: "auto" },
            }}
          >
            <FilteredChip
              active={filtered}
              onClear={() => {
                onSearchChange("");
                onFilterModelChange(EMPTY_FILTER_MODEL);
              }}
            />
            <TextField
              size="small"
              value={searchValue}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search messages"
              sx={{ width: { xs: "100%", md: 320 } }}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                },
              }}
            />
            <ToggleButtonGroup
              exclusive
              size="small"
              value={viewMode}
              onChange={(_, value) => {
                if (value) setViewMode(value);
              }}
            >
              <ToggleButton value="bubbles" aria-label="Bubble view">
                <ChatBubbleOutlineIcon fontSize="small" />
              </ToggleButton>
              <ToggleButton value="table" aria-label="Table view">
                <TableRowsIcon fontSize="small" />
              </ToggleButton>
            </ToggleButtonGroup>
          </Stack>
        </Stack>
        {selectedConversation && <Typography variant="caption" sx={{ px: 1.5, pb: 0.5, color: "text.secondary" }}>
          {selectedConversation.message_count} messages · {selectedConversation.event_count ?? 0} conversation event{selectedConversation.event_count === 1 ? "" : "s"}
        </Typography>}
        <Divider />
        {viewMode === "bubbles" ? (
          <>
            <BubbleThread
              messages={messageViews}
              loading={messagesLoading}
              selectedMessageId={selectedMessageId}
              onSelectMessage={(message) => setSelectedMessageId(message.id)}
            />
            <Stack
              direction="row"
              sx={{
                alignItems: "center",
                justifyContent: "space-between",
                gap: 1,
                px: 1.5,
                py: 0.75,
                borderTop: 1,
                borderColor: "divider",
                flexShrink: 0,
              }}
            >
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                {messageRowCount} items
              </Typography>
              <Pagination
                count={totalBubblePages}
                page={paginationModel.page + 1}
                onChange={(_, page) =>
                  onPaginationModelChange({
                    ...paginationModel,
                    page: page - 1,
                  })
                }
                size="small"
                shape="rounded"
              />
            </Stack>
          </>
        ) : (
          <Box sx={{ flex: 1, minHeight: 0 }}>
            <DataGridPro
              key={layout.key}
              {...layout.gridProps}
              slots={layout.slots}
              slotProps={layout.slotProps}
              filterModel={tableFilterModel}
              onFilterModelChange={onFilterModelChange}
              sortModel={tableSortModel}
              onSortModelChange={onSortModelChange}
              rows={messageViews}
              filterMode="server"
              sortingMode="server"
              onRowDoubleClick={(params) => setSelectedMessageId(params.row.id)}
              columns={columns}
              loading={messagesLoading}
              rowCount={messageRowCount}
              pagination
              paginationMode="server"
              paginationModel={paginationModel}
              onPaginationModelChange={onPaginationModelChange}
              pageSizeOptions={DISCUSSION_PAGE_SIZES}
              density="compact"
              showToolbar
              disableRowSelectionOnClick

            />
          </Box>
        )}
      </Box>
      <MessageInspector message={messageViews.find(message => message.id === selectedMessageId) ?? null} onClose={() => setSelectedMessageId(null)} />
    </Box>
  );
}
