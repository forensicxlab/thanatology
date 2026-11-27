import * as React from "react";
import {
  GridColumnMenu,
  GridColumnsManagement,
  type GridColDef,
  type GridColumnMenuItemProps,
  type GridColumnMenuProps,
  type GridColumnsManagementProps,
  type GridColumnVisibilityModel,
  type GridFilterModel,
  type GridPaginationModel,
  type GridSortModel,
  type GridValidRowModel,
} from "@mui/x-data-grid-pro";
import {
  Box,
  Button,
  Chip,
  ListItemIcon,
  ListItemText,
  MenuItem,
  Tooltip,
} from "@mui/material";
import FilterAltIcon from "@mui/icons-material/FilterAlt";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import {
  clearColumnLayout,
  readColumnLayout,
  usePersistedViewState,
  writeColumnLayout,
  type ColumnLayout,
  type ViewScope,
} from "../../../../../store/viewStateStore";

declare module "@mui/x-data-grid-pro" {
  interface ColumnMenuPropsOverrides {
    onResetColumns?: () => void;
  }
  interface ColumnsManagementPropsOverrides {
    onResetColumns?: () => void;
  }
}

/* ------------------------------ Filters ------------------------------- */

export const EMPTY_FILTER_MODEL: GridFilterModel = { items: [] };

/** True when a filter item or quick-search term actually constrains rows. */
export function isFilterModelActive(model: GridFilterModel | null | undefined): boolean {
  if (!model) return false;
  const quick = (model.quickFilterValues ?? []).some(
    (value) => String(value ?? "").trim() !== "",
  );
  const items = (model.items ?? []).some(
    (item) =>
      item.operator === "isEmpty" ||
      item.operator === "isNotEmpty" ||
      (item.value != null &&
        item.value !== "" &&
        !(Array.isArray(item.value) && item.value.length === 0)),
  );
  return quick || items;
}

export function sanitizeFilterModel(stored: unknown): GridFilterModel | undefined {
  if (!stored || typeof stored !== "object") return undefined;
  const model = stored as GridFilterModel;
  return Array.isArray(model.items) ? model : undefined;
}

export function sanitizeSortModel(stored: unknown): GridSortModel | undefined {
  return Array.isArray(stored) &&
    stored.every((item) => item && typeof item.field === "string")
    ? (stored as GridSortModel)
    : undefined;
}

export function sanitizePagination(stored: unknown): GridPaginationModel | undefined {
  const model = stored as GridPaginationModel | null;
  return model &&
    Number.isInteger(model.page) &&
    model.page >= 0 &&
    Number.isInteger(model.pageSize) &&
    model.pageSize > 0
    ? { page: model.page, pageSize: model.pageSize }
    : undefined;
}

/** Remembered pagination; a page-size change keeps the first visible row. */
export function usePersistedPagination(
  scope: ViewScope | null,
  initial: GridPaginationModel,
  field = "pagination",
): [GridPaginationModel, (model: GridPaginationModel) => void] {
  const [pagination, setPagination] = usePersistedViewState(
    scope,
    field,
    initial,
    sanitizePagination,
  );
  const onPaginationModelChange = React.useCallback(
    (model: GridPaginationModel) => {
      setPagination((previous) =>
        model.pageSize !== previous.pageSize && model.page === previous.page
          ? {
              page: Math.floor((previous.page * previous.pageSize) / model.pageSize),
              pageSize: model.pageSize,
            }
          : model,
      );
    },
    [setPagination],
  );
  return [pagination, onPaginationModelChange];
}

/**
 * Identity of the grid rendered in a category workspace pane: remembered
 * state is per tag and pane, the column layout per pane (the same pane shows
 * the same columns for every tag).
 */
export interface GridViewIds {
  stateId: string;
  layoutId: string;
}

export const GridViewContext = React.createContext<GridViewIds | null>(null);

/**
 * The pane identity when inside a category workspace, else the fallbacks.
 * `subId` separates several grids rendered by one pane.
 */
export function useGridViewIds(
  stateId: string,
  layoutId: string = stateId,
  subId?: string,
): GridViewIds {
  const context = React.useContext(GridViewContext);
  return React.useMemo(() => {
    const base = context ?? { stateId, layoutId };
    return subId
      ? { stateId: `${base.stateId}.${subId}`, layoutId: `${base.layoutId}.${subId}` }
      : base;
  }, [context, layoutId, stateId, subId]);
}

