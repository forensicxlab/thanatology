import * as React from "react";
import * as ReactDOM from "react-dom";
import {
  DataGridPro,
  GridColDef,
  GridActionsCellItem,
  GridRenderCellParams,
  useGridApiRef,
  GridFilterModel,
  GridCellParams,
  type GridPaginationModel,
} from "@mui/x-data-grid-pro";
import VisibilityIcon from "@mui/icons-material/Visibility";
import LocalOfferOutlinedIcon from "@mui/icons-material/LocalOfferOutlined";
import { InfoOutlined } from "@mui/icons-material";
import {
  fileAnnotationTarget,
  fileLocator,
  getAnnotationBadges,
} from "../../../../../dbutils/annotations";
import type { AnnotationBadge, AnnotationTarget } from "../../../../../dbutils/types";
import AnnotationDialog from "../../../annotations/AnnotationDialog";
import TagChips from "../../../annotations/TagChips";
import UnixToISO8601UTC from "../../../common/UnixToUTC";
import { ensureFileSearchIndex, getFiles } from "../../../../../dbutils/sqlite";
import type { FileListingMode } from "../../../../../dbutils/sqlite";
import { File, FileQueryScope } from "../../../../../dbutils/types";
import { emitTo } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { TimelineFileFilter } from "../../../../../dbutils/sqlite";
import type { TimestampType } from "../../../../../dbutils/types";
import { useTimeFilter } from "../../../../../store/timeFilterStore";
import { Alert, Button, Chip, CircularProgress, Tooltip } from "@mui/material";
import TimeFilterBanner from "../../TimeFilterBanner";
import { usePersistedViewState, type ViewScope } from "../../../../../store/viewStateStore";
import { sanitizeSortModel, usePersistentColumns } from "../common/persistentGrid";

interface FileDataGridProps {
  evidence_id: number;
  partition_id: number;
  onRowsLoaded?: (rows: File[]) => void;
  /** Called when an ordinary data cell is selected with one click. */
  onRowSelect?: (row: File) => void;
  /** Called when an ordinary data cell is activated with a double-click. */
  onRowActivate?: (row: File) => void;
  filterModel?: GridFilterModel;
  onFilterModelChange?: (m: GridFilterModel) => void;
  timelineFilter?: TimelineFileFilter | null;
  onClearTimelineFilter?: () => void;
  scope?: FileQueryScope;
  listingMode?: FileListingMode;
  /** Remembered filters are active; used to explain an empty single-file scope. */
  filtersActive?: boolean;
  onClearFilters?: () => void;
  /**
   * true (default): autoPageSize + height:100% mode — requires a parent with a concrete pixel height (e.g. FilesExplorer).
   * false: fixed pageSizeOptions + natural height mode — safe inside scroll containers (e.g. Timeliner).
   */
  autoSize?: boolean;
}

const pageSizeDefault = 20;

/** Timestamps and ownership are one click away in the Columns panel. */
const FILES_DEFAULT_VISIBILITY = {
  permissions: false,
  group: false,
  owner: false,
  created: false,
  modified: false,
  accessed: false,
};

const AUTOSIZED_FIELDS = [
  "sig_mime",
  "permissions",
  "group",
  "owner",
  "created",
  "modified",
  "accessed",
  "size",
  "actions",
];

/** The page belongs to the folder or file it was taken in. */
type StoredPage = GridPaginationModel & { scopeKey: string };

function sanitizeStoredPage(stored: unknown): StoredPage | undefined {
  const value = stored as StoredPage | null;
  return value &&
    typeof value.scopeKey === "string" &&
    Number.isInteger(value.page) &&
    value.page >= 0 &&
    Number.isInteger(value.pageSize) &&
    value.pageSize > 0
    ? value
    : undefined;
}

