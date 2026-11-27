import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { presentDiscussionMessage, recordedTimestamp } from "../src/dbutils/discussionModel.ts";
import { CHAT_PROJECTION, CHAT_CONVERSATION_KEY, CHAT_ITEM_KINDS, discussionTableQuery, discussionPagination } from "../src/dbutils/discussionQuery.ts";

const envelope = (overrides = {}) => ({
  schema: "chat.v1", body: "A recorded message", direction: "outgoing", state: {},
  conversation: { id: "thread", display_name: "Synthetic group", participants: [] },
  source: { path: "/home/test/.config/Signal/sql/db.sqlite", rowid: 1, table: "messages" },
  timestamps: { message: { unix_ms: 0 } }, details: {}, ...overrides,
});
const row = (value, overrides = {}) => ({
  id: 1, artifact_id: 1, parser: "desktop_signal", record_kind: "mobile.communication.message",
  message_rowid: "1", conversation_id: "thread", timestamp_ms: 0, direction: value.direction,
  text: value.body, type_family: "message", status_code: null, attachments: [], json_raw: JSON.stringify(value), ...overrides,
});
const present = (value, overrides) => presentDiscussionMessage(row(value, overrides));

test("polls retain options and selection mode without fabricating votes", () => {
  const record = envelope({ body: null, details: { poll: { question: "Which option?", options: ["First", "Second"], allowMultiple: true } } });
  const view = present(record, { text: "Which option?", type_family: "poll" });
  assert.deepEqual(view.presentation.poll, { question: "Which option?", options: ["First", "Second"], multiple: true });
  assert.equal(view.json_raw, JSON.stringify(record));
  assert.equal(view.presentation.poll.votes, undefined);
});

test("receipt absence, false, local reads and recipient confirmations remain distinct", () => {
  assert.equal(present(envelope()).receipt_status, "Receipt unknown");
  assert.equal(present(envelope({ state: { read: false, delivered: true } })).receipt_status, "Delivered");
  assert.equal(present(envelope({ state: { read: null, delivered: false } })).receipt_status, "No delivery confirmation");
  assert.equal(present(envelope({ direction: "incoming", state: { read: true } })).receipt_status, "Read locally");
  assert.equal(present(envelope({ direction: "incoming", state: { read: false } })).receipt_status, "Unread locally");
  const group = present(envelope({ state: { read: true, delivered: true } }));
  assert.equal(group.receipt_status, "Read");
  assert.match(group.presentation.receipt.description, /at least one recipient/);
  const uncertain = present(envelope({ timestamps: { sent: { unix_ms: 123 } }, details: { send_state_by_conversation_id: { owner: { status: "Read" } } } }), { status_code: 5 });
  assert.equal(uncertain.receipt_status, "Receipt unknown");
  assert.equal(uncertain.presentation.rawStatus, 5);
  assert.equal(present(envelope({ direction: null, state: { read: true } })).receipt_status, "State unknown");
});

test("quotes, reactions and revisions preserve the current body and their recorded attribution", () => {
  const result = present(envelope({ details: {
    quote: { text: "Quoted text", authorAci: "recorded-author" },
    reactions: [{ emoji: "👍", from_conversation_id: "actor", timestamp: { unix_ms: 0 } }],
    edit_history: [{ body: "Previous text", sent: { rfc3339: "2026-01-01T00:00:00Z" }, read_status: 1 }],
  } }));
  assert.equal(result.text, "A recorded message");
  assert.equal(result.presentation.quote.text, "Quoted text");
  assert.equal(result.presentation.reactions[0].actor, "actor");
  assert.equal(result.presentation.revisions[0].body, "Previous text");
  assert.equal(result.presentation.revisions[0].readCode, 1);
});

test("erased, deleted, view-once and expiry observations never erase recovered text", () => {
  const record = envelope({ state: { deleted: true }, details: { message: { deleted_for_everyone: true, is_erased: true, is_view_once: true, expire_timer: 30 } } });
  const result = present(record);
  assert.deepEqual(result.presentation.notices, ["Deleted for everyone", "Content erased", "View-once message", "Disappearing: 30 seconds"]);
  assert.equal(result.text, record.body);
  assert.equal(result.presentation.expirationStart, null);
  const event = present(envelope({ expire_timer_seconds: 0 }), { record_kind: "signal.expiration_timer_update", direction: null, type_family: "service_or_system" });
  assert.equal(event.presentation.system, true);
  assert.equal(event.receipt_status, "System event");
  assert.equal(event.presentation.expirySeconds, 0);
});

