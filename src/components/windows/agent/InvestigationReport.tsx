import { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, CircularProgress, Link, Stack, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { InvestigationSnapshot } from "./types";

interface SavedReport {
  sessionId: string;
  revision: number;
  markdown: string;
}

function externalReportLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
  } catch { /* Relative paths and executable schemes are displayed as text. */ }
  return undefined;
}

function canOpenReportLink(destination: string): boolean {
  // Keep clickable destinations within the agent window's existing opener scope.
  return /^https:\/\/github\.com\/forensicxlab\/[A-Za-z0-9_.-]+\/issues\/new$/.test(destination);
}

export function InvestigationReport({ snapshot, onRefresh }: {
  snapshot: InvestigationSnapshot;
  onRefresh: () => Promise<unknown>;
}) {
  const [report, setReport] = useState<SavedReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const { session_id: sessionId, revision, exported_revision: exportedRevision } = snapshot;

  useEffect(() => {
    let active = true;
    setReport(null);
    setError(null);
    setLinkError(null);
    if (revision !== exportedRevision) {
      setLoading(false);
      setError("The current report has not been fully saved. Its preview will refresh after export completes.");
      return () => { active = false; };
    }
    setLoading(true);
    void invoke<SavedReport>("get_agent_report", { sessionId, expectedRevision: revision })
      .then((saved) => {
        if (!active) return;
        if (saved.sessionId !== sessionId || saved.revision !== revision || typeof saved.markdown !== "string") {
          throw new Error("The report response does not match the displayed session and revision. Refresh before retrying.");
        }
        setReport(saved);
      })
      .catch((reason) => { if (active) setError(String(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [sessionId, revision, exportedRevision, reload]);

  const refresh = async () => {
    setRefreshing(true);
    setReport(null);
    setError(null);
    try {
      await onRefresh();
      if (mounted.current) setReload((value) => value + 1);
    } catch (reason) {
      if (mounted.current) setError(String(reason));
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  };
  // Hide a previous revision immediately, before the effect starts its replacement read.
  const current = report?.sessionId === sessionId && report.revision === revision && revision === exportedRevision ? report : null;

  return <Stack spacing={1}>
    <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
      <Typography variant="subtitle2">Saved investigation report</Typography>
      <Button size="small" disabled={loading || refreshing} onClick={() => void refresh()}>Refresh report</Button>
    </Stack>
    {(loading || refreshing) && <Stack direction="row" spacing={1} sx={{ alignItems: "center" }} role="status"><CircularProgress size={14} /><Typography variant="caption">Loading saved report…</Typography></Stack>}
    {error && <Alert severity="error">{error}</Alert>}
    {linkError && <Alert severity="error" onClose={() => setLinkError(null)}>{linkError}</Alert>}
    {current && <>
      <Typography variant="caption" color="text.secondary">Rendered Markdown · saved revision {current.revision}</Typography>
      <Box component="article" aria-label="Saved investigation report" sx={{
        minWidth: 0, overflowWrap: "anywhere", fontSize: "0.82rem", lineHeight: 1.6,
        "& > :first-child": { mt: 0 }, "& > :last-child": { mb: 0 },
        "& h1": { fontSize: "1.2rem" }, "& h2": { fontSize: "1.05rem", mt: 2 },
        "& h3, & h4, & h5, & h6": { fontSize: "0.9rem" },
        "& p, & ul, & ol": { my: 1 }, "& ul, & ol": { pl: 2.5 },
        "& blockquote": { ml: 0, pl: 1.5, borderLeft: 3, borderColor: "divider", color: "text.secondary" },
        "& pre": { p: 1.25, bgcolor: "action.hover", borderRadius: 1, overflowX: "auto", whiteSpace: "pre-wrap" },
        "& code": { fontFamily: '"SFMono-Regular", Consolas, monospace', fontSize: "0.75rem", whiteSpace: "pre-wrap" },
        "& table": { display: "block", width: "100%", overflowX: "auto", borderCollapse: "collapse" },
        "& th, & td": { border: 1, borderColor: "divider", px: 1, py: 0.5, textAlign: "left" },
        "& th": { bgcolor: "action.hover" }, "& hr": { border: 0, borderTop: 1, borderColor: "divider", my: 2 },
      }}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={(url) => externalReportLink(url) ?? ""} components={{
          img: ({ alt }) => <span>[Image omitted{alt ? `: ${alt}` : ""}]</span>,
          a: ({ href, children }) => {
            const destination = href ? externalReportLink(href) : undefined;
            if (!destination) return <span>{children}</span>;
            if (!canOpenReportLink(destination)) return <Box component="span" sx={{ userSelect: "text" }}>
              {children}{typeof children === "string" && externalReportLink(children) === destination ? null : ` (${destination})`}
            </Box>;
            return <Link component="button" type="button" sx={{ font: "inherit", verticalAlign: "baseline", textAlign: "left" }}
              title={destination} onClick={() => void openUrl(destination).catch((reason) => setLinkError(String(reason)))}>{children}</Link>;
          },
        }}>{current.markdown}</ReactMarkdown>
      </Box>
    </>}
  </Stack>;
}
