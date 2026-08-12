import { config } from "./config.js";
import {
  LLMError,
  withEmptyRetry,
  stripReasoning,
  sseEvents,
  computeStats,
  buildUserContent,
  autoRouterPlugins,
  apiErrorMessage,
} from "./llm-core.js";

export { LLMError };

const BASE = config.openaiBaseUrl; // already normalized in config.js
const CONTROL_TIMEOUT_MS = 10_000;
const genTimeoutMs = () => config.llm.timeoutSeconds * 1000;
const now = () => performance.now();

// Model id sent in each request's `model` field; null = not chosen yet.
let activeModel = config.llm.model || null;

function headers() {
  const h = { "Content-Type": "application/json", ...config.extraHeaders };
  if (config.openaiApiKey) h.Authorization = `Bearer ${config.openaiApiKey}`;
  return h;
}

function toLLMError(err) {
  if (err instanceof LLMError) return err;
  if (err?.name === "AbortError") return new LLMError("timeout");
  return new LLMError("offline", err?.message); // connection refused, DNS, etc.
}

async function getJSON(path, timeoutMs = CONTROL_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, { headers: headers(), signal: ctrl.signal });
    if (!res.ok) {
      throw new LLMError("apiError", apiErrorMessage(res.status, await res.text().catch(() => "")));
    }
    return await res.json();
  } catch (err) {
    throw toLLMError(err);
  } finally {
    clearTimeout(timer);
  }
}

export async function listModels() {
  const json = await getJSON("/models");
  return (json.data ?? []).map((m) => ({ key: m.id, name: m.name || m.id }));
}

export async function listModelsWithStatus() {
  const models = await listModels();
  return models.map((m) => ({ ...m, active: m.key === activeModel }));
}

// The "model request": choose which model the server should use (matters when several
// are loaded). Validates against /models, then warms it so the server selects/loads it
// now. Subsequent generate() calls send this model in the `model` field.
export async function setModel(wanted) {
  const models = await listModels();
  const q = String(wanted).toLowerCase();
  const match =
    models.find((m) => m.key === wanted) || models.find((m) => m.key.toLowerCase().includes(q));
  if (!match) throw new LLMError("unknownModel", wanted);
  await chatStream({ model: match.key, messages: [{ role: "user", content: "ok" }], maxTokens: 1 });
  activeModel = match.key;
  return { name: match.key };
}

// Accepts either a ready-made `messages` array (multi-turn) or a simple
// { system, user, images } single turn.
export async function generate({ system, user, images, messages, temperature, maxTokens }) {
  const model = await ensureModel();
  const msgs = messages ?? [
    ...(system ? [{ role: "system", content: system }] : []),
    { role: "user", content: buildUserContent(user, images) },
  ];
  return withEmptyRetry(() => chatStream({ model, messages: msgs, temperature, maxTokens }));
}

async function ensureModel() {
  if (activeModel) return activeModel;
  const models = await listModels();
  if (models.length === 0) throw new LLMError("noModel");
  activeModel = models[0].key; // default to the first available model
  return activeModel;
}

// Stream a chat completion so we can measure TTFT and speeds, accumulate the full
// answer, and return { content, stats }. Streams internally only — the caller always
// gets the completed text, never partials.
async function chatStream({ model, messages, temperature, maxTokens }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), genTimeoutMs());
  const startedMs = now();
  const plugins = config.isOpenRouter
    ? autoRouterPlugins(model, config.llm.allowedModels, config.llm.excludedModels)
    : undefined;
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: headers(),
      signal: ctrl.signal,
      body: JSON.stringify({
        ...(model ? { model } : {}),
        messages,
        temperature: temperature ?? config.llm.temperature,
        max_tokens: maxTokens ?? config.llm.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
        ...(plugins ? { plugins } : {}),
      }),
    });
    if (!res.ok) {
      throw new LLMError("apiError", apiErrorMessage(res.status, await res.text().catch(() => "")));
    }

    let content = "";
    let firstTokenMs = null;
    let usage = null;
    for await (const data of sseEvents(res.body)) {
      if (data === "[DONE]") break;
      const json = JSON.parse(data);
      // Some servers (incl. OpenRouter) return HTTP 200 then emit an error mid-stream.
      if (json.error) throw new LLMError("apiError", json.error.message || JSON.stringify(json.error));
      const piece = json.choices?.[0]?.delta?.content;
      if (piece) {
        if (firstTokenMs === null) firstTokenMs = now();
        content += piece;
      }
      if (json.usage) usage = json.usage;
    }
    const stats = computeStats({ usage, startedMs, firstTokenMs, endMs: now() });
    return { content: stripReasoning(content), stats };
  } catch (err) {
    throw toLLMError(err);
  } finally {
    clearTimeout(timer);
  }
}