test("malformed structured data remains inspectable without discarding recoverable fields", () => {
  const broken = presentDiscussionMessage(row(envelope(), { json_raw: "{broken-json" }));
  assert.equal(broken.text, "A recorded message");
  assert.equal(broken.json_raw, "{broken-json");
  assert.ok(broken.presentation.warnings.length);
  const record = envelope({ state: { read: 1, delivered: "true" }, details: { poll: { options: ["Valid", { odd: true }] }, reactions: [false], edit_history: [null] } });
  const unknown = present(record);
  assert.equal(unknown.receipt_status, "Receipt unknown");
  assert.equal(unknown.presentation.poll.options.length, 2);
  assert.ok(unknown.presentation.warnings.length >= 3);
  assert.equal(recordedTimestamp({ unix_ms: 0 }), "1970-01-01T00:00:00.000Z");
  assert.equal(recordedTimestamp({ unix_ms: 1e50 }), null);
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE artifact_objects(id INTEGER PRIMARY KEY, artifact_id INTEGER, parser TEXT, kind TEXT, json TEXT, text TEXT)");
  const insert = db.prepare("INSERT INTO artifact_objects VALUES (?,?,?,?,?,?)");
  const add = (id, record, kind = "mobile.communication.message", parser = "desktop_signal", artifact = 1) =>
    insert.run(id, artifact, parser, kind, JSON.stringify(record), record.body ?? record.details?.poll?.question ?? "Timer update");
  const select = (filter, sort, limit = 1000, offset = 0, base = "1", baseParams = []) => {
    const parameters = [...baseParams];
    const query = discussionTableQuery(filter, sort, parameters);
    const placeholders = Object.fromEntries(parameters.map((value, index) => [`$${index + 1}`, value]));
    const sql = `WITH items AS (SELECT ${CHAT_PROJECTION} FROM artifact_objects ao WHERE ao.kind IN (${CHAT_ITEM_KINDS}) AND ${base}) SELECT * FROM items WHERE ${query.where} ORDER BY ${query.order} LIMIT ${limit} OFFSET ${offset}`;
    return parameters.length ? db.prepare(sql).all(placeholders) : db.prepare(sql).all();
  };
  return { db, add, select };
}

test("SQL and presentation agree on canonical receipt semantics, including hostile flag types", () => {
  const { db, add, select } = fixture();
  let id = 0;
  for (const direction of ["incoming", "outgoing", null]) {
    for (const read of [true, false, null, 1, "true"]) {
      for (const delivered of [true, false, null]) add(++id, envelope({ direction, state: { read, delivered } }));
    }
  }
  add(++id, envelope(), "signal.expiration_timer_update");
  for (const item of select()) {
    assert.equal(item.receipt_status, presentDiscussionMessage({ ...item, attachments: [] }).receipt_status);
  }
  db.close();
});

test("filtering and sorting precede pagination and use stable row identity", () => {
  const { db, add, select } = fixture();
  for (let id = 1; id <= 275; id++) add(id, envelope({ body: `Message ${id}`, state: { read: id % 2 === 0, delivered: true }, timestamps: { message: { unix_ms: Math.floor(id / 2) } } }));
  const all = [...select(undefined, undefined, 200), ...select(undefined, undefined, 200, 200)];
  assert.equal(new Set(all.map(item => item.id)).size, 275);
  assert.equal(all.length, 275);
  const filter = { items: [{ field: "receipt_status", operator: "is", value: "Read" }] };
  const filtered = [...select(filter, [{ field: "timestamp_ms", sort: "desc" }], 50), ...select(filter, [{ field: "timestamp_ms", sort: "desc" }], 100, 50)];
  assert.equal(filtered.length, 137);
  assert.ok(filtered.every(item => item.id % 2 === 0));
  assert.equal(filtered[0].id, 274);
  assert.deepEqual(discussionPagination(4, 250), { page: 0, pageSize: 200 });
  db.close();
});

test("conversation keys isolate source profiles for every parser and merge only their own events", () => {
  const { db, add } = fixture();
  for (const parser of ["desktop_signal", "mobile_ios_whatsapp"]) {
    for (const path of ["/profile-a/db.sqlite", "/profile-b/db.sqlite"]) {
      const id = db.prepare("SELECT COUNT(*) AS n FROM artifact_objects").get().n + 1;
      add(id, envelope({ conversation: { id: "same-id" }, source: { path } }), undefined, parser);
      if (parser === "desktop_signal") add(id + 1, envelope({ conversation: null, chat: { id: "same-id" }, source: { path } }), "signal.expiration_timer_update", parser);
    }
  }
  const groups = db.prepare(`SELECT ${CHAT_CONVERSATION_KEY} AS key, COUNT(*) AS n FROM artifact_objects ao GROUP BY key`).all();
  assert.equal(groups.length, 4);
  assert.deepEqual(groups.map(item => item.n).sort(), [1, 1, 2, 2]);
  db.close();
});

test("bound filter values escape wildcards and reject injected fields or operators", () => {
  const { db, add, select } = fixture();
  add(1, envelope({ body: "literal_100%" }));
  add(2, envelope({ body: "literalx100more" }));
  const filter = value => ({ items: [{ field: "text", operator: "contains", value }] });
  assert.deepEqual(select(filter("_100%")).map(item => item.id), [1]);
  assert.equal(select(filter("'; DROP TABLE artifact_objects; --")).length, 0);
  assert.throws(() => discussionTableQuery({ items: [{ field: "text); DROP TABLE artifact_objects", operator: "equals", value: "x" }] }, [], []), /Unsupported/);
  assert.throws(() => discussionTableQuery({ items: [{ field: "text", operator: "UNION SELECT", value: "x" }] }, [], []), /Unsupported/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM artifact_objects").get().n, 2);
  db.close();
});

test("UTC datetime filters cover the displayed minute and quick filters use the full result", () => {
  const { db, add, select } = fixture();
  const start = Date.parse("2026-01-01T10:02:00Z");
  for (const [id, delta, body] of [[1, 0, "first"], [2, 59000, "last"], [3, 60000, "next"]]) add(id, envelope({ body, timestamps: { message: { unix_ms: start + delta } } }));
  const minute = { items: [{ field: "timestamp_ms", operator: "is", value: "2026-01-01T10:02" }] };
  assert.deepEqual(select(minute).map(item => item.id), [1, 2]);
  assert.deepEqual(select({ items: [], quickFilterValues: ["next"] }).map(item => item.id), [3]);
  db.close();
});

test("other applications retain unknown receipts when only app-specific status codes are available", () => {
  for (const parser of ["mobile_ios_whatsapp", "macos_whatsapp", "mobile_android_sms"]) {
    const message = present(envelope({ state: { read: null, delivered: null, deleted: null } }), { parser, status_code: 5 });
    assert.equal(message.receipt_status, "Receipt unknown");
    assert.equal(message.presentation.rawStatus, 5);
  }
});

test("timestamp equality retains minute precision with second-bearing persisted values", () => {
  const { db, add, select } = fixture();
  add(1, envelope({ timestamps: { message: { unix_ms: Date.parse("2026-01-01T10:02:15Z") } } }));
  add(2, envelope({ timestamps: { message: { unix_ms: Date.parse("2026-01-01T10:02:59Z") } } }));
  const model = { items: [{ field: "timestamp_ms", operator: "is", value: "2026-01-01T10:02:30Z" }] };
  assert.deepEqual(select(model).map(item => item.id), [1, 2]);
  db.close();
});


test("source rowids beyond JavaScript's integer range remain exact in SQL and the stored JSON", () => {
  const { db, select } = fixture();
  const raw = '{"body":"Preserved","source":{"path":"/profile/db.sqlite","rowid":9007199254740993},"conversation":{"id":"thread"}}';
  db.prepare("INSERT INTO artifact_objects VALUES (1,1,'desktop_signal','mobile.communication.message',?,?)").run(raw, "Preserved");
  const item = select()[0];
  assert.equal(item.message_rowid, "9007199254740993");
  assert.equal(presentDiscussionMessage({ ...item, attachments: [] }).json_raw, raw);
  db.close();
});

test("pagination and timestamps retain explicit millisecond units and reject unsafe offsets", () => {
  assert.deepEqual(discussionPagination(Infinity, 50), { page: 0, pageSize: 50 });
  assert.deepEqual(discussionPagination(Number.MAX_SAFE_INTEGER, 200), { page: 0, pageSize: 200 });
  assert.equal(recordedTimestamp({ unix_ms: 1000000000 }), "1970-01-12T13:46:40.000Z");
});

test("empty app type fields do not conceal a recorded system-event content kind", () => {
  const { db, add, select } = fixture();
  add(1, envelope({ details: { message: { type_family: "", content_kind: "service_or_system" } } }));
  const item = select()[0];
  assert.equal(item.type_family, "service_or_system");
  assert.equal(item.receipt_status, "System event");
  assert.equal(presentDiscussionMessage({ ...item, attachments: [] }).receipt_status, item.receipt_status);
  db.close();
});

test("an empty canonical body keeps the poll question available in the table projection", () => {
  const { db, select } = fixture();
  const record = envelope({ body: "", details: { poll: { question: "Recorded question", options: ["A", "B"] } } });
  db.prepare("INSERT INTO artifact_objects VALUES (1,1,'desktop_signal','mobile.communication.message',?,?)").run(JSON.stringify(record), "Recorded question");
  assert.equal(select()[0].text, "Recorded question");
  db.close();
});

test("native seen/read codes remain inspectable without becoming recipient receipts", () => {
  const result = present(envelope({ details: { message: { seen_status: 2, read_status: 1, revision_read_status: 0 } } }));
  assert.equal(result.receipt_status, "Receipt unknown");
  assert.deepEqual(result.presentation.nativeCodes, [
    { label: "App seen code", value: 2 }, { label: "App read code", value: 1 }, { label: "Revision read code", value: 0 },
  ]);
});
