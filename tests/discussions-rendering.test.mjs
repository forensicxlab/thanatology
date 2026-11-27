import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { presentDiscussionMessage } from "../src/dbutils/discussionModel.ts";

function component(name) {
  const path = new URL(`../src/components/evidences/investigate/categories/applications/discussions/${name}.tsx`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const module = { exports: {} };
  // Only checked-in component source is evaluated; evidence never becomes code.
  const fromSource = createRequire(path);
  const requireSource = specifier => fromSource(specifier.startsWith(".") ? `${specifier}.ts` : specifier);
  new Function("require", "module", "exports", outputText)(requireSource, module, module.exports);
  return module.exports.default;
}
const MessageContent = component("MessageContent");
const MessageStatus = component("MessageStatus");
const message = (details, state = {}) => presentDiscussionMessage({
  id: 1, parser: "desktop_signal", direction: "outgoing", type_family: "message", text: "Current recovered text", attachments: [],
  json_raw: JSON.stringify({ state, details }),
});

test("poll options render as recorded read-only content without voting controls or invented totals", () => {
  const view = message({ poll: { question: "Recorded question", options: ["Option A", "Option B"], allowMultiple: true } });
  const html = renderToStaticMarkup(React.createElement(MessageContent, { message: view }));
  for (const text of ["Recorded question", "Option A", "Option B", "Multiple selections allowed", "Vote results unavailable", "Current recovered text"]) assert.ok(html.includes(text), text);
  assert.equal((html.match(/<li\b/g) ?? []).length, 2);
  assert.doesNotMatch(html, /<input\b/);
  assert.doesNotMatch(html, /0 votes/);
});

test("replies, edits and reaction records are visible alongside retained erased content", () => {
  const view = message({
    quote: { text: "Quoted words", authorAci: "recorded-author" },
    reactions: [{ emoji: "👍", from_conversation_id: "actor-a" }, { emoji: "👍", from_conversation_id: "actor-b" }],
    edit_history: [{ body: "Earlier words" }],
    message: { is_erased: true, is_view_once: true, expire_timer: 30 },
  });
  const html = renderToStaticMarkup(React.createElement(MessageContent, { message: view }));
  for (const text of ["Edited", "Quoted words", "recorded-author", "👍 2", "Content erased", "View-once message", "30 seconds", "Current recovered text"]) assert.ok(html.includes(text), text);
});

test("outgoing delivery without a read receipt is rendered as Delivered", () => {
  const view = message({}, { delivered: true, read: false });
  const html = renderToStaticMarkup(React.createElement(MessageStatus, { receipt: view.presentation.receipt }));
  assert.match(html, /aria-label="Delivered"/);
  assert.doesNotMatch(html, /Unread locally/);
});


test("timer events use readable recorded durations without adding receipts", () => {
  const row = presentDiscussionMessage({
    id: 1, parser: "desktop_signal", record_kind: "signal.expiration_timer_update", direction: null,
    text: "Disappearing messages: 2419200 seconds", attachments: [],
    json_raw: JSON.stringify({ expire_timer_seconds: 2419200 }),
  });
  const html = renderToStaticMarkup(React.createElement(MessageContent, { message: row }));
  assert.match(html, /Disappearing messages: 28 days/);
  assert.doesNotMatch(html, /Delivered|Unread locally/);
});
