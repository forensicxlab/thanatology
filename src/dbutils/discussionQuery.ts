import type { GridFilterModel, GridSortModel } from "@mui/x-data-grid-pro";

export const DISCUSSION_PAGE_SIZES = [25, 50, 100, 200];
export const CHAT_MESSAGE_KIND = "mobile.communication.message";
export const CHAT_EVENT_KIND = "signal.expiration_timer_update";
export const CHAT_ITEM_KINDS = `'${CHAT_MESSAGE_KIND}', '${CHAT_EVENT_KIND}'`;
const CHAT_ID = `COALESCE(NULLIF(json_extract(ao.json,'$.conversation.id'),''), NULLIF(json_extract(ao.json,'$.chat.id'),''), 'unknown')`;
/** An acquired source store is part of identity for every application, not just Signal. */
export const CHAT_CONVERSATION_KEY = `json_array(ao.parser, COALESCE(json_extract(ao.json,'$.source.path'),CAST(ao.artifact_id AS TEXT)), ${CHAT_ID})`;
export const CHAT_TS = `CAST(json_extract(ao.json,'$.timestamps.message.unix_ms') AS INTEGER)`;
const flag = (key: string) => `json_type(ao.json,'$.state.${key}')`;
const incoming = `json_extract(ao.json,'$.direction')='incoming'`;
const outgoing = `json_extract(ao.json,'$.direction')='outgoing'`;
export const CHAT_RECEIPT = `CASE
  WHEN ao.kind='${CHAT_EVENT_KIND}' OR COALESCE(NULLIF(json_extract(ao.json,'$.details.message.type_family'),''),NULLIF(json_extract(ao.json,'$.details.message.content_kind'),'')) IN ('service_or_system','reaction') THEN 'System event'
  WHEN ${incoming} AND ${flag("read")}='true' THEN 'Read locally'
  WHEN ${incoming} AND ${flag("read")}='false' THEN 'Unread locally'
  WHEN ${incoming} THEN 'Read state unknown'
  WHEN ${outgoing} AND ${flag("read")}='true' THEN 'Read'
  WHEN ${outgoing} AND ${flag("delivered")}='true' THEN 'Delivered'
  WHEN ${outgoing} AND ${flag("delivered")}='false' THEN 'No delivery confirmation'
  WHEN ${outgoing} THEN 'Receipt unknown'
  ELSE 'State unknown' END`;

export const CHAT_PROJECTION = `
  ao.id AS id, ao.artifact_id AS artifact_id, ao.kind AS record_kind,
  CAST(json_extract(ao.json,'$.source.rowid') AS TEXT) AS message_rowid,
  ${CHAT_CONVERSATION_KEY} AS conversation_id, ${CHAT_TS} AS timestamp_ms,
  json_extract(ao.json,'$.direction') AS direction,
  COALESCE(NULLIF(json_extract(ao.json,'$.body'),''), NULLIF(ao.text,'')) AS text,
  COALESCE(NULLIF(json_extract(ao.json,'$.sender.display_name'),''), NULLIF(json_extract(ao.json,'$.sender.id'),''), json_extract(ao.json,'$.actor.service_id')) AS sender,
  json_extract(ao.json,'$.sender.id') AS sender_jid, NULL AS recipient_jid,
  CASE WHEN ao.kind='${CHAT_EVENT_KIND}' THEN 'service_or_system' ELSE COALESCE(
    NULLIF(json_extract(ao.json,'$.details.message.type_family'),''),
    NULLIF(json_extract(ao.json,'$.details.message.content_kind'),''),
    CASE WHEN json_extract(ao.json,'$.has_attachments')=1 THEN 'media' ELSE 'text' END) END AS type_family,
  CAST(json_extract(ao.json,'$.details.message.type_code') AS INTEGER) AS type_code,
  CAST(json_extract(ao.json,'$.details.message.status_code') AS INTEGER) AS status_code,
  ${CHAT_RECEIPT} AS receipt_status,
  json_extract(ao.json,'$.details.media.local_path') AS media_path,
  CAST(json_extract(ao.json,'$.details.media.file_size') AS INTEGER) AS media_file_size,
  json_extract(ao.json,'$.details.media.mime_type') AS media_mime, NULL AS media_url,
  json_extract(ao.json,'$.source.path') AS source_path,
  json_extract(ao.json,'$.app.label') AS app_label, ao.parser AS parser, ao.json AS json_raw`;

const fields: Record<string, "text" | "number" | "date"> = {
  timestamp_ms: "date", direction: "text", sender: "text", text: "text", type_family: "text",
  receipt_status: "text", media_path: "text", type_code: "number", status_code: "number",
};
const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");
const utcDate = (value: unknown): number => {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value !== "string" || !value.trim()) throw new Error("Enter a valid UTC timestamp for the conversation filter.");
  const input = value.trim();
  const ms = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(input) ? input : `${input}Z`);
  if (!Number.isFinite(ms)) throw new Error("Enter a valid UTC timestamp for the conversation filter.");
  return ms;
};

