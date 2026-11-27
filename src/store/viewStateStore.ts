import * as React from "react";
import { forgetTimeFilters } from "./timeFilterStore";

/**
 * Remembered investigation views.
 *
 * - Per evidence + partition: grid filters, searches, sort, page and in-tab
 *   navigation (`usePersistedViewState`).
 * - Per evidence: the last investigation tab and partition.
 * - Global per view: column layouts (`readColumnLayout` / `writeColumnLayout`).
 *
 * Everything lives in localStorage so it survives tab switches, leaving the
 * evidence and restarts. An evidence's entries are purged whenever its
 * analysis database is deleted (reset, relink, stop cleanup, deletion), and
 * Settings › "Reset views preferences cache" wipes them all. Keys carry a
 * format version: entries written by another version are simply ignored.
 */

const VIEW_PREFIX = "thanatology:view:v1:";
const LAST_LOCATION_PREFIX = "thanatology:view-last:v1:";
const COLUMNS_PREFIX = "thanatology:columns:v1:";
/** File Viewer parsed-object grids (ArtefactObjectsGrid) persist under this prefix. */
const FILEVIEWER_GRID_PREFIX = "thanatology:grid:";
export const SCOPE_EXPANSION_STORAGE_KEY = "thanatology:investigation-scope-expanded:v1";

export interface ViewScope {
  evidenceId: number;
  partitionId: number;
  /** Stable view identity, e.g. "files" or "users.keychain". */
  viewId: string;
}

function viewKey(scope: ViewScope): string {
  return `${VIEW_PREFIX}e${scope.evidenceId}:p${scope.partitionId}:${scope.viewId}`;
}

function readRecord(key: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeRecordField(key: string, field: string, value: unknown): void {
  try {
    const record = readRecord(key);
    if (value === undefined) delete record[field];
    else record[field] = value;
    if (Object.keys(record).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Storage unavailable or full: the view keeps working for this session.
  }
}

function removeKeys(predicate: (key: string) => boolean): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && predicate(key)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Nothing to clean up when storage is unavailable.
  }
}

export function readViewValue<T>(
  scope: ViewScope,
  field: string,
  sanitize?: (stored: unknown) => T | undefined,
): T | undefined {
  const stored = readRecord(viewKey(scope))[field];
  if (stored === undefined) return undefined;
  return sanitize ? sanitize(stored) : (stored as T);
}

export function writeViewValue(scope: ViewScope, field: string, value: unknown): void {
  writeRecordField(viewKey(scope), field, value);
}

type ScopedValue<T> = { key: string | null; value: T };

/**
 * `useState` backed by the remembered view of `scope`. With a null scope it
 * behaves like plain `useState`. `sanitize` rejects stored values written by
 * an older shape (return undefined to fall back to `initial`).
 */
export function usePersistedViewState<T>(
  scope: ViewScope | null,
  field: string,
  initial: T | (() => T),
  sanitize?: (stored: unknown) => T | undefined,
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const key = scope ? viewKey(scope) : null;
  const restore = (): T => {
    const stored = scope ? readViewValue<T>(scope, field, sanitize) : undefined;
    if (stored !== undefined) return stored;
    return typeof initial === "function" ? (initial as () => T)() : initial;
  };

  const [state, setState] = React.useState<ScopedValue<T>>(() => ({
    key,
    value: restore(),
  }));

  // A different scope (evidence, partition or view) restores its own value.
  let current = state;
  if (state.key !== key) {
    current = { key, value: restore() };
    setState(current);
  }

  const setValue = React.useCallback<React.Dispatch<React.SetStateAction<T>>>(
    (action) => {
      setState((previous) => {
        const value =
          typeof action === "function"
            ? (action as (value: T) => T)(previous.value)
            : action;
        if (previous.key) writeRecordField(previous.key, field, value);
        return { key: previous.key, value };
      });
    },
    [field],
  );

  return [current.value, setValue];
}

/* --------------------- Last investigation location -------------------- */

export interface LastInvestigationLocation {
  tab?: string;
  partitionId?: number;
}

export function readLastLocation(evidenceId: number): LastInvestigationLocation {
  const record = readRecord(`${LAST_LOCATION_PREFIX}e${evidenceId}`);
  return {
    tab: typeof record.tab === "string" ? record.tab : undefined,
    partitionId: typeof record.partitionId === "number" ? record.partitionId : undefined,
  };
}

export function writeLastLocation(
  evidenceId: number,
  location: LastInvestigationLocation,
): void {
  const key = `${LAST_LOCATION_PREFIX}e${evidenceId}`;
  for (const [field, value] of Object.entries(location)) {
    writeRecordField(key, field, value);
  }
}

/* --------------------------- Column layouts --------------------------- */

export interface ColumnLayout {
  /** Visibility the investigator chose; merged over the view's defaults. */
  visibility?: Record<string, boolean>;
  /** Widths the investigator set by resizing. */
  widths?: Record<string, number>;
  /** Field order after the investigator reordered columns. */
  order?: string[];
}

export function readColumnLayout(viewId: string): ColumnLayout {
  const record = readRecord(`${COLUMNS_PREFIX}${viewId}`);
  const layout: ColumnLayout = {};
  if (record.visibility && typeof record.visibility === "object") {
    layout.visibility = Object.fromEntries(
      Object.entries(record.visibility as Record<string, unknown>).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  }
  if (record.widths && typeof record.widths === "object") {
    layout.widths = Object.fromEntries(
      Object.entries(record.widths as Record<string, unknown>).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
      ),
    );
  }
  if (Array.isArray(record.order)) {
    layout.order = record.order.filter((field): field is string => typeof field === "string");
  }
  return layout;
}

export function writeColumnLayout(viewId: string, layout: ColumnLayout): void {
  const key = `${COLUMNS_PREFIX}${viewId}`;
  writeRecordField(key, "visibility", layout.visibility);
  writeRecordField(key, "widths", layout.widths);
  writeRecordField(key, "order", layout.order);
}

export function clearColumnLayout(viewId: string): void {
  try {
    localStorage.removeItem(`${COLUMNS_PREFIX}${viewId}`);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

/* ----------------------------- Lifecycle ------------------------------ */

/**
 * Forget everything remembered for one evidence: views of all its
 * partitions, its last tab and partition, and its time windows. Called
 * whenever the evidence's analysis database is deleted. Column layouts are
 * global preferences and are kept.
 */
export function purgeEvidenceViews(evidenceId: number): void {
  const viewPrefix = `${VIEW_PREFIX}e${evidenceId}:`;
  const lastKey = `${LAST_LOCATION_PREFIX}e${evidenceId}`;
  removeKeys((key) => key.startsWith(viewPrefix) || key === lastKey);
  forgetTimeFilters(evidenceId);
}

/**
 * Settings › "Reset views preferences cache": every remembered view, column
 * layout, File Viewer parsed-object grid, time window and the Investigation
 * Scope bar state. The theme is kept.
 */
export function resetAllViewPreferences(): void {
  removeKeys(
    (key) =>
      key.startsWith(VIEW_PREFIX) ||
      key.startsWith(LAST_LOCATION_PREFIX) ||
      key.startsWith(COLUMNS_PREFIX) ||
      key.startsWith(FILEVIEWER_GRID_PREFIX) ||
      key === SCOPE_EXPANSION_STORAGE_KEY,
  );
  forgetTimeFilters();
}
