import * as React from "react";
import type { GridFilterModel, GridSortModel } from "@mui/x-data-grid-pro";
import { discussionPagination } from "../../../../../../dbutils/discussionQuery";
import { listen } from "@tauri-apps/api/event";
import { Alert, Box, Button, CircularProgress, Typography } from "@mui/material";

import type {
  DiscussionConversationRow,
  DiscussionMessageRow,
} from "../../../../../../dbutils/types";
import DiscussionBrowser, { type DiscussionViewMode } from "../DiscussionBrowser";
import TimeFilterBanner from "../../../TimeFilterBanner";
import { useTimeFilter } from "../../../../../../store/timeFilterStore";
import { usePersistedViewState } from "../../../../../../store/viewStateStore";
import { EMPTY_FILTER_MODEL, sanitizeFilterModel, sanitizeSortModel, useGridViewIds, usePersistedPagination } from "../../common/persistentGrid";

const sanitizeText = (stored: unknown) => (typeof stored === "string" ? stored : undefined);
const sanitizeConversation = (stored: unknown): string | null | undefined =>
  stored === null || typeof stored === "string" ? (stored as string | null) : undefined;
const sanitizeViewMode = (stored: unknown): DiscussionViewMode | undefined =>
  stored === "bubbles" || stored === "table" ? stored : undefined;

interface ApplicationDiscussionsProps {
  evidenceId: number;
  partitionId: number;
  emptyLabel: string;
  getConversations: (
    evidenceId: number,
    partitionId: number,
  ) => Promise<DiscussionConversationRow[]>;
  getMessages: (params: {
    evidenceId: number;
    partitionId: number;
    conversationId: string;
    offset: number;
    limit: number;
    search?: string;
    filterModel?: GridFilterModel;
    sortModel?: GridSortModel;
  }) => Promise<{ rows: DiscussionMessageRow[]; rowCount: number }>;
}

const DEFAULT_PAGE_SIZE = 50;
const EMPTY_SORT_MODEL: GridSortModel = [];