const FileDataGrid: React.FC<FileDataGridProps> = ({
  evidence_id,
  partition_id,
  onRowsLoaded,
  onRowSelect,
  onRowActivate,
  filterModel,
  onFilterModelChange,
  timelineFilter,
  onClearTimelineFilter,
  scope,
  listingMode,
  filtersActive = false,
  onClearFilters,
  autoSize = true,
}) => {
  const onRowsLoadedRef = React.useRef(onRowsLoaded);
  const requestSequence = React.useRef(0);
  React.useLayoutEffect(() => {
    onRowsLoadedRef.current = onRowsLoaded;
  });
  const apiRef = useGridApiRef();

  // An explicit timelineFilter (e.g. drilled in from the timeline) wins;
  // otherwise inherit the global investigation time scope.
  const { start: gStart, end: gEnd, fileTimeField } = useTimeFilter();
  const effectiveTimelineFilter = React.useMemo<TimelineFileFilter | null>(() => {
    if (timelineFilter) return timelineFilter;
    if (gStart == null && gEnd == null) return null;
    const types: TimestampType[] =
      fileTimeField === "any"
        ? ["created", "modified", "accessed"]
        : [fileTimeField as TimestampType];
    return { start: gStart, end: gEnd, types };
  }, [timelineFilter, gStart, gEnd, fileTimeField]);

  const viewScope = React.useMemo<ViewScope>(
    () => ({ evidenceId: evidence_id, partitionId: partition_id, viewId: "files" }),
    [evidence_id, partition_id],
  );
  const columnLayout = usePersistentColumns("files", FILES_DEFAULT_VISIBILITY);
  const columnLayoutRef = React.useRef(columnLayout);
  columnLayoutRef.current = columnLayout;
  const [sortModel, setSortModel] = usePersistedViewState(
    viewScope,
    "sortModel",
    [],
    sanitizeSortModel,
  );

  const [rows, setRows] = React.useState<File[]>([]);
  const [rowCount, setRowCount] = React.useState(0);
  const [hasLoaded, setHasLoaded] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [isBuildingIndex, setIsBuildingIndex] = React.useState(false);
  const [indexError, setIndexError] = React.useState<string | null>(null);
  // Page changes keep the same filters; reuse their count instead of
  // re-counting the whole result set.
  const countCache = React.useRef<{ key: string; count: number } | null>(null);
  const [badges, setBadges] = React.useState<Map<string, AnnotationBadge>>(new Map());
  const [annotationTarget, setAnnotationTarget] = React.useState<AnnotationTarget | null>(null);
  const badgeSequence = React.useRef(0);

  const refreshBadges = React.useCallback(
    async (pageRows: File[]) => {
      const sequence = ++badgeSequence.current;
      try {
        const next = await getAnnotationBadges(
          evidence_id,
          partition_id,
          "file",
          pageRows.map((row) => fileLocator(row.identifier, row.absolute_path)),
        );
        if (badgeSequence.current === sequence) setBadges(next);
      } catch (cause) {
        // Annotation badges are informative only; the listing stays usable.
        console.warn("Failed to load file tags", cause);
      }
    },
    [evidence_id, partition_id],
  );
  const scopeKey = JSON.stringify(scope ?? { kind: "root" });
  const [storedPage, setStoredPage] = usePersistedViewState<StoredPage>(
    viewScope,
    "pagination",
    { scopeKey, page: 0, pageSize: pageSizeDefault },
    sanitizeStoredPage,
  );
  const paginationModel = React.useMemo<GridPaginationModel>(
    () =>
      storedPage.scopeKey === scopeKey
        ? { page: storedPage.page, pageSize: storedPage.pageSize }
        : { page: 0, pageSize: storedPage.pageSize },
    [scopeKey, storedPage],
  );
  // A page-size change (autoPageSize follows the window) keeps the first row.
  const setPaginationModel = React.useCallback(
    (model: GridPaginationModel) => {
      setStoredPage((previous) => {
        const current =
          previous.scopeKey === scopeKey ? previous : { ...previous, page: 0 };
        const next =
          model.pageSize !== current.pageSize && model.page === current.page
            ? {
                page: Math.floor((current.page * current.pageSize) / model.pageSize),
                pageSize: model.pageSize,
              }
            : model;
        return { scopeKey, page: next.page, pageSize: next.pageSize };
      });
    },
    [scopeKey, setStoredPage],
  );

  const baseColumns = React.useMemo<GridColDef[]>(
    () => [
      {
        field: "identifier",
        headerName: "File Identifier",
        flex: 1,
        minWidth: 150,
      },
      {
        field: "sig_mime",
        headerName: "MIME",
        minWidth: 140,
        renderCell: (params: GridRenderCellParams) => (
          <Chip
            label={params.value ?? "unknown"}
            size="small"
            color="primary"
            variant="outlined"
          />
        ),
      },
      { field: "permissions", headerName: "Permissions", minWidth: 120 },
      { field: "group", headerName: "Group", minWidth: 100 },
      { field: "owner", headerName: "Owner", minWidth: 100 },
      {
        field: "created",
        headerName: "Created",
        minWidth: 170,
        renderCell: (p: GridRenderCellParams) =>
          p.value ? (
            <UnixToISO8601UTC timestamp={p.value} />
          ) : (
            <div style={{ color: "orange" }}>None</div>
          ),
      },
      {
        field: "modified",
        headerName: "Modified",
        minWidth: 170,
        renderCell: (p: GridRenderCellParams) =>
          p.value ? (
            <UnixToISO8601UTC timestamp={p.value} />
          ) : (
            <div style={{ color: "orange" }}>None</div>
          ),
      },
      {
        field: "accessed",
        headerName: "Accessed",
        minWidth: 170,
        renderCell: (p: GridRenderCellParams) =>
          p.value ? (
            <UnixToISO8601UTC timestamp={p.value} />
          ) : (
            <div style={{ color: "orange" }}>None</div>
          ),
      },
      {
        field: "absolute_path",
        headerName: "File",
        flex: 1.5,
        minWidth: 200,
        renderCell: (p: GridRenderCellParams) => (
          <div>{p.value}</div>
        ),
      },
      { field: "size", headerName: "Size (B)", type: "number", minWidth: 110 },
      {
        field: "tags",
        headerName: "Tags",
        minWidth: 150,
        sortable: false,
        filterable: false,
        renderCell: ({ row }: GridRenderCellParams<File>) => {
          const badge = badges.get(fileLocator(row.identifier, row.absolute_path));
          return badge ? (
            <TagChips tags={badge.tags} commentCount={badge.commentCount} max={2} />
          ) : null;
        },
      },
      {
        field: "actions",
        type: "actions",
        headerName: "Action",
        getActions: ({ row }) => [
          <GridActionsCellItem
            key="annotate"
            icon={
              <Tooltip title="Tags & comments">
                <LocalOfferOutlinedIcon fontSize="small" />
              </Tooltip>
            }
            label="Tags & comments"
            onClick={() =>
              setAnnotationTarget(fileAnnotationTarget(evidence_id, partition_id, row))
            }
            showInMenu={false}
          />,
          <GridActionsCellItem
            key="view"
            icon={<VisibilityIcon />}
            label="View file"
            onClick={async () => {
              const payload = {
                evidenceId: evidence_id,
                Identifier: row.identifier,
                fileId: row.id,
                fileSize: row.size,
                partitionId: partition_id,
                path: row.absolute_path,
              };

              localStorage.setItem("pending_fileviewer_payload", JSON.stringify(payload));

              try {
                await invoke("new_fileviewer");
              } catch (error) {
                console.error("Error opening the file viewer:", error);
              } finally {
                await emitTo("fileviewer", "message", payload);
              }
            }}
            showInMenu={false}
          />,
          <Tooltip key="info" title={row.description} arrow>
            <InfoOutlined fontSize="small" sx={{ color: "text.secondary" }} />
          </Tooltip>,
        ],
      },
    ],
    [badges, evidence_id, partition_id],
  );
  const columns = React.useMemo(
    () => columnLayout.applyLayout(baseColumns),
    [baseColumns, columnLayout.applyLayout],
  );

  const fetchData = React.useCallback(async () => {
    const requestId = ++requestSequence.current;
    const { page, pageSize } = paginationModel;
    const offset = page * pageSize;

    setIsLoading(true);
    setError(null);
    try {
      // One-time index build for evidence processed before it existed. A
      // failure only costs speed: the queries stay correct without it.
      try {
        await ensureFileSearchIndex(evidence_id, () => {
          if (requestSequence.current === requestId) setIsBuildingIndex(true);
        });
        if (requestSequence.current === requestId) setIndexError(null);
      } catch (cause) {
        if (requestSequence.current === requestId) {
          setIndexError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (requestSequence.current === requestId) setIsBuildingIndex(false);
      }
      if (requestSequence.current !== requestId) return;

      const countKey = JSON.stringify([
        evidence_id,
        partition_id,
        filterModel?.items ?? [],
        filterModel?.logicOperator ?? null,
        filterModel?.quickFilterValues ?? [],
        filterModel?.quickFilterLogicOperator ?? null,
        effectiveTimelineFilter,
        scope ?? null,
        listingMode ?? null,
      ]);
      const knownRowCount =
        countCache.current?.key === countKey ? countCache.current.count : null;

      const { rows: newRows, rowCount: total } = await getFiles(
        evidence_id,
        partition_id,
        offset,
        pageSize,
        filterModel as any,
        effectiveTimelineFilter ?? undefined,
        scope,
        listingMode,
        { knownRowCount },
      );
      if (requestSequence.current !== requestId) return;
      countCache.current = { key: countKey, count: total };

      // A remembered page can lie beyond a result set that shrank.
      if (newRows.length === 0 && total > 0 && offset >= total) {
        setIsLoading(false);
        setPaginationModel({ page: Math.max(0, Math.ceil(total / pageSize) - 1), pageSize });
        return;
      }

      ReactDOM.flushSync(() => {
        setIsLoading(false);
        setHasLoaded(true);
        setRows(newRows);
        setRowCount(total);
      });

      onRowsLoadedRef.current?.(newRows);
      void refreshBadges(newRows);

      // Columns the investigator resized or hid keep their layout.
      const layout = columnLayoutRef.current;
      const autosizeFields = AUTOSIZED_FIELDS.filter(
        (field) =>
          layout.columnVisibilityModel[field] !== false &&
          !layout.userSizedFields.has(field),
      );
      if (autosizeFields.length > 0) {
        void layout.autosize(() =>
          apiRef.current?.autosizeColumns({
            columns: autosizeFields,
            includeHeaders: true,
            includeOutliers: true,
            disableColumnVirtualization: true,
          }),
        );
      }
    } catch (cause) {
      if (requestSequence.current !== requestId) return;
      setRows([]);
      setRowCount(0);
      setIsLoading(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [
    paginationModel,
    evidence_id,
    partition_id,
    apiRef,
    filterModel,
    effectiveTimelineFilter,
    scope,
    listingMode,
    refreshBadges,
    setPaginationModel,
  ]);

  React.useEffect(() => {
    void fetchData();
    return () => {
      requestSequence.current += 1;
    };
  }, [fetchData]);

  // A new time window restarts at the first page; a remount does not.
  const timeWindowKey = JSON.stringify(effectiveTimelineFilter);
  const previousTimeWindowKey = React.useRef(timeWindowKey);
  React.useEffect(() => {
    if (previousTimeWindowKey.current === timeWindowKey) return;
    previousTimeWindowKey.current = timeWindowKey;
    setPaginationModel({ page: 0, pageSize: paginationModel.pageSize });
  }, [timeWindowKey, paginationModel.pageSize, setPaginationModel]);

  const handleCellClick = React.useCallback(
    (params: GridCellParams) => {
      if (params.field === "actions") return;
      onRowSelect?.(params.row as File);
    },
    [onRowSelect],
  );

  const handleCellDoubleClick = React.useCallback(
    (params: GridCellParams) => {
      if (params.field === "actions") return;
      onRowActivate?.(params.row as File);
    },
    [onRowActivate],
  );

  return (
    <div style={{ width: "100%", ...(autoSize ? { height: "100%", display: "flex", flexDirection: "column" } : {}) }}>
      <TimeFilterBanner
        mode="source-file"
        noun="files"
        {...(timelineFilter
          ? {
              range: {
                start: timelineFilter.start ?? null,
                end: timelineFilter.end ?? null,
              },
              onClear: onClearTimelineFilter,
              timestampLabel:
                timelineFilter.types.length > 0
                  ? `backing-file ${timelineFilter.types.join(" or ")} time`
                  : "backing-file timestamp",
            }
          : {})}
        sx={{ px: 0, pt: 0, mb: 1, flexShrink: 0 }}
      />
      {isBuildingIndex && (
        <Alert
          severity="info"
          variant="outlined"
          icon={<CircularProgress size={18} />}
          sx={{ mb: 1, flexShrink: 0 }}
        >
          Building the file listing and search index for this evidence. This
          happens once and can take a minute on large images.
        </Alert>
      )}
      {indexError && !isBuildingIndex && (
        <Alert severity="warning" variant="outlined" sx={{ mb: 1, flexShrink: 0 }}>
          The file search index could not be built ({indexError}). Listing and
          search still work but may be slow.
        </Alert>
      )}
      {error && (
        <Alert severity="error" variant="outlined" sx={{ mb: 1, flexShrink: 0 }}>
          Failed to load files: {error}
        </Alert>
      )}
      {scope?.kind === "file" &&
        filtersActive &&
        hasLoaded &&
        !isLoading &&
        !error &&
        rowCount === 0 && (
          <Alert
            severity="warning"
            variant="outlined"
            sx={{ mb: 1, flexShrink: 0 }}
            action={
              onClearFilters ? (
                <Button color="inherit" size="small" onClick={onClearFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          >
            Active filters or search hide this file.
          </Alert>
        )}

      <DataGridPro
        key={columnLayout.key}
        apiRef={apiRef}
        rows={rows}
        columns={columns}
        loading={isLoading}
        rowCount={rowCount}
        {...columnLayout.gridProps}
        slots={columnLayout.slots}
        slotProps={columnLayout.slotProps}
        sortModel={sortModel}
        onSortModelChange={setSortModel}
        pagination
        paginationMode="server"
        filterMode="server"
        filterDebounceMs={300}
        paginationModel={paginationModel}
        onPaginationModelChange={setPaginationModel}
        {...(autoSize
          ? { autoPageSize: true, style: { flex: 1, minHeight: 0 } }
          : { pageSizeOptions: [10, 20, 50, 100] })}
        rowHeight={50}
        density="compact"
        showToolbar
        onCellClick={handleCellClick}
        onCellDoubleClick={handleCellDoubleClick}
        autosizeOnMount={false}
        filterModel={filterModel}
        onFilterModelChange={(m) => onFilterModelChange?.(m)}
      />
      <AnnotationDialog
        target={annotationTarget}
        onClose={() => setAnnotationTarget(null)}
        onChanged={() => void refreshBadges(rows)}
      />
    </div>
  );
};

export default FileDataGrid;
