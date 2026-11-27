import type { DiscussionMessageRow } from "./types";

type RecordValue = Record<string, unknown>;
export type ReceiptKind = "read" | "delivered" | "local_read" | "local_unread" | "unconfirmed" | "unknown" | "system";
export interface MessageReceipt {
  kind: ReceiptKind;
  label: string;
  description: string;
}
export interface DiscussionPresentation {
  system: boolean;
  read: boolean | null;
  delivered: boolean | null;
  deleted: boolean | null;
  receipt: MessageReceipt;
  poll: { question: string; options: string[]; multiple: boolean | null } | null;
  quote: { text: string | null; author: string | null } | null;
  reactions: { emoji: string; actor: string | null; timestamp: string | null }[];
  revisions: { body: string | null; timestamp: string | null; readCode: number | null }[];
  notices: string[];
  warnings: string[];
  source: RecordValue;
  sent: string | null;
  received: string | null;
  expirySeconds: number | null;
  expirationStart: string | null;
  rawStatus: number | null;
  nativeCodes: { label: string; value: number }[];
}
export type DiscussionMessageView = DiscussionMessageRow & {
  presentation: DiscussionPresentation;
  receipt_status: string;
};

const object = (value: unknown): RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const text = (value: unknown): string | null => typeof value === "string" && value.length > 0 ? value : null;
const bool = (value: unknown): boolean | null => typeof value === "boolean" ? value : null;
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

export function recordedTimestamp(value: unknown): string | null {
  const stamp = object(value);
  if (typeof stamp.rfc3339 === "string") return stamp.rfc3339;
  const ms = number(stamp.unix_ms);
  if (ms === null) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function recordedDuration(seconds: number): string {
  if (seconds === 0) return "disabled";
  for (const [unit, size] of [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]] as const) {
    if (seconds >= size && seconds % size === 0) {
      const amount = seconds / size;
      return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
    }
  }
  return `${seconds} seconds`;
}

/** Only canonical parser flags establish receipt state. Never infer it from dates or app status codes. */
export function messageReceipt(direction: string | null, read: boolean | null, delivered: boolean | null, system = false): MessageReceipt {
  if (system) return { kind: "system", label: "System event", description: "A recorded conversation event; message receipts do not apply." };
  if (direction === "incoming") {
    if (read === true) return { kind: "local_read", label: "Read locally", description: "The acquired device records this incoming message as read. This is not a receipt from another recipient." };
    if (read === false) return { kind: "local_unread", label: "Unread locally", description: "The acquired device records this incoming message as unread." };
    return { kind: "unknown", label: "Read state unknown", description: "No local read flag is available in the parsed record." };
  }
  if (direction === "outgoing") {
    if (read === true) return { kind: "read", label: "Read", description: "The parser records read=true for this outgoing message. Receipts describe the parsed current revision." };
    if (delivered === true) return { kind: "delivered", label: "Delivered", description: "Delivery confirmation is recorded. There is no affirmative read receipt here; this does not establish that the message is unread." };
    if (delivered === false) return { kind: "unconfirmed", label: "No delivery confirmation", description: "The recorded state contains no delivery confirmation. This does not prove delivery failure." };
    return { kind: "unknown", label: "Receipt unknown", description: "The parser could not establish recipient receipt state. Missing receipts and an unidentified owner remain unknown." };
  }
  return { kind: "unknown", label: "State unknown", description: "Message direction is unknown; recipient receipt semantics cannot be established." };
}

