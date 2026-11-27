import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Pagination from "@mui/material/Pagination";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

import MediaGallery, { MediaEntry } from "./MediaGallery";
import MediaSidebar, { MediaTypeFilter } from "./MediaSidebar";
import {
  searchMediaFiltered,
  getMediaStats,
  type MediaStats,
} from "../../../../../dbutils/sqlite";
import type { File } from "../../../../../dbutils/types";
import { useTimeFilter } from "../../../../../store/timeFilterStore";
import TimeFilterBanner from "../../TimeFilterBanner";
import { usePersistedViewState } from "../../../../../store/viewStateStore";
import { FilteredChip } from "../common/persistentGrid";

const ALL_MEDIA_TYPES: MediaTypeFilter = { images: true, videos: true, audio: true };
const sanitizeText = (stored: unknown) => (typeof stored === "string" ? stored : undefined);
const sanitizePage = (stored: unknown) =>
  typeof stored === "number" && Number.isInteger(stored) && stored >= 0 ? stored : undefined;
const sanitizeTypes = (stored: unknown): MediaTypeFilter | undefined => {
  const value = stored as MediaTypeFilter | null;
  return value &&
    typeof value.images === "boolean" &&
    typeof value.videos === "boolean" &&
    typeof value.audio === "boolean"
    ? value
    : undefined;
};

/* ─── helpers ─────────────────────────────────────────────────────── */

const PAGE_SIZE = 60;

const isMediaMime = (mime?: string | null) =>
  !!mime && /^(image|video|audio)\//i.test(mime);

const kindFromMime = (mime: string): MediaEntry["kind"] =>
  mime.startsWith("image/")
    ? "image"
    : mime.startsWith("video/")
      ? "video"
      : "audio";

const basename = (p?: string | null) => (p ? p.split(/[\\/]/).pop() || p : "");

/* ─── props ───────────────────────────────────────────────────────── */

interface MediaProps {
  evidenceId: number;
  partitionId: number;
}

/* ─── component ───────────────────────────────────────────────────── */