export default function ApplicationDiscussions({
  evidenceId,
  partitionId,
  emptyLabel,
  getConversations,
  getMessages,
}: ApplicationDiscussionsProps) {
  const { start: tfStart, end: tfEnd } = useTimeFilter();
  const ids = useGridViewIds("discussions", "discussions");
  const viewScope = React.useMemo(
    () => ({ evidenceId, partitionId, viewId: ids.stateId }),
    [evidenceId, ids.stateId, partitionId],
  );
  const [conversations, setConversations] = React.useState<
    DiscussionConversationRow[]
  >([]);
  const [result, setResult] = React.useState<{ key: string; scope: string; rows: DiscussionMessageRow[]; rowCount: number }>({ key: "", scope: "", rows: [], rowCount: 0 });
  const [conversationError, setConversationError] = React.useState<string | null>(null);
  const [messageError, setMessageError] = React.useState<string | null>(null);
  const conversationRequest = React.useRef(0);
  const messageRequest = React.useRef(0);
  // The open conversation is remembered; it falls back to the first one when
  // it is no longer listed (e.g. outside a new time window).
  const [selectedConversationId, setSelectedConversationId] = usePersistedViewState<
    string | null
  >(viewScope, "conversation", null, sanitizeConversation);
  const [conversationLoading, setConversationLoading] = React.useState(false);
  const [messageLoading, setMessageLoading] = React.useState(false);
  const [searchValue, setSearchValue] = usePersistedViewState(viewScope, "search", "", sanitizeText);
  const [viewMode, setViewMode] = usePersistedViewState<DiscussionViewMode>(
    viewScope,
    "viewMode",
    "bubbles",
    sanitizeViewMode,
  );
  const [storedPagination, setPaginationModel] = usePersistedPagination(viewScope, {
    page: 0,
    pageSize: DEFAULT_PAGE_SIZE,
  });

  const paginationModel = React.useMemo(() => discussionPagination(storedPagination.page, storedPagination.pageSize), [storedPagination]);
  const [filterModel, setFilterModel] = usePersistedViewState(viewScope, "messagesFilterModel", EMPTY_FILTER_MODEL, sanitizeFilterModel);
  const [sortModel, setSortModel] = usePersistedViewState<GridSortModel>(viewScope, "messagesSortModel", [], sanitizeSortModel);
  const querySortModel = viewMode === "table" ? sortModel : EMPTY_SORT_MODEL;
  const dataScope = JSON.stringify([evidenceId, partitionId, selectedConversationId, searchValue, filterModel, querySortModel, tfStart, tfEnd]);
  const queryKey = JSON.stringify([dataScope, paginationModel.page, paginationModel.pageSize]);
  const messages = result.key === queryKey ? result.rows : [];
  const messageRowCount = result.scope === dataScope ? result.rowCount : 0;
  React.useEffect(() => {
    if (storedPagination.pageSize !== paginationModel.pageSize) setPaginationModel(paginationModel);
  }, [storedPagination.pageSize, paginationModel, setPaginationModel]);

  const loadConversations = React.useCallback(async () => {
    const request = ++conversationRequest.current;
    setConversationLoading(true);
    setConversationError(null);
    try {
      const rows = await getConversations(evidenceId, partitionId);
      if (request !== conversationRequest.current) return;
      setConversations(rows);
      setSelectedConversationId((current) => {
        if (current && rows.some((row) => row.id === current)) return current;
        return rows[0]?.id ?? null;
      });
    } catch (error) {
      if (request === conversationRequest.current) { setConversations([]); setConversationError(String(error)); }
    } finally {
      if (request === conversationRequest.current) setConversationLoading(false);
    }
  }, [evidenceId, getConversations, partitionId, setSelectedConversationId, tfStart, tfEnd]);

  React.useEffect(() => {
    void loadConversations();
    return () => { ++conversationRequest.current; };
  }, [loadConversations]);

  // Another conversation or search restarts paging; a remount keeps the page.
  const pagingScopeKey = dataScope;
  const previousPagingScopeKey = React.useRef(pagingScopeKey);
  React.useEffect(() => {
    if (previousPagingScopeKey.current === pagingScopeKey) return;
    previousPagingScopeKey.current = pagingScopeKey;
    setPaginationModel({ page: 0, pageSize: paginationModel.pageSize });
  }, [pagingScopeKey, paginationModel.pageSize, setPaginationModel]);

  const loadMessages = React.useCallback(async () => {
    const request = ++messageRequest.current;
    setMessageError(null);
    if (!selectedConversationId) {
      setResult({ key: queryKey, scope: dataScope, rows: [], rowCount: 0 });
      setMessageLoading(false);
      return;
    }
    setMessageLoading(true);
    try {
      const next = await getMessages({
        evidenceId, partitionId, conversationId: selectedConversationId,
        offset: paginationModel.page * paginationModel.pageSize,
        limit: paginationModel.pageSize, search: searchValue, filterModel, sortModel: querySortModel,
      });
      if (request !== messageRequest.current) return;
      setResult({ key: queryKey, scope: dataScope, ...next });
      if (next.rowCount > 0 && paginationModel.page * paginationModel.pageSize >= next.rowCount) {
        setPaginationModel({ page: Math.ceil(next.rowCount / paginationModel.pageSize) - 1, pageSize: paginationModel.pageSize });
      }
    } catch (error) {
      if (request === messageRequest.current) {
        setResult({ key: queryKey, scope: dataScope, rows: [], rowCount: 0 });
        setMessageError(String(error));
      }
    } finally {
      if (request === messageRequest.current) setMessageLoading(false);
    }
  }, [evidenceId, getMessages, paginationModel, partitionId, searchValue, selectedConversationId,
    filterModel, querySortModel, queryKey, dataScope, setPaginationModel]);

  React.useEffect(() => {
    void loadMessages();
    return () => { ++messageRequest.current; };
  }, [loadMessages]);

  React.useEffect(() => {
    const subscription = listen(`recovery_changed_${evidenceId}`, () => {
      void loadConversations();
      void loadMessages();
    });
    return () => { void subscription.then((off) => off()); };
  }, [evidenceId, loadConversations, loadMessages]);

  if (conversationLoading && conversations.length === 0) {
    return (
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <CircularProgress size={28} />
      </Box>
    );
  }

  if (!conversationLoading && conversations.length === 0) {
    return (
      <Box sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <TimeFilterBanner noun="messages" timestampLabel="message time" />
        <Box sx={{ p: 3 }}>
          {conversationError ? <Alert severity="error">{conversationError}</Alert> : <Typography color="text.secondary">{emptyLabel}</Typography>}
        </Box>
      </Box>
    );
  }

  const inWindowTotal = conversations.reduce(
    (sum, c) => sum + (c.in_window_count ?? 0),
    0,
  );
  const grandTotal = conversations.reduce((sum, c) => sum + (c.message_count ?? 0), 0);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <TimeFilterBanner
        noun="messages"
        timestampLabel="message time"
        shown={inWindowTotal}
        total={grandTotal}
      />
      {(conversationError || messageError) && <Alert severity="error" sx={{ mx: 1, mb: 1 }} action={messageError ?
        <Button size="small" onClick={() => { setFilterModel(EMPTY_FILTER_MODEL); setSortModel(EMPTY_SORT_MODEL); setSearchValue(""); }}>Clear query</Button> : undefined}>
        {conversationError ?? messageError}
      </Alert>}
      <DiscussionBrowser
        conversations={conversations}
        messages={messages}
        selectedConversationId={selectedConversationId}
        messageRowCount={messageRowCount}
        conversationsLoading={conversationLoading}
        messagesLoading={messageLoading}
        paginationModel={paginationModel}
        searchValue={searchValue}
        filterModel={filterModel}
        sortModel={sortModel}
        onFilterModelChange={setFilterModel}
        onSortModelChange={setSortModel}
        onSearchChange={setSearchValue}
        onPaginationModelChange={(model) => setPaginationModel(discussionPagination(model.page, model.pageSize))}
        onSelectConversation={setSelectedConversationId}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        persistence={{ scope: viewScope, layoutId: `${ids.layoutId}.messages` }}
        onRefresh={() => {
          void loadConversations();
          void loadMessages();
        }}
      />
    </Box>
  );
}