/** Bound values and whitelisted aliases only: grid input never becomes SQL syntax. */
export function discussionTableQuery(filter: GridFilterModel | undefined, sort: GridSortModel | undefined, parameters: unknown[]) {
  const bind = (value: unknown) => { parameters.push(value); return `$${parameters.length}`; };
  const predicates: string[] = [];
  for (const item of filter?.items ?? []) {
    const operator = item.operator;
    if (operator !== "isEmpty" && operator !== "isNotEmpty" && (item.value == null || item.value === "" || (Array.isArray(item.value) && !item.value.length))) continue;
    if (!Object.prototype.hasOwnProperty.call(fields, item.field)) throw new Error(`Unsupported conversation filter field: ${item.field}`);
    const column = item.field;
    const kind = fields[column];
    if (operator === "isEmpty" || operator === "isNotEmpty") {
      predicates.push(`(${column} IS ${operator === "isEmpty" ? "" : "NOT "}NULL${kind === "text" ? ` ${operator === "isEmpty" ? "OR" : "AND"} ${column} ${operator === "isEmpty" ? "=" : "!="} ''` : ""})`);
      continue;
    }
    if (kind === "date") {
      const start = Math.floor(utcDate(item.value) / 60000) * 60000;
      if (operator === "is" || operator === "not") {
        // MUI's datetime input normally has minute precision; keep its whole displayed interval.
        const precision = 60000;
        predicates.push(`${operator === "not" ? "NOT " : ""}(${column} >= ${bind(start)} AND ${column} < ${bind(start + precision)})`);
      } else {
        const op = ({ after: ">", onOrAfter: ">=", before: "<", onOrBefore: "<=" } as Record<string, string>)[operator];
        if (!op) throw new Error(`Unsupported timestamp filter: ${operator}`);
        predicates.push(`${column} ${op} ${bind(start)}`);
      }
      continue;
    }
    if (operator === "isAnyOf") {
      if (!Array.isArray(item.value)) throw new Error("Select one or more filter values.");
      const values = item.value.map((value: unknown) => kind === "number" ? Number(value) : String(value).toLowerCase());
      if (kind === "number" && values.some(value => typeof value !== "number" || !Number.isFinite(value))) throw new Error("Enter valid numeric filter values.");
      predicates.push(`${kind === "text" ? `LOWER(COALESCE(${column},''))` : column} IN (${values.map(bind).join(",")})`);
      continue;
    }
    if (kind === "number") {
      if (!["=", "!=", ">", ">=", "<", "<="].includes(operator)) throw new Error(`Unsupported numeric filter: ${operator}`);
      const value = Number(item.value);
      if (!Number.isFinite(value)) throw new Error("Enter a valid number for the conversation filter.");
      predicates.push(`${column} ${operator} ${bind(value)}`);
      continue;
    }
    const value = String(item.value).toLowerCase();
    const columnText = `LOWER(COALESCE(${column},''))`;
    if (["equals", "is", "doesNotEqual", "not"].includes(operator)) {
      predicates.push(`${columnText} ${["doesNotEqual", "not"].includes(operator) ? "!=" : "="} ${bind(value)}`);
    } else if (["contains", "doesNotContain", "startsWith", "endsWith"].includes(operator)) {
      const pattern = `${operator === "startsWith" ? "" : "%"}${escapeLike(value)}${operator === "endsWith" ? "" : "%"}`;
      predicates.push(`${columnText} ${operator === "doesNotContain" ? "NOT " : ""}LIKE ${bind(pattern)} ESCAPE '\\'`);
    } else throw new Error(`Unsupported conversation text filter: ${operator}`);
  }
  const where: string[] = [];
  if (predicates.length) where.push(`(${predicates.join(filter?.logicOperator === "or" ? " OR " : " AND ")})`);
  const quick = (filter?.quickFilterValues ?? []).filter(value => String(value).trim());
  if (quick.length) {
    const terms = quick.map(value => {
      const parameter = bind(`%${escapeLike(String(value).toLowerCase())}%`);
      return `(${["text", "sender", "direction", "type_family", "receipt_status"].map(column => `LOWER(COALESCE(${column},'')) LIKE ${parameter} ESCAPE '\\'`).join(" OR ")})`;
    });
    where.push(`(${terms.join(filter?.quickFilterLogicOperator === "or" ? " OR " : " AND ")})`);
  }
  const order: string[] = [];
  for (const item of sort ?? []) {
    if (!Object.prototype.hasOwnProperty.call(fields, item.field)) throw new Error(`Unsupported conversation sort field: ${item.field}`);
    if (item.sort === "asc" || item.sort === "desc") order.push(`${item.field} ${item.sort.toUpperCase()}`);
  }
  if (!order.length) order.push("timestamp_ms ASC");
  order.push("id ASC");
  return { where: where.length ? where.join(" AND ") : "1", order: order.join(", ") };
}

export function discussionPagination(page: number, pageSize: number) {
  const size = DISCUSSION_PAGE_SIZES.includes(pageSize) ? pageSize : pageSize > 200 ? 200 : 50;
  const safePage = Number.isSafeInteger(page) && page >= 0 && Number.isSafeInteger(page * size) ? page : 0;
  return { page: size !== pageSize ? 0 : safePage, pageSize: size };
}
