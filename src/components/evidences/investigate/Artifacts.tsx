import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  DataGridPro,
  GridColDef,
  GridActionsCellItem,
  GridRowParams,
  GRID_DETAIL_PANEL_TOGGLE_FIELD,
  useGridApiRef,
  GridRenderCellParams,
} from "@mui/x-data-grid-pro";
import { Alert, Box, Tooltip, Typography, Paper, Stack, Chip } from "@mui/material";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import VisibilityIcon from "@mui/icons-material/Visibility";
import { emitTo } from "@tauri-apps/api/event";
import UnixToUTC from "../common/UnixToUTC";
import {
  fetchArtifactsByCategory,
  type InvestigationTimeScope,
} from "../../../dbutils/sqlite";
import * as ReactDOM from "react-dom";
import { ArtifactWithFile } from "../../../dbutils/types";
import { invoke } from "@tauri-apps/api/core";
import {
  useTimeFilter,
  useTimeFilterStore,
} from "../../../store/timeFilterStore";
import TimeFilterBanner from "./TimeFilterBanner";
import {
  FilteredBar,
  usePersistentDataGrid,
} from "./categories/common/persistentGrid";

/* ------------------------------------------------------------------ */
/* Utility                                                             */
/* ------------------------------------------------------------------ */
function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_VISIBILITY = {
  permissions: false,
  group: false,
  modified: false,
  accessed: false,
};
/** The tag column repeats the selected tag when the grid is scoped to one. */
const DEFAULT_VISIBILITY_TAGGED = { ...DEFAULT_VISIBILITY, tag: false };

const AUTOSIZE_COLS = [
  "identifier",
  "tag",
  "sig_mime",
  "artifact_name",
  "absolute_path",
  "size",
  "created",
  "modified",
  "accessed",
  "permissions",
  "group",
  "owner",
  "actions",
];

interface ArtifactsProps {
  evidence_id: number;
  partition_id: number;
  category: string;
  tag?: string;
  parser?: string;
}

/* ------------------------------------------------------------------ */
/* Detail-panel component                                              */
/* ------------------------------------------------------------------ */
function ArtifactDetailPanel({ row }: { row: ArtifactWithFile }) {
  /* Pretty-print JSON metadata when possible */
  let pretty = row.metadata;
  try {
    pretty = JSON.stringify(JSON.parse(row.metadata), null, 2);
  } catch {
    /* leave as-is if not JSON */
  }

  return (
    <Stack
      sx={{
        py: 2,
        height: "100%",
        boxSizing: "border-box",
        position: "sticky",
        left: 0,
        width: "calc(var(--DataGrid-rowWidth) - var(--DataGrid-hasScrollY) * var(--DataGrid-scrollbarSize))",
      }}
      direction="column"
    >
      <Paper sx={{ flex: 1, mx: "auto", width: "90%", p: 2, overflow: "auto" }}>
        <Typography variant="h6" gutterBottom>
          Metadata
        </Typography>
        <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>{pretty}</pre>
      </Paper>
    </Stack>
  );
}

