// Discord output: performance footer, message assembly, chunking, error strings.

// Small-text metrics footer. Every stats field is optional (LM Studio may omit
// them), so each value degrades to "n/a" instead of throwing.
// ponytail: prefill tok/s ≈ promptTokens / TTFT (TTFT ≈ prompt-processing time).
// Swap in a real prefill duration if LM Studio ever exposes one separately.
export function formatFooter(stats = {}) {
  const { timeToFirstTokenSec, tokensPerSecond, promptTokensCount, totalTokensCount } = stats;

  const ttft = fmt(timeToFirstTokenSec, (s) => `${s.toFixed(2)}s`);
  const decode = fmt(tokensPerSecond, (v) => `${Math.round(v)} tok/s`);
  const prefill =
    promptTokensCount != null && timeToFirstTokenSec
      ? `${Math.round(promptTokensCount / timeToFirstTokenSec)} tok/s`
      : "n/a";
  const context = fmt(totalTokensCount, (v) => `${v} tokens`);

  return `-# TTFT ${ttft} | Prefill ${prefill} | Decode ${decode} | Context ${context}`;
}

function fmt(value, render) {
  return value == null || Number.isNaN(value) ? "n/a" : render(value);
}

export function withFooter(content, stats) {
  return `${content}\n\n${formatFooter(stats)}`;
}

// Split text into <=max chunks on line boundaries (Discord's hard limit is 2000).
export function splitMessage(text, max = 2000) {
  if (text.length <= max) return [text];
  const parts = [];
  let buf = "";
  for (const line of text.split("\n")) {
    if (line.length > max) {
      if (buf) {
        parts.push(buf);
        buf = "";
      }
      for (let i = 0; i < line.length; i += max) parts.push(line.slice(i, i + max));
      continue;
    }
    const candidate = buf ? `${buf}\n${line}` : line;
    if (candidate.length > max) {
      parts.push(buf);
      buf = line;
    } else {
      buf = candidate;
    }
  }
  if (buf) parts.push(buf);
  return parts;
}

// Render the "/models" list, capped so a large catalog (e.g. OpenRouter's 400+) can't
// blow past Discord's message limit. Always keeps the selected model visible.
export function renderModelList(models, limit = 40) {
  if (!models.length) return "No models are available from the server.";
  const active = models.find((m) => m.active);
  let shown = models.slice(0, limit);
  if (active && !shown.includes(active)) shown = [active, ...shown.slice(0, limit - 1)];
  const lines = shown.map((m) => `• ${m.name}${m.active ? "  ◀ selected" : ""}`);
  const hidden = models.length - shown.length;
  const more = hidden > 0 ? `\n…and ${hidden} more — type \`/models <name>\` and use autocomplete.` : "";
  const status = active
    ? `Currently selected: **${active.name}**`
    : "_No model selected yet — the first request will pick one._";
  return `**Available Models**\n\n${lines.join("\n")}${more}\n\n${status}`;
}

export const ERRORS = {
  offline: "⚠️ Local LLM unavailable.",
  timeout: "Generation timed out.",
  empty: "The model returned no output.",
  unknownModel: "Model not found.\n\nUse /models to list available models.",
  noModel: "No model is loaded. Use /models to load one.",
};

// Map an error to user-facing text. API errors (e.g. OpenRouter model/policy rejections)
// carry their real message so the actual reason is visible, not a generic "unavailable".
export function errorText(err) {
  if (err?.kind === "apiError" && err.message) return `⚠️ LLM error: ${err.message}`;
  return ERRORS[err?.kind] ?? ERRORS.offline;
}