/**
 * Remembered state for a grid that uses MUI's own filtering, sorting and
 * pagination (client- or server-side): filters and quick search, sort and
 * page per evidence + partition, column layout per view. Spread `gridProps`
 * onto the grid, pass `layout.key` as its key and run its columns through
 * `layout.applyLayout`.
 */
export function usePersistentDataGrid(options: {
  evidenceId: number;
  partitionId: number;
  viewId: string;
  layoutId?: string;
  /** Distinguishes several grids rendered by one view. */
  subId?: string;
  defaultVisibility?: GridColumnVisibilityModel;
  defaultSort?: GridSortModel;
  /** Paginated grids only. */
  defaultPagination?: GridPaginationModel;
}) {
  const ids = useGridViewIds(options.viewId, options.layoutId, options.subId);
  const scope = React.useMemo<ViewScope>(
    () => ({
      evidenceId: options.evidenceId,
      partitionId: options.partitionId,
      viewId: ids.stateId,
    }),
    [ids.stateId, options.evidenceId, options.partitionId],
  );
  const layout = usePersistentColumns(ids.layoutId, options.defaultVisibility);
  const [filterModel, setFilterModel] = usePersistedViewState(
    scope,
    "filterModel",
    EMPTY_FILTER_MODEL,
    sanitizeFilterModel,
  );
  const [sortModel, setSortModel] = usePersistedViewState(
    scope,
    "sortModel",
    options.defaultSort ?? [],
    sanitizeSortModel,
  );
  const paginated = options.defaultPagination != null;
  const [paginationModel, onPaginationModelChange] = usePersistedPagination(
    paginated ? scope : null,
    options.defaultPagination ?? { page: 0, pageSize: 25 },
  );
  const clearFilters = React.useCallback(() => {
    setFilterModel(EMPTY_FILTER_MODEL);
    if (paginated) onPaginationModelChange({ page: 0, pageSize: paginationModel.pageSize });
  }, [onPaginationModelChange, paginated, paginationModel.pageSize, setFilterModel]);

  return {
    scope,
    layout,
    filterModel,
    sortModel,
    paginationModel,
    filtered: isFilterModelActive(filterModel),
    clearFilters,
    gridProps: {
      ...layout.gridProps,
      slots: layout.slots,
      slotProps: layout.slotProps,
      filterModel,
      onFilterModelChange: setFilterModel,
      sortModel,
      onSortModelChange: setSortModel,
      ...(paginated ? { paginationModel, onPaginationModelChange } : {}),
    },
  };
}

/** A slim row above a grid holding the Filtered chip; renders nothing when unfiltered. */
export function FilteredBar({ active, onClear }: { active: boolean; onClear: () => void }) {
  if (!active) return null;
  return (
    <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 0.75, flexShrink: 0 }}>
      <FilteredChip active onClear={onClear} />
    </Box>
  );
}

/**
 * Shown on every grid whose filters or search are constraining rows, so a
 * filtered listing is never mistaken for the full one.
 */
export function FilteredChip({ active, onClear }: { active: boolean; onClear: () => void }) {
  if (!active) return null;
  return (
    <Tooltip title="Filters or a search are hiding rows. Click to clear them.">
      <Chip
        size="small"
        icon={<FilterAltIcon />}
        label="Filtered · Clear"
        onClick={onClear}
        sx={{
          bgcolor: "warning.main",
          color: "warning.contrastText",
          fontWeight: 600,
          "& .MuiChip-icon": { color: "inherit" },
          "&:hover": { bgcolor: "warning.dark" },
        }}
      />
    </Tooltip>
  );
}

/* --------------------------- Column layouts --------------------------- */

type ResetProps = { onResetColumns?: () => void };

function ResetColumnsMenuItem(props: GridColumnMenuItemProps) {
  const { onClick, onResetColumns } = props;
  return (
    <MenuItem
      onClick={(event) => {
        onClick(event);
        onResetColumns?.();
      }}
    >
      <ListItemIcon>
        <RestartAltIcon fontSize="small" />
      </ListItemIcon>
      <ListItemText>Reset columns to default</ListItemText>
    </MenuItem>
  );
}

function ColumnMenuWithReset(props: GridColumnMenuProps & ResetProps) {
  const { onResetColumns, ...other } = props;
  return (
    <GridColumnMenu
      {...other}
      slots={{ columnMenuUserItem: ResetColumnsMenuItem }}
      slotProps={{ columnMenuUserItem: { displayOrder: 200, onResetColumns } }}
    />
  );
}

/**
 * MUI's own Reset restores the visibility captured when the column
 * definitions last changed, not the app defaults, so it is replaced.
 */