const Media: React.FC<MediaProps> = ({ evidenceId, partitionId }) => {
  const { start: tfStart, end: tfEnd, fileTimeField } = useTimeFilter();
  const viewScope = useMemo(
    () => ({ evidenceId, partitionId, viewId: "media.files" }),
    [evidenceId, partitionId],
  );
  // Filter state (remembered per evidence and partition)
  const [searchText, setSearchText] = usePersistedViewState(viewScope, "search", "", sanitizeText);
  const [typeFilter, setTypeFilter] = usePersistedViewState<MediaTypeFilter>(
    viewScope,
    "types",
    ALL_MEDIA_TYPES,
    sanitizeTypes,
  );

  // Data state
  const [files, setFiles] = useState<File[]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [page, setPage] = usePersistedViewState(viewScope, "page", 0, sanitizePage);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<MediaStats>({ images: 0, videos: 0, audio: 0, total: 0 });
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  // Selection state
  const [selectedFileId, setSelectedFileId] = useState<number | null>(null);

  // Debounce timer
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The remembered search applies immediately; later edits are debounced.
  const [debouncedSearch, setDebouncedSearch] = useState(searchText);

  // Debounce search input
  useEffect(() => {
    if (searchText === debouncedSearch) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(searchText);
      setPage(0); // reset to first page on search change
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [debouncedSearch, searchText, setPage]);

  // A new search family or authoritative time scope must restart server
  // paging; the previous page may not exist in the new result. A remount
  // keeps the remembered page.
  const pagingScopeKey = JSON.stringify([typeFilter, tfStart, tfEnd, fileTimeField]);
  const previousPagingScopeKey = useRef(pagingScopeKey);
  useEffect(() => {
    if (previousPagingScopeKey.current === pagingScopeKey) return;
    previousPagingScopeKey.current = pagingScopeKey;
    setPage(0);
  }, [pagingScopeKey, setPage]);

  const filtered =
    searchText.trim() !== "" || !typeFilter.images || !typeFilter.videos || !typeFilter.audio;
  const clearFilters = useCallback(() => {
    setSearchText("");
    setDebouncedSearch("");
    setTypeFilter(ALL_MEDIA_TYPES);
    setPage(0);
  }, [setPage, setSearchText, setTypeFilter]);

  // Fetch stats (once per partition)
  useEffect(() => {
    let cancelled = false;
    setStatsLoading(true);
    setStatsError(null);

    getMediaStats(evidenceId, partitionId)
      .then((nextStats) => {
        if (!cancelled) setStats(nextStats);
      })
      .catch((statsError) => {
        console.error("getMediaStats error:", statsError);
        if (!cancelled) setStatsError(statsError?.message ?? String(statsError));
      })
      .finally(() => {
        if (!cancelled) setStatsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [evidenceId, partitionId, tfStart, tfEnd, fileTimeField]);

  // Fetch filtered data
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    searchMediaFiltered(evidenceId, partitionId, page * PAGE_SIZE, PAGE_SIZE, {
      searchText: debouncedSearch || undefined,
      includeImages: typeFilter.images,
      includeVideos: typeFilter.videos,
      includeAudio: typeFilter.audio,
    })
      .then(({ rows, rowCount: total }) => {
        if (cancelled) return;
        setFiles(rows);
        setRowCount(total);
      })
      .catch((searchError) => {
        console.error("searchMediaFiltered error:", searchError);
        if (!cancelled) {
          setFiles([]);
          setRowCount(0);
          setError(searchError?.message ?? String(searchError));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [evidenceId, partitionId, page, debouncedSearch, typeFilter, tfStart, tfEnd, fileTimeField]);

  // Convert files → gallery entries
  const media: MediaEntry[] = useMemo(
    () =>
      files
        .filter((r) => isMediaMime(r.sig_mime))
        .map((r) => ({
          id: r.identifier,
          kind: kindFromMime(r.sig_mime!),
          mime: r.sig_mime!,
          label: basename(r.absolute_path) || r.identifier?.toString() || `File ${r.identifier}`,
          size: r.size,
          absolutePath: r.absolute_path,
          hostPath: r.host_path ?? null,
        })),
    [files],
  );

  // Sidebar file click → select + scroll gallery
  const handleSidebarFileSelect = useCallback((file: File) => {
    setSelectedFileId(file.identifier);
  }, []);

  // Gallery click → select + scroll sidebar
  const handleGallerySelect = useCallback((entry: MediaEntry) => {
    setSelectedFileId(entry.id);
  }, []);

  const totalPages = Math.ceil(rowCount / PAGE_SIZE);
  const noTypesSelected = !typeFilter.images && !typeFilter.videos && !typeFilter.audio;
  const emptyMessage = noTypesSelected
    ? "Select at least one media type"
    : debouncedSearch
      ? "No media files match this search"
      : "No media files found";

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        gap: 1,
      }}
    >
      <TimeFilterBanner mode="source-file" noun="media files" sx={{ px: 0 }} />
      {/* Main content: Sidebar + Gallery */}
      <Box
        sx={{
          display: "flex",
          flexGrow: 1,
          minHeight: 0,
          gap: 1.5,
          overflow: "hidden",
        }}
      >
        {/* Sidebar */}
        <MediaSidebar
          searchText={searchText}
          onSearchChange={setSearchText}
          typeFilter={typeFilter}
          onTypeFilterChange={setTypeFilter}
          stats={stats}
          statsLoading={statsLoading}
          statsError={statsError}
          files={files}
          loading={loading}
          selectedFileId={selectedFileId}
          onFileSelect={handleSidebarFileSelect}
        />

        {/* Gallery */}
        <Box
          sx={{
            flexGrow: 1,
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            overflow: "hidden",
            borderRadius: 3,
            border: "1px solid rgba(255,255,255,0.08)",
            backgroundColor: "rgba(28, 28, 30, 0.4)",
          }}
        >
          {/* Gallery header */}
          <Stack
            direction="row"
            sx={{
              alignItems: "center",
              justifyContent: "space-between",
              px: 2,
              py: 1,
              borderBottom: "1px solid rgba(255,255,255,0.08)",
              flexShrink: 0,
            }}
          >
            <Typography variant="subtitle2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
              Media Gallery
              {!loading && rowCount > 0 && (
                <Typography
                  component="span"
                  variant="caption"
                  sx={{ color: "text.secondary", ml: 1 }}
                >
                  {rowCount} results
                </Typography>
              )}
            </Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              {loading && (
                <Typography variant="caption" sx={{ color: "primary.main" }}>
                  Loading…
                </Typography>
              )}
              <FilteredChip active={filtered} onClear={clearFilters} />
            </Stack>
          </Stack>

          {/* Gallery grid */}
          <MediaGallery
            media={media}
            loading={loading}
            error={error}
            emptyMessage={emptyMessage}
            selectedId={selectedFileId}
            onSelect={handleGallerySelect}
          />
        </Box>
      </Box>

      {/* Pagination */}
      {!loading && totalPages > 1 && (
        <Stack direction="row" sx={{ justifyContent: "center", py: 0.5, flexShrink: 0 }}>
          <Pagination
            count={totalPages}
            page={page + 1}
            onChange={(_, p) => setPage(p - 1)}
            size="small"
            shape="rounded"
            sx={{
              "& .MuiPaginationItem-root": {
                color: "text.secondary",
                fontSize: "0.75rem",
                "&.Mui-selected": {
                  backgroundColor: "rgba(10, 132, 255, 0.2)",
                  color: "primary.main",
                },
              },
            }}
          />
        </Stack>
      )}
    </Box>
  );
};

export default Media;
