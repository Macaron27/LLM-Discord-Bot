// Pure LLM helpers — no network/config imports, so directly unit-testable.

export class LLMError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.name = "LLMError";
    this.kind = kind; // "offline" | "timeout" | "empty" | "unknownModel" | "noModel"
  }
}

// Normalize an OpenAI-compatible base URL: drop trailing slashes and a mistakenly
// included "/chat/completions" suffix, so pasting the full endpoint URL still works.
export function normalizeBaseUrl(url) {
  return (url ?? "")
    .trim()
    .replace(/\/chat\/completions\/?$/, "")
    .replace(/\/+$/, "");
}

// Turn an API error response body into a human message. OpenAI-compatible servers
// (LM Studio, OpenRouter) return { error: { message } } or { error: "..." }.
export function apiErrorMessage(status, bodyText) {
  try {
    const j = JSON.parse(bodyText);
    if (j?.error?.message) return String(j.error.message);
    if (typeof j?.error === "string") return j.error;
  } catch {
    /* not JSON */
  }
  const snippet = (bodyText || "").trim().slice(0, 180);
  return `HTTP ${status}${snippet ? `: ${snippet}` : ""}`;
}

// Build the OpenRouter auto-router `plugins` entry that constrains `openrouter/auto`
// to a manual model list (allowed/excluded, wildcards ok). Returns undefined unless
// the model is openrouter/auto and at least one list is set.
export function autoRouterPlugins(model, allowed = [], excluded = []) {
  if (model !== "openrouter/auto" || (!allowed.length && !excluded.length)) return undefined;
  const plugin = { id: "auto-router" };
  if (allowed.length) plugin.allowed_models = allowed;
  if (excluded.length) plugin.excluded_models = excluded;
  return [plugin];
}

// Call factory(); if the result has empty content, try once more; then give up.
export async function withEmptyRetry(factory) {
  let result = await factory();
  if (result?.content?.trim()) return result;
  result = await factory();
  if (result?.content?.trim()) return result;
  throw new LLMError("empty");
}

// Strip <think>…</think> reasoning blocks from raw model output. OpenAI-compatible
// servers usually separate reasoning already (content is clean); this is a fallback
// for servers/models that inline raw <think> tags. No-op when there's no block.
export function stripReasoning(text) {
  return (text ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "") // closed blocks
    .replace(/<think>[\s\S]*$/i, "") // unclosed trailing block
    .trim();
}

// Remove the trailing "-# TTFT …" metrics footer from a bot message so it isn't fed
// back as conversation context.
export function stripFooter(text) {
  return (text ?? "").replace(/\n+-#[^\n]*$/, "").trim();
}

// Build a multi-turn conversation window from channel messages (chronological,
// oldest→newest). Keeps the last `maxPerRole` of each role, footer-stripped, empties
// dropped, preserving order. Input: [{ isBot, content }] → [{ role, content }].
export function buildHistory(items, maxPerRole = 5) {
  const mapped = items
    .map((m) => ({
      role: m.isBot ? "assistant" : "user",
      content: (m.isBot ? stripFooter(m.content) : (m.content ?? "")).trim(),
    }))
    .filter((m) => m.content);
  const keep = new Set();
  let users = 0;
  let assistants = 0;
  for (let i = mapped.length - 1; i >= 0; i--) {
    if (mapped[i].role === "user" && users < maxPerRole) {
      keep.add(i);
      users++;
    } else if (mapped[i].role === "assistant" && assistants < maxPerRole) {
      keep.add(i);
      assistants++;
    }
  }
  return mapped.filter((_, i) => keep.has(i));
}

// Build the OpenAI chat "content" for a user turn: a plain string, or a multimodal
// array when images (data URIs or URLs) are attached.
export function buildUserContent(text, images) {
  if (!images?.length) return text;
  return [
    { type: "text", text },
    ...images.map((url) => ({ type: "image_url", image_url: { url } })),
  ];
}

// Parse an SSE byte stream into its `data:` payloads. Handles JSON split across
// chunk boundaries by buffering until a newline. Yields the text after "data:".
export async function* sseEvents(byteStream) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of byteStream) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  const last = buffer.trim();
  if (last.startsWith("data:")) yield last.slice(5).trim();
}

// Turn OpenAI usage + client-measured timings into the stats shape format.js expects.
// ponytail: prefill is derived in format.js as promptTokens / TTFT; decode speed is
// completion tokens over the generation window (first token → end).
export function computeStats({ usage, startedMs, firstTokenMs, endMs }) {
  const stats = {};
  if (firstTokenMs != null) stats.timeToFirstTokenSec = (firstTokenMs - startedMs) / 1000;
  if (usage?.prompt_tokens != null) stats.promptTokensCount = usage.prompt_tokens;
  if (usage?.total_tokens != null) stats.totalTokensCount = usage.total_tokens;
  if (usage?.completion_tokens != null && firstTokenMs != null && endMs > firstTokenMs) {
    stats.tokensPerSecond = usage.completion_tokens / ((endMs - firstTokenMs) / 1000);
  }
  return stats;
}
