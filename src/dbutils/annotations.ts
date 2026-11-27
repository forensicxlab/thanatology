/**
 * Investigator tags and comments on files and parsed artefact objects.
 *
 * Annotations live in the main database (migration 10), not in
 * evidences/<id>.db: re-processing deletes that database and regenerates its
 * row ids. Every annotated item therefore stores a stable `locator` and is
 * re-resolved against the current evidence database when listed; an item that
 * no longer exists is reported as unresolved, never silently re-targeted.
 *
 * Tags are scoped to a case, so tag names never leak between cases.
 */
import type Database from "@tauri-apps/plugin-sql";
import { getEvidenceDb, getMainDb } from "./db";
import type {
  AnnotatedItemRow,
  AnnotationBadge,
  AnnotationComment,
  AnnotationItemKind,
  AnnotationTarget,
  File,
  InvestigationTag,
  InvestigationTagColor,
  InvestigationTagSummary,
  ItemAnnotations,
} from "./types";

export const MAX_TAG_NAME_LENGTH = 64;
export const MAX_COMMENT_LENGTH = 10_000;
const MAX_LISTED_ITEMS = 5_000;
const IN_CHUNK = 400;

const TAG_PALETTE: InvestigationTagColor[] = [
  "primary",
  "secondary",
  "success",
  "warning",
  "info",
  "error",
];

const caseIds = new Map<number, Promise<number>>();

async function caseIdForEvidence(evidenceId: number): Promise<number> {
  let pending = caseIds.get(evidenceId);
  if (!pending) {
    pending = (async () => {
      const db = await getMainDb();
      const rows = await db.select<Array<{ case_id: number }>>(
        "SELECT case_id FROM evidence WHERE id = $1",
        [evidenceId],
      );
      if (rows.length === 0) throw new Error(`Evidence ${evidenceId} does not exist.`);
      return Number(rows[0].case_id);
    })();
    caseIds.set(evidenceId, pending);
    pending.catch(() => caseIds.delete(evidenceId));
  }
  return pending;
}

function chunks<T>(values: T[], size = IN_CHUNK): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function placeholders(count: number, first: number): string {
  return Array.from({ length: count }, (_, index) => `$${first + index}`).join(", ");
}

function normalizeTagName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/* ----------------------------- Locators ------------------------------ */

/** A file is identified by its filesystem-native id (inode, MFT record) and path. */
export function fileLocator(identifier: number, absolutePath: string): string {
  return `file:${identifier}:${absolutePath}`;
}

