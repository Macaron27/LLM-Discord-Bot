// Pure-module checks (no Discord, no network). Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, parseModelsCommand } from "../src/router.js";
import { splitMessage, errorText, formatFooter, renderModelList } from "../src/format.js";
import { createQueue } from "../src/queue.js";
import {
  LLMError,
  normalizeBaseUrl,
  apiErrorMessage,
  stripReasoning,
  buildHistory,
  sseEvents,
  withEmptyRetry,
} from "../src/llm-core.js";

test("classify routes announcements, allowed DMs, and ignores the rest", () => {
  const config = { announcementChannels: { c1: "Game" }, chatUsers: ["u1"] };
  const msg = { isBot: false, isEdit: false, channelId: "x", isDM: false, authorId: "u1" };
  assert.equal(classify({ ...msg, channelId: "c1" }, config), "announcement");
  assert.equal(classify({ ...msg, isDM: true }, config), "chat");
  assert.equal(classify({ ...msg, isDM: true, authorId: "u2" }, config), "ignore");
  assert.equal(classify({ ...msg, channelId: "c1", isBot: true }, config), "ignore");
});

test("parseModelsCommand", () => {
  assert.deepEqual(parseModelsCommand(" /models "), { name: null });
  assert.deepEqual(parseModelsCommand("/Models gemma"), { name: "gemma" });
  assert.equal(parseModelsCommand("/modelsx"), null);
  assert.equal(parseModelsCommand("hello"), null);
});

test("splitMessage keeps every chunk within the limit and loses no text", () => {
  const text = ["a".repeat(8), "b".repeat(25), "c".repeat(3)].join("\n");
  const parts = splitMessage(text, 10);
  assert.ok(parts.every((p) => p.length <= 10));
  assert.equal(parts.join("").replace(/\n/g, ""), text.replace(/\n/g, ""));
  assert.deepEqual(splitMessage("short", 10), ["short"]);
});

test("errorText and footer degrade gracefully", () => {
  assert.equal(errorText(new LLMError("timeout")), "Generation timed out.");
  assert.equal(errorText({ kind: "apiError", message: "nope" }), "⚠️ LLM error: nope");
  assert.equal(errorText(new Error("boom")), "⚠️ Local LLM unavailable.");
  assert.match(formatFooter(), /TTFT n\/a \| Prefill n\/a \| Decode n\/a \| Context n\/a/);
});

test("renderModelList keeps the selected model visible past the cap", () => {
  const models = Array.from({ length: 5 }, (_, i) => ({ name: `m${i}`, active: i === 4 }));
  const out = renderModelList(models, 2);
  assert.match(out, /m4 {2}◀ selected/);
  assert.match(out, /and 3 more/);
});

test("queue runs tasks in order and survives a failing task", async () => {
  const enqueue = createQueue();
  const seen = [];
  const a = enqueue(async () => seen.push(1));
  const b = enqueue(async () => {
    throw new Error("fail");
  });
  const c = enqueue(async () => seen.push(3));
  await a;
  await assert.rejects(b, /fail/);
  await c;
  assert.deepEqual(seen, [1, 3]);
});

test("llm-core helpers", async () => {
  assert.equal(normalizeBaseUrl(" http://h:1234/v1/chat/completions/ "), "http://h:1234/v1");
  assert.equal(apiErrorMessage(404, '{"error":{"message":"no model"}}'), "no model");
  assert.equal(apiErrorMessage(500, "oops"), "HTTP 500: oops");
  assert.equal(stripReasoning("<think>x</think> hi <think>tail"), "hi");

  const history = buildHistory(
    [
      { isBot: false, content: "q1" },
      { isBot: true, content: "a1\n\n-# TTFT 1s" },
      { isBot: false, content: "q2" },
    ],
    1,
  );
  assert.deepEqual(history, [
    { role: "assistant", content: "a1" },
    { role: "user", content: "q2" },
  ]);

  const enc = new TextEncoder();
  const chunks = ['data: {"a"', ':1}\ndata: [DONE]'].map((s) => enc.encode(s));
  const events = [];
  for await (const e of sseEvents(chunks)) events.push(e);
  assert.deepEqual(events, ['{"a":1}', "[DONE]"]);

  let calls = 0;
  await assert.rejects(withEmptyRetry(async () => ({ content: (calls++, " ") })), { kind: "empty" });
  assert.equal(calls, 2);
});