/** App-specific structured content is adapted here; the acquired/parsed JSON remains untouched. */
export function presentDiscussionMessage(row: DiscussionMessageRow): DiscussionMessageView {
  const warnings: string[] = [];
  let record: RecordValue = {};
  try {
    const decoded: unknown = JSON.parse(row.json_raw ?? "null");
    record = object(decoded);
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) warnings.push("The parsed record is not a JSON object.");
  } catch {
    warnings.push("Structured details could not be decoded. Available message fields and the original record are retained.");
  }
  const details = object(record.details);
  const message = object(details.message);
  const state = object(record.state);
  const source = object(record.source);
  const timestamps = object(record.timestamps);
  const system = row.record_kind === "signal.expiration_timer_update" || row.type_family === "service_or_system" || row.type_family === "reaction";
  const read = bool(state.read);
  const delivered = bool(state.delivered);
  const deleted = bool(state.deleted);
  const notices: string[] = [];
  if (deleted === true) notices.push(message.deleted_for_everyone === true ? "Deleted for everyone" : "Deleted (recorded)");
  if (message.is_erased === true) notices.push("Content erased");
  if (message.is_view_once === true) notices.push("View-once message");
  const timer = number(system ? record.expire_timer_seconds : message.expire_timer);
  const expirySeconds = timer !== null && timer >= 0 ? timer : null;
  if (!system && expirySeconds !== null && expirySeconds > 0) notices.push(`Disappearing: ${recordedDuration(expirySeconds)}`);
  if (Array.isArray(details.errors) && details.errors.length > 0) notices.push("Recorded delivery errors — inspect the record");
  if (["read", "delivered", "deleted"].some(key => state[key] != null && bool(state[key]) === null)) warnings.push("Some receipt flags have an unrecognized type; they remain unknown.");

  let poll: DiscussionPresentation["poll"] = null;
  let quote: DiscussionPresentation["quote"] = null;
  const reactions: DiscussionPresentation["reactions"] = [];
  const revisions: DiscussionPresentation["revisions"] = [];
  const nativeCodes: DiscussionPresentation["nativeCodes"] = [];
  if (row.parser === "desktop_signal") {
    for (const [key, label] of [["seen_status", "App seen code"], ["read_status", "App read code"], ["revision_read_status", "Revision read code"]] as const) {
      const value = number(message[key]);
      if (value !== null) nativeCodes.push({ label, value });
    }
    if (details.poll != null) {
      const value = object(details.poll);
      const options = Array.isArray(value.options) ? value.options : [];
      poll = {
        question: text(value.question) ?? "Poll question unavailable",
        options: options.map((option, index) => {
          if (typeof option === "string") return option;
          warnings.push(`Poll option ${index + 1} has an unrecognized format; inspect the parsed JSON.`);
          return `Option ${index + 1} (unrecognized format)`;
        }),
        multiple: bool(value.allowMultiple),
      };
      if (!Array.isArray(value.options)) warnings.push("Poll options are unavailable or malformed.");
    }
    if (details.quote != null) {
      const value = object(details.quote);
      quote = { text: text(value.text), author: text(value.authorAci) ?? text(value.authorUuid) ?? text(value.author) };
      if (Object.keys(value).length === 0) warnings.push("Quoted-message details have an unrecognized format.");
    }
    for (const field of ["reactions", "edit_history"] as const) {
      if (details[field] != null && !Array.isArray(details[field])) warnings.push(`${field} has an unrecognized format; inspect the parsed JSON.`);
      if (!Array.isArray(details[field])) continue;
      for (const entry of details[field]) {
        const value = object(entry);
        if (field === "reactions") {
          const emoji = text(value.emoji);
          if (emoji) reactions.push({ emoji, actor: text(value.from_conversation_id), timestamp: recordedTimestamp(value.timestamp) });
          else warnings.push("A reaction has no interpretable emoji; its record is retained in JSON.");
        } else if (Object.keys(value).length > 0) {
          revisions.push({ body: text(value.body), timestamp: recordedTimestamp(value.sent), readCode: number(value.read_status) });
        } else warnings.push("An edit-history entry has an unrecognized format.");
      }
    }
  }
  const receipt = messageReceipt(row.direction, read, delivered, system);
  if (row.parser === "desktop_signal" && receipt.kind === "read") {
    receipt.description += " For Signal groups this means at least one recipient, not every member.";
  }
  return {
    ...row,
    receipt_status: receipt.label,
    presentation: {
      system, read, delivered, deleted, receipt, poll, quote, reactions, revisions,
      notices, warnings: [...new Set(warnings)], source,
      sent: recordedTimestamp(timestamps.sent), received: recordedTimestamp(timestamps.received),
      expirySeconds, expirationStart: recordedTimestamp(message.expiration_start), rawStatus: row.status_code, nativeCodes,
    },
  };
}