function parseFileLocator(locator: string): { identifier: number; path: string } | null {
  const match = /^file:(-?\d+):(.*)$/s.exec(locator);
  return match ? { identifier: Number(match[1]), path: match[2] } : null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** A parsed object is identified by its parser, kind and a digest of its JSON. */
export async function artifactLocator(
  parser: string,
  kind: string,
  json: string,
): Promise<string> {
  return `artifact:${parser}:${kind}:${await sha256Hex(json)}`;
}

/** Same as the path_key computed by the indexer for absolute_path. */
function pathKeyOf(absolutePath: string): string {
  const parts = absolutePath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length === 0 ? "/" : `/${parts.join("/")}`;
}

export function fileAnnotationTarget(
  evidenceId: number,
  partitionId: number,
  file: Pick<File, "id" | "identifier" | "absolute_path"> &
    Partial<Pick<File, "size" | "sig_mime" | "created" | "modified" | "accessed">>,
): AnnotationTarget {
  return {
    itemKind: "file",
    evidenceId,
    partitionId,
    itemRef: file.id,
    locator: fileLocator(file.identifier, file.absolute_path),
    label: file.absolute_path,
    snapshot: JSON.stringify({
      identifier: file.identifier,
      absolute_path: file.absolute_path,
      size: file.size ?? null,
      sig_mime: file.sig_mime ?? null,
      created: file.created ?? null,
      modified: file.modified ?? null,
      accessed: file.accessed ?? null,
    }),
  };
}

export type AnnotatableArtifact = {
  id: number;
  parser: string;
  kind: string;
  json: string;
  text?: string | null;
  file_id?: number | null;
  source_path?: string | null;
};

export function artifactLabel(object: AnnotatableArtifact): string {
  const text = object.text?.replace(/\s+/g, " ").trim();
  if (text) return `${object.kind}: ${text.length > 160 ? `${text.slice(0, 160)}…` : text}`;
  return `${object.parser} ${object.kind} #${object.id}`;
}

export async function artifactAnnotationTarget(
  evidenceId: number,
  partitionId: number,
  object: AnnotatableArtifact,
): Promise<AnnotationTarget> {
  return {
    itemKind: "artifact",
    evidenceId,
    partitionId,
    itemRef: object.id,
    locator: await artifactLocator(object.parser, object.kind, object.json),
    label: artifactLabel(object),
    // The JSON is kept so the object can be re-resolved after re-processing
    // and so the record that was tagged stays documented.
    snapshot: JSON.stringify({
      parser: object.parser,
      kind: object.kind,
      text: object.text ?? null,
      source_path: object.source_path ?? null,
      json: object.json,
    }),
  };
}

/* --------------------------- Item mutations -------------------------- */

async function findItemId(db: Database, target: AnnotationTarget): Promise<number | null> {
  const rows = await db.select<Array<{ id: number }>>(
    `SELECT id FROM annotated_items
     WHERE evidence_id = $1 AND partition_id = $2 AND item_kind = $3 AND locator = $4`,
    [target.evidenceId, target.partitionId, target.itemKind, target.locator],
  );
  return rows.length > 0 ? Number(rows[0].id) : null;
}

/** The first annotation keeps its label and snapshot; item_ref follows the current row. */
async function ensureItemId(db: Database, target: AnnotationTarget): Promise<number> {
  const rows = await db.select<Array<{ id: number }>>(
    `INSERT INTO annotated_items
       (evidence_id, partition_id, item_kind, item_ref, locator, label, snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (evidence_id, partition_id, item_kind, locator)
       DO UPDATE SET item_ref = excluded.item_ref
     RETURNING id`,
    [
      target.evidenceId,
      target.partitionId,
      target.itemKind,
      target.itemRef,
      target.locator,
      target.label,
      target.snapshot,
    ],
  );
  if (rows.length === 0) throw new Error("The annotated item could not be recorded.");
  return Number(rows[0].id);
}

/** Items exist only while they carry a tag or a comment. */
async function deleteItemIfEmpty(db: Database, itemId: number): Promise<void> {
  await db.execute(
    `DELETE FROM annotated_items
     WHERE id = $1
       AND NOT EXISTS (SELECT 1 FROM annotated_item_tags WHERE item_id = $1)
       AND NOT EXISTS (SELECT 1 FROM annotated_item_comments WHERE item_id = $1)`,
    [itemId],
  );
}

export async function getItemAnnotations(target: AnnotationTarget): Promise<ItemAnnotations> {
  const db = await getMainDb();
  const itemId = await findItemId(db, target);
  if (itemId == null) return { itemId: null, tags: [], comments: [] };

  const [tags, comments] = await Promise.all([
    db.select<InvestigationTag[]>(
      `SELECT t.id, t.case_id, t.name, t.color, t.created_at
       FROM annotated_item_tags it
       JOIN investigation_tags t ON t.id = it.tag_id
       WHERE it.item_id = $1
       ORDER BY t.name COLLATE NOCASE`,
      [itemId],
    ),
    db.select<AnnotationComment[]>(
      `SELECT id, item_id, body, created_at, updated_at
       FROM annotated_item_comments
       WHERE item_id = $1
       ORDER BY id`,
      [itemId],
    ),
  ]);
  return { itemId, tags, comments };
}

export async function listCaseTags(evidenceId: number): Promise<InvestigationTag[]> {
  const caseId = await caseIdForEvidence(evidenceId);
  const db = await getMainDb();
  return db.select<InvestigationTag[]>(
    `SELECT id, case_id, name, color, created_at
     FROM investigation_tags
     WHERE case_id = $1
     ORDER BY name COLLATE NOCASE`,
    [caseId],
  );
}

/** Assign a tag by name, creating it for the case when it does not exist yet. */
export async function addTagToItem(target: AnnotationTarget, rawName: string): Promise<void> {
  const name = normalizeTagName(rawName);
  if (!name) throw new Error("A tag name is required.");
  if (name.length > MAX_TAG_NAME_LENGTH) {
    throw new Error(`Tag names are limited to ${MAX_TAG_NAME_LENGTH} characters.`);
  }

  const caseId = await caseIdForEvidence(target.evidenceId);
  const db = await getMainDb();
  const countRows = await db.select<Array<{ count: number }>>(
    "SELECT COUNT(*) AS count FROM investigation_tags WHERE case_id = $1",
    [caseId],
  );
  const color = TAG_PALETTE[Number(countRows[0]?.count ?? 0) % TAG_PALETTE.length];
  await db.execute(
    `INSERT INTO investigation_tags (case_id, name, color)
     VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [caseId, name, color],
  );
  const tagRows = await db.select<Array<{ id: number }>>(
    `SELECT id FROM investigation_tags
     WHERE case_id = $1 AND name = $2 COLLATE NOCASE`,
    [caseId, name],
  );
  if (tagRows.length === 0) throw new Error(`The tag "${name}" could not be created.`);

  const itemId = await ensureItemId(db, target);
  await db.execute(
    "INSERT OR IGNORE INTO annotated_item_tags (item_id, tag_id) VALUES ($1, $2)",
    [itemId, Number(tagRows[0].id)],
  );
}

export async function removeTagFromItem(itemId: number, tagId: number): Promise<void> {
  const db = await getMainDb();
  await db.execute(
    "DELETE FROM annotated_item_tags WHERE item_id = $1 AND tag_id = $2",
    [itemId, tagId],
  );
  await deleteItemIfEmpty(db, itemId);
}

function validCommentBody(raw: string): string {
  const body = raw.trim();
  if (!body) throw new Error("A comment cannot be empty.");
  if (body.length > MAX_COMMENT_LENGTH) {
    throw new Error(`Comments are limited to ${MAX_COMMENT_LENGTH.toLocaleString()} characters.`);
  }
  return body;
}

export async function addItemComment(target: AnnotationTarget, rawBody: string): Promise<void> {
  const body = validCommentBody(rawBody);
  const db = await getMainDb();
  const itemId = await ensureItemId(db, target);
  await db.execute(
    "INSERT INTO annotated_item_comments (item_id, body) VALUES ($1, $2)",
    [itemId, body],
  );
}

export async function updateItemComment(commentId: number, rawBody: string): Promise<void> {
  const body = validCommentBody(rawBody);
  const db = await getMainDb();
  await db.execute(
    `UPDATE annotated_item_comments
     SET body = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE id = $1 AND body <> $2`,
    [commentId, body],
  );
}

export async function deleteItemComment(itemId: number, commentId: number): Promise<void> {
  const db = await getMainDb();
  await db.execute(
    "DELETE FROM annotated_item_comments WHERE id = $1 AND item_id = $2",
    [commentId, itemId],
  );
  await deleteItemIfEmpty(db, itemId);
}

/** Delete a tag from the case; items left without tags or comments are removed. */
export async function deleteTag(evidenceId: number, tagId: number): Promise<void> {
  const caseId = await caseIdForEvidence(evidenceId);
  const db = await getMainDb();
  await db.execute(
    "DELETE FROM investigation_tags WHERE id = $1 AND case_id = $2",
    [tagId, caseId],
  );
  await db.execute(
    `DELETE FROM annotated_items
     WHERE evidence_id IN (SELECT id FROM evidence WHERE case_id = $1)
       AND NOT EXISTS (SELECT 1 FROM annotated_item_tags it WHERE it.item_id = annotated_items.id)
       AND NOT EXISTS (SELECT 1 FROM annotated_item_comments c WHERE c.item_id = annotated_items.id)`,
    [caseId],
  );
}

/* ------------------------------ Queries ------------------------------ */

/** Tags and comment counts for the rows of one grid page, keyed by locator. */
export async function getAnnotationBadges(
  evidenceId: number,
  partitionId: number,
  itemKind: AnnotationItemKind,
  locators: string[],
): Promise<Map<string, AnnotationBadge>> {
  const badges = new Map<string, AnnotationBadge>();
  const unique = Array.from(new Set(locators));
  if (unique.length === 0) return badges;

  const db = await getMainDb();
  for (const part of chunks(unique)) {
    const rows = await db.select<
      Array<{
        locator: string;
        comment_count: number;
        tag_id: number | null;
        case_id: number | null;
        name: string | null;
        color: InvestigationTagColor | null;
        created_at: string | null;
      }>
    >(
      `SELECT ai.locator,
              (SELECT COUNT(*) FROM annotated_item_comments c WHERE c.item_id = ai.id) AS comment_count,
              t.id AS tag_id, t.case_id, t.name, t.color, t.created_at
       FROM annotated_items ai
       LEFT JOIN annotated_item_tags it ON it.item_id = ai.id
       LEFT JOIN investigation_tags t ON t.id = it.tag_id
       WHERE ai.evidence_id = $1 AND ai.partition_id = $2 AND ai.item_kind = $3
         AND ai.locator IN (${placeholders(part.length, 4)})
       ORDER BY t.name COLLATE NOCASE`,
      [evidenceId, partitionId, itemKind, ...part],
    );
    for (const row of rows) {
      const badge = badges.get(row.locator) ?? {
        tags: [],
        commentCount: Number(row.comment_count ?? 0),
      };
      if (row.tag_id != null && row.name != null) {
        badge.tags.push({
          id: Number(row.tag_id),
          case_id: Number(row.case_id),
          name: row.name,
          color: row.color ?? "default",
          created_at: row.created_at ?? "",
        });
      }
      badges.set(row.locator, badge);
    }
  }
  return badges;
}

export async function listTagSummaries(
  evidenceId: number,
  partitionId: number,
): Promise<InvestigationTagSummary[]> {
  const caseId = await caseIdForEvidence(evidenceId);
  const db = await getMainDb();
  const rows = await db.select<InvestigationTagSummary[]>(
    `SELECT t.id, t.case_id, t.name, t.color, t.created_at, COUNT(ai.id) AS item_count
     FROM investigation_tags t
     LEFT JOIN annotated_item_tags it ON it.tag_id = t.id
     LEFT JOIN annotated_items ai
       ON ai.id = it.item_id AND ai.evidence_id = $2 AND ai.partition_id = $3
     WHERE t.case_id = $1
     GROUP BY t.id
     ORDER BY t.name COLLATE NOCASE`,
    [caseId, evidenceId, partitionId],
  );
  return rows.map((row) => ({ ...row, item_count: Number(row.item_count) }));
}

/** Items carrying at least one tag or comment in one evidence partition. */
export async function countAnnotatedItems(
  evidenceId: number,
  partitionId: number,
): Promise<number> {
  const db = await getMainDb();
  const rows = await db.select<Array<{ count: number }>>(
    "SELECT COUNT(*) AS count FROM annotated_items WHERE evidence_id = $1 AND partition_id = $2",
    [evidenceId, partitionId],
  );
  return Number(rows[0]?.count ?? 0);
}

type StoredItem = Omit<
  AnnotatedItemRow,
  | "tags"
  | "resolution"
  | "current_ref"
  | "file_id"
  | "file_identifier"
  | "file_path"
  | "file_size"
  | "sig_mime"
  | "artifact_parser"
  | "artifact_kind"
>;

type FileRecord = {
  id: number;
  partition_id: number;
  identifier: number;
  absolute_path: string;
  size: number;
  sig_mime: string | null;
};

const FILE_RECORD_COLUMNS = "id, partition_id, identifier, absolute_path, size, sig_mime";

/**
 * Annotated items of one evidence partition (optionally one tag), resolved
 * against the current evidence database. Items found again only through
 * their stable identity get their recorded row id refreshed.
 */
export async function listAnnotatedItems(
  evidenceId: number,
  partitionId: number,
  tagId: number | null,
): Promise<{ rows: AnnotatedItemRow[]; truncated: boolean }> {
  const db = await getMainDb();
  const params: Array<number> = [evidenceId, partitionId];
  let tagFilter = "";
  if (tagId != null) {
    params.push(tagId);
    tagFilter = `AND EXISTS (
      SELECT 1 FROM annotated_item_tags f WHERE f.item_id = ai.id AND f.tag_id = $3
    )`;
  }
  params.push(MAX_LISTED_ITEMS + 1);
  const stored = await db.select<StoredItem[]>(
    `SELECT ai.id, ai.item_kind, ai.partition_id, ai.item_ref, ai.locator, ai.label,
            ai.snapshot, ai.created_at,
            (SELECT COUNT(*) FROM annotated_item_comments c WHERE c.item_id = ai.id) AS comment_count,
            (SELECT c.body FROM annotated_item_comments c
              WHERE c.item_id = ai.id ORDER BY c.id DESC LIMIT 1) AS latest_comment,
            (SELECT COALESCE(c.updated_at, c.created_at) FROM annotated_item_comments c
              WHERE c.item_id = ai.id ORDER BY c.id DESC LIMIT 1) AS latest_comment_at
     FROM annotated_items ai
     WHERE ai.evidence_id = $1 AND ai.partition_id = $2 ${tagFilter}
     ORDER BY ai.id DESC
     LIMIT $${params.length}`,
    params,
  );
  const truncated = stored.length > MAX_LISTED_ITEMS;
  const items = stored.slice(0, MAX_LISTED_ITEMS).map((item) => ({
    ...item,
    id: Number(item.id),
    item_ref: Number(item.item_ref),
    partition_id: Number(item.partition_id),
    comment_count: Number(item.comment_count),
  }));
  if (items.length === 0) return { rows: [], truncated };

  const tagsByItem = new Map<number, InvestigationTag[]>();
  for (const part of chunks(items.map((item) => item.id))) {
    const tagRows = await db.select<Array<InvestigationTag & { item_id: number }>>(
      `SELECT it.item_id, t.id, t.case_id, t.name, t.color, t.created_at
       FROM annotated_item_tags it
       JOIN investigation_tags t ON t.id = it.tag_id
       WHERE it.item_id IN (${placeholders(part.length, 1)})
       ORDER BY t.name COLLATE NOCASE`,
      part,
    );
    for (const { item_id, ...tag } of tagRows) {
      const list = tagsByItem.get(Number(item_id)) ?? [];
      list.push(tag);
      tagsByItem.set(Number(item_id), list);
    }
  }

  const evidenceDb = await getEvidenceDb(evidenceId);
  const resolvedFiles = await resolveFileItems(
    evidenceDb,
    evidenceId,
    partitionId,
    items.filter((item) => item.item_kind === "file"),
  );
  const resolvedArtifacts = await resolveArtifactItems(
    evidenceDb,
    evidenceId,
    partitionId,
    items.filter((item) => item.item_kind === "artifact"),
  );

  // Refresh row ids of relocated items so the next lookup is direct.
  const relocated = items.flatMap((item) => {
    const resolution =
      item.item_kind === "file" ? resolvedFiles.get(item.id) : resolvedArtifacts.get(item.id);
    return resolution?.resolution === "relocated" && resolution.currentRef != null
      ? [{ id: item.id, ref: resolution.currentRef }]
      : [];
  });
  for (const { id, ref } of relocated) {
    await db.execute("UPDATE annotated_items SET item_ref = $2 WHERE id = $1", [id, ref]);
  }

  const rows = items.map<AnnotatedItemRow>((item) => {
    const tags = tagsByItem.get(item.id) ?? [];
    if (item.item_kind === "file") {
      const match = resolvedFiles.get(item.id);
      return {
        ...item,
        tags,
        resolution: match?.resolution ?? "unresolved",
        current_ref: match?.currentRef ?? null,
        file_id: match?.file?.id ?? null,
        file_identifier: match?.file?.identifier ?? null,
        file_path: match?.file?.absolute_path ?? parseFileLocator(item.locator)?.path ?? null,
        file_size: match?.file?.size ?? null,
        sig_mime: match?.file?.sig_mime ?? null,
        artifact_parser: null,
        artifact_kind: null,
      };
    }
    const match = resolvedArtifacts.get(item.id);
    const snapshot = parseSnapshot(item.snapshot);
    return {
      ...item,
      tags,
      resolution: match?.resolution ?? "unresolved",
      current_ref: match?.currentRef ?? null,
      file_id: match?.file?.id ?? null,
      file_identifier: match?.file?.identifier ?? null,
      file_path: match?.file?.absolute_path ?? stringField(snapshot, "source_path"),
      file_size: match?.file?.size ?? null,
      sig_mime: match?.file?.sig_mime ?? null,
      artifact_parser: stringField(snapshot, "parser"),
      artifact_kind: stringField(snapshot, "kind"),
    };
  });
  return { rows, truncated };
}

type Resolution = {
  resolution: "resolved" | "relocated";
  currentRef: number;
  file: FileRecord | null;
};

async function resolveFileItems(
  db: Database,
  evidenceId: number,
  partitionId: number,
  items: StoredItem[],
): Promise<Map<number, Resolution>> {
  const result = new Map<number, Resolution>();
  const wanted = items.flatMap((item) => {
    const locator = parseFileLocator(item.locator);
    return locator ? [{ item, ...locator }] : [];
  });
  const sameRecord = (file: FileRecord, want: { identifier: number; path: string }) =>
    Number(file.partition_id) === partitionId &&
    Number(file.identifier) === want.identifier &&
    file.absolute_path === want.path;

  const byId = new Map<number, FileRecord>();
  for (const part of chunks(wanted.map((want) => want.item.item_ref))) {
    const rows = await db.select<FileRecord[]>(
      `SELECT ${FILE_RECORD_COLUMNS} FROM system_files
       WHERE evidence_id = $1 AND id IN (${placeholders(part.length, 2)})`,
      [evidenceId, ...part],
    );
    for (const row of rows) byId.set(Number(row.id), row);
  }

  const missing: typeof wanted = [];
  for (const want of wanted) {
    const file = byId.get(want.item.item_ref);
    if (file && sameRecord(file, want)) {
      result.set(want.item.id, { resolution: "resolved", currentRef: Number(file.id), file });
    } else {
      missing.push(want);
    }
  }

  // Re-processing regenerates ids: look the file up by path and native id.
  for (const part of chunks(missing)) {
    const keys = Array.from(new Set(part.map((want) => pathKeyOf(want.path))));
    const rows = await db.select<FileRecord[]>(
      `SELECT ${FILE_RECORD_COLUMNS} FROM system_files
       WHERE evidence_id = $1 AND partition_id = $2
         AND path_key IN (${placeholders(keys.length, 3)})`,
      [evidenceId, partitionId, ...keys],
    );
    for (const want of part) {
      const file = rows.find((row) => sameRecord(row, want));
      if (file) {
        result.set(want.item.id, { resolution: "relocated", currentRef: Number(file.id), file });
      }
    }
  }
  return result;
}

type ObjectRecord = {
  id: number;
  partition_id: number;
  parser: string;
  kind: string;
  json: string;
  file_id: number | null;
};

async function resolveArtifactItems(
  db: Database,
  evidenceId: number,
  partitionId: number,
  items: StoredItem[],
): Promise<Map<number, Resolution>> {
  const result = new Map<number, Resolution>();
  if (items.length === 0) return result;
  const objectIds = new Map<number, number>();

  const byId = new Map<number, ObjectRecord>();
  for (const part of chunks(items.map((item) => item.item_ref))) {
    const rows = await db.select<ObjectRecord[]>(
      `SELECT id, partition_id, parser, kind, json, file_id FROM artifact_objects
       WHERE evidence_id = $1 AND id IN (${placeholders(part.length, 2)})`,
      [evidenceId, ...part],
    );
    for (const row of rows) byId.set(Number(row.id), row);
  }

  const missing: Array<{ item: StoredItem; parser: string; kind: string; json: string }> = [];
  for (const item of items) {
    const object = byId.get(item.item_ref);
    if (
      object &&
      Number(object.partition_id) === partitionId &&
      (await artifactLocator(object.parser, object.kind, object.json)) === item.locator
    ) {
      objectIds.set(item.id, Number(object.id));
      result.set(item.id, { resolution: "resolved", currentRef: Number(object.id), file: null });
      continue;
    }
    const snapshot = parseSnapshot(item.snapshot);
    const parser = stringField(snapshot, "parser");
    const kind = stringField(snapshot, "kind");
    const json = stringField(snapshot, "json");
    if (parser && kind && json != null) missing.push({ item, parser, kind, json });
  }

  // Re-processing regenerates ids: match the recorded object JSON exactly.
  const groups = new Map<string, typeof missing>();
  for (const want of missing) {
    const key = `${want.parser}\u0000${want.kind}`;
    const group = groups.get(key);
    if (group) group.push(want);
    else groups.set(key, [want]);
  }
  for (const group of groups.values()) {
    for (const part of chunks(group, 100)) {
      const jsons = Array.from(new Set(part.map((want) => want.json)));
      const rows = await db.select<ObjectRecord[]>(
        `SELECT id, partition_id, parser, kind, json, file_id FROM artifact_objects
         WHERE evidence_id = $1 AND partition_id = $2 AND parser = $3 AND kind = $4
           AND json IN (${placeholders(jsons.length, 5)})`,
        [evidenceId, partitionId, part[0].parser, part[0].kind, ...jsons],
      );
      for (const want of part) {
        const object = rows.find((row) => row.json === want.json);
        if (!object) continue;
        byId.set(Number(object.id), object);
        objectIds.set(want.item.id, Number(object.id));
        result.set(want.item.id, {
          resolution: "relocated",
          currentRef: Number(object.id),
          file: null,
        });
      }
    }
  }

  // Source file of each resolved object, for "open source file".
  const fileIds = Array.from(
    new Set(
      Array.from(objectIds.values()).flatMap((id) => {
        const fileId = byId.get(id)?.file_id;
        return fileId == null ? [] : [Number(fileId)];
      }),
    ),
  );
  const files = new Map<number, FileRecord>();
  for (const part of chunks(fileIds)) {
    const rows = await db.select<FileRecord[]>(
      `SELECT ${FILE_RECORD_COLUMNS} FROM system_files
       WHERE evidence_id = $1 AND id IN (${placeholders(part.length, 2)})`,
      [evidenceId, ...part],
    );
    for (const row of rows) files.set(Number(row.id), row);
  }
  for (const [itemId, objectId] of objectIds) {
    const resolution = result.get(itemId);
    const fileId = byId.get(objectId)?.file_id;
    if (resolution && fileId != null) resolution.file = files.get(Number(fileId)) ?? null;
  }
  return result;
}

function parseSnapshot(snapshot: string | null): Record<string, unknown> | null {
  if (!snapshot) return null;
  try {
    const parsed = JSON.parse(snapshot);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" ? value : null;
}