function ColumnsManagementWithReset(props: GridColumnsManagementProps & ResetProps) {
  const { onResetColumns, ...other } = props;
  return (
    <>
      <GridColumnsManagement {...other} disableResetButton />
      <Box sx={{ display: "flex", justifyContent: "flex-end", px: 1.5, pb: 1 }}>
        <Button size="small" startIcon={<RestartAltIcon />} onClick={onResetColumns}>
          Reset to default
        </Button>
      </Box>
    </>
  );
}

/**
 * Global column layout of one view: visibility, widths and order the
 * investigator chose, applied on top of the view's defaults.
 *
 * Widths and order are applied to the column definitions themselves: MUI
 * rebuilds its column state from the definitions whenever they change, which
 * would otherwise drop resized widths and dragged order.
 */
export function usePersistentColumns(
  viewId: string,
  defaultVisibility: GridColumnVisibilityModel = {},
) {
  const [state, setState] = React.useState(() => ({
    viewId,
    layout: readColumnLayout(viewId),
  }));
  // A view that switches between column sets (sub-tabs) loads each layout.
  let layout = state.layout;
  if (state.viewId !== viewId) {
    const next = { viewId, layout: readColumnLayout(viewId) };
    setState(next);
    layout = next.layout;
  }
  const [revision, setRevision] = React.useState(0);
  const autosizing = React.useRef(0);

  const update = React.useCallback(
    (patch: (layout: ColumnLayout) => ColumnLayout) => {
      setState((previous) => {
        const next = patch(previous.layout);
        writeColumnLayout(previous.viewId, next);
        return { viewId: previous.viewId, layout: next };
      });
    },
    [],
  );

  const columnVisibilityModel = React.useMemo<GridColumnVisibilityModel>(
    () => ({ ...defaultVisibility, ...layout.visibility }),
    [defaultVisibility, layout.visibility],
  );

  const applyLayout = React.useCallback(
    <R extends GridValidRowModel>(columns: GridColDef<R>[]): GridColDef<R>[] => {
      const widths = layout.widths ?? {};
      const sized = columns.map((column) =>
        widths[column.field] != null
          ? { ...column, width: widths[column.field], flex: undefined }
          : column,
      );
      const order = layout.order ?? [];
      if (order.length === 0) return sized;
      const rank = new Map(order.map((field, index) => [field, index]));
      // Columns added after the layout was saved keep their place after the
      // known ones.
      return sized
        .map((column, index) => ({
          column,
          rank: rank.get(column.field) ?? order.length + index,
        }))
        .sort((a, b) => a.rank - b.rank)
        .map(({ column }) => column);
    },
    [layout.order, layout.widths],
  );

  /** Run a programmatic autosize without recording it as the user's widths. */
  const autosize = React.useCallback(async (run: () => Promise<void> | void) => {
    autosizing.current += 1;
    try {
      await run();
    } finally {
      autosizing.current -= 1;
    }
  }, []);

  const resetColumns = React.useCallback(() => {
    clearColumnLayout(viewId);
    setState({ viewId, layout: {} });
    // Remount the grid so widths and order also return to the definitions.
    setRevision((value) => value + 1);
  }, [viewId]);

  const gridProps = {
    columnVisibilityModel,
    onColumnVisibilityModelChange: (model: GridColumnVisibilityModel) =>
      update((previous) => ({ ...previous, visibility: model })),
    onColumnWidthChange: (params: { colDef: GridColDef; width: number }) => {
      if (autosizing.current > 0) return;
      update((previous) => ({
        ...previous,
        widths: { ...previous.widths, [params.colDef.field]: Math.round(params.width) },
      }));
    },
    onColumnOrderChange: (
      _params: unknown,
      _event: unknown,
      details: { api: { getAllColumns: () => GridColDef[] } },
    ) => {
      const order = details.api.getAllColumns().map((column) => column.field);
      update((previous) => ({ ...previous, order }));
    },
  };

  return {
    /** Spread onto the DataGrid; `key` must also be passed. */
    gridProps,
    key: `columns-${revision}`,
    columnVisibilityModel,
    applyLayout,
    autosize,
    resetColumns,
    /** Fields whose width the investigator set; autosizing leaves them alone. */
    userSizedFields: React.useMemo(() => new Set(Object.keys(layout.widths ?? {})), [layout.widths]),
    slots: {
      columnMenu: ColumnMenuWithReset,
      columnsManagement: ColumnsManagementWithReset,
    },
    slotProps: {
      columnMenu: { onResetColumns: resetColumns },
      columnsManagement: { onResetColumns: resetColumns },
    },
  };
}