/* ------------------------------------------------------------------ */
/* Main grid component                                                 */
/* ------------------------------------------------------------------ */
const Artifacts: React.FC<ArtifactsProps> = ({
  evidence_id,
  partition_id,
  category,
  tag,
  parser,
}) => {
  const apiRef = useGridApiRef();
  const { start, end, fileTimeField } = useTimeFilter();
  const scopeEvidenceId = useTimeFilterStore((state) => state.evidenceId);
  const scopePartitionId = useTimeFilterStore((state) => state.partitionId);
  const requestSequence = React.useRef(0);
  const timeScope = useMemo<InvestigationTimeScope | undefined>(
    () =>
      scopeEvidenceId === evidence_id && scopePartitionId === partition_id
        ? {
            evidenceId: evidence_id,
            partitionId: partition_id,
            startMs: start,
            endMs: end,
            fileTimeField,
          }
        : undefined,
    [
      scopeEvidenceId,
      scopePartitionId,
      evidence_id,
      partition_id,
      start,
      end,
      fileTimeField,
    ],
  );

  /* Keep a stable, empty array reference as rows prop (grid will be driven through `updateRows`) */
  const [rows, setRows] = useState<ArtifactWithFile[]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const grid = usePersistentDataGrid({
    evidenceId: evidence_id,
    partitionId: partition_id,
    viewId: `artifacts.${category}.${tag ?? "all"}${parser ? `.${parser}` : ""}`,
    layoutId: `artifacts.${category}`,
    defaultVisibility: tag ? DEFAULT_VISIBILITY_TAGGED : DEFAULT_VISIBILITY,
    defaultPagination: { page: 0, pageSize: 20 },
  });
  const { filterModel, paginationModel } = grid;
  const setPaginationModel = grid.gridProps.onPaginationModelChange!;
  const layoutRef = React.useRef(grid.layout);
  layoutRef.current = grid.layout;

  // Columns the investigator resized or hid keep their layout.
  const runAutosize = React.useCallback(() => {
    const layout = layoutRef.current;
    const columns = AUTOSIZE_COLS.filter(
      (field) =>
        layout.columnVisibilityModel[field] !== false &&
        !layout.userSizedFields.has(field),
    );
    if (columns.length === 0) return;
    void layout.autosize(() =>
      apiRef.current?.autosizeColumns({
        columns,
        includeHeaders: true,
        includeOutliers: true,
        disableColumnVirtualization: true,
      }),
    );
  }, [apiRef]);

  useEffect(() => {
    if (loading) return;

    let raf1 = 0;
    let raf2 = 0;

    const schedule = () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          runAutosize();
        });
      });
    };

    // Re-run autosize whenever the viewport inner size changes (e.g. tab becomes visible)
    const unsubscribe = apiRef.current?.subscribeEvent?.(
      "viewportInnerSizeChange",
      ({ width }: { width: number }) => {
        if (width > 0) schedule();
      },
    );

    // Also try once (if already visible)
    schedule();

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      unsubscribe?.();
    };
  }, [apiRef, loading, runAutosize]);

  /* Data fetch */
  const loadArtifacts = useCallback(async () => {
    const requestId = ++requestSequence.current;
    setLoading(true);
    setError(null);
    try {
      const { page, pageSize } = paginationModel;
      const offset = page * pageSize;

      const { rows: data, rowCount: total } = await fetchArtifactsByCategory(
        category,
        evidence_id,
        partition_id,
        offset,
        pageSize,
        filterModel as any,
        tag,
        parser,
        timeScope,
      );

      const dataWithId = data.map((r: any) => ({ ...r, id: r.artifact_id })) as ArtifactWithFile[];

      if (requestSequence.current !== requestId) return;

      /* Flush the row update synchronously so the DOM is updated immediately */
      ReactDOM.flushSync(() => {
        setRowCount(total);
        setRows(dataWithId);
        setLoading(false);
      });

      /* Defer autosizing to the next macrotask so the grid has time to render the new content */
      await sleep(0);
      runAutosize();
    } catch (err) {
      if (requestSequence.current !== requestId) return;
      setLoading(false);
      setError((err as Error).message || "Unknown error");
    }
  }, [
    runAutosize,
    category,
    tag,
    parser,
    evidence_id,
    partition_id,
    paginationModel,
    filterModel,
    timeScope,
  ]);

  /* Initial load + refresh when deps change */
  useEffect(() => {
    void loadArtifacts();
    return () => {
      requestSequence.current += 1;
    };
  }, [loadArtifacts]);

  // A new time window restarts at the first page (filter changes are handled
  // by the grid); a remount keeps the remembered page.
  const timeScopeKey = JSON.stringify(timeScope ?? null);
  const previousTimeScopeKey = React.useRef(timeScopeKey);
  useEffect(() => {
    if (previousTimeScopeKey.current === timeScopeKey) return;
    previousTimeScopeKey.current = timeScopeKey;
    setPaginationModel({ page: 0, pageSize: paginationModel.pageSize });
  }, [timeScopeKey, paginationModel.pageSize, setPaginationModel]);

  /* Columns */
  const baseColumns: GridColDef[] = useMemo(
    () => [
      { field: "identifier", headerName: "File Identifier" },

      {
        field: "sig_mime",
        headerName: "MIME",
        renderCell: (params: GridRenderCellParams) => (
          <Chip
            label={params.value}
            size="small"
            color="primary"
            variant="outlined"
          />
        ),
      },

      {
        field: "permissions",
        headerName: "Permissions",
      },

      {
        field: "group",
        headerName: "Group",
      },

      {
        field: "owner",
        headerName: "Owner",
      },

      {
        field: "created",
        headerName: "Created",
        renderCell: (params: GridRenderCellParams) =>
          params.value ? (
            <UnixToUTC timestamp={params.value} />
          ) : (
            <div style={{ color: "orange" }}>None</div>
          ),
      },

      {
        field: "modified",
        headerName: "Modified",
        renderCell: (params: GridRenderCellParams) =>
          params.value ? (
            <UnixToUTC timestamp={params.value} />
          ) : (
            <div style={{ color: "orange" }}>None</div>
          ),
      },

      {
        field: "accessed",
        headerName: "Accessed",
        renderCell: (params: GridRenderCellParams) =>
          params.value ? (
            <UnixToUTC timestamp={params.value} />
          ) : (
            <div style={{ color: "orange" }}>None</div>
          ),
      },

      {
        field: "absolute_path",
        headerName: "File",
        renderCell: (params: GridRenderCellParams) => (
          <div>{params.value}</div>
        ),
      },

      {
        field: "tag",
        headerName: "Tag",
        renderCell: (params: GridRenderCellParams) => (
          <Chip
            label={params.value}
            size="small"
            color="primary"
            variant="outlined"
          />
        ),
      },
      { field: "artifact_name", headerName: "Name" },

      { field: "size", headerName: "Size (B)", type: "number" },
      {
        field: "actions",
        type: "actions",
        headerName: "",
        getActions: ({ row }) => [
          <GridActionsCellItem
            key="view"
            icon={<VisibilityIcon />}
            label="View file"
            onClick={async () => {
              const payload = {
                evidenceId: evidence_id,
                partitionId: partition_id,
                Identifier: row.identifier,
                fileId: row.file_id,
                fileSize: row.size,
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
            <InfoOutlinedIcon
              fontSize="small"
              sx={{ color: "text.secondary" }}
            />
          </Tooltip>,
        ],
      },
    ],
    [evidence_id, partition_id],
  );
  const columns = useMemo(
    () => grid.layout.applyLayout(baseColumns),
    [baseColumns, grid.layout.applyLayout],
  );

  /* Detail panel handlers */
  const getDetailPanelContent = useCallback(
    ({ row }: GridRowParams<ArtifactWithFile>) => (
      <ArtifactDetailPanel row={row} />
    ),
    [],
  );

  const getDetailPanelHeight = useCallback(() => 300, []);

  /* Render */
  return (
    <Box sx={{ display: "flex", flexDirection: "column", width: "100%", flexGrow: 1, minHeight: 0 }}>
      <TimeFilterBanner mode="source-file" noun="source files" />
      {error && (
        <Alert severity="error" variant="outlined" sx={{ mx: 1, mt: 0.75 }}>
          Failed to load artifact source files: {error}
        </Alert>
      )}
      <FilteredBar active={grid.filtered} onClear={grid.clearFilters} />
      <DataGridPro
        key={grid.layout.key}
        apiRef={apiRef}
        {...grid.gridProps}
        density="compact"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.artifact_id}
        loading={loading}
        rowHeight={36}
        showToolbar
        disableRowSelectionOnClick
        pagination
        paginationMode="server"
        filterMode="server"
        rowCount={rowCount}
        pageSizeOptions={[20, 25, 50, 100]}
        getDetailPanelContent={getDetailPanelContent}
        getDetailPanelHeight={getDetailPanelHeight}
        initialState={{
          pinnedColumns: { left: [GRID_DETAIL_PANEL_TOGGLE_FIELD] },
        }}
        sx={{
          "& .MuiDataGrid-detailPanel": {
            overflow: "visible",
          },
        }}
      />
    </Box>
  );
};

export default Artifacts;
