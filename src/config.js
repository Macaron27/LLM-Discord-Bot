import "dotenv/config";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { normalizeBaseUrl } from "./llm-core.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(msg) {
  console.error(`Config error: ${msg}`);
  process.exit(1);
}

// Normalize a config field into a clean array of ID strings (accepts a single string
// or an array; returns null if the field is absent so a fallback can apply).
function idList(v) {
  if (v == null) return null;
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((x) => String(x).trim()).filter(Boolean);
}

function loadFile() {
  try {
    return JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") {
      fail("config.json not found. Copy config.example.json to config.json and fill it in.");
    }
    fail(`could not read config.json: ${err.message}`);
  }
}

const file = loadFile();

const token = process.env.DISCORD_TOKEN?.trim();
if (!token) fail("DISCORD_TOKEN missing in .env");

// Summaries and chat access are independent lists — a user can have one without the
// other. `ownerUserId` from older single-user configs still works as a fallback for both.
const owner = String(file.ownerUserId ?? "").trim();
const ownerFallback = owner && !owner.startsWith("REPLACE") ? [owner] : [];
const summaryRecipients = idList(file.summaryRecipients) ?? ownerFallback;
const chatUsers = idList(file.chatUsers) ?? ownerFallback;
if (summaryRecipients.length === 0) {
  fail("no summary recipients — set summaryRecipients (array of user IDs) in config.json");
}
if ([...summaryRecipients, ...chatUsers].some((id) => id.startsWith("REPLACE"))) {
  fail("recipient IDs still contain REPLACE_ placeholders in config.json");
}

const serverChatCreate = String(file.serverChat?.createChannelId ?? "").trim();

const openaiBaseUrl = normalizeBaseUrl(
  process.env.OPENAI_BASE_URL?.trim() || "http://localhost:1234/v1",
);
const isOpenRouter = openaiBaseUrl.includes("openrouter.ai");

// Optional OpenRouter attribution headers (harmless to other servers; sent only if set).
const extraHeaders = {};
if (process.env.OPENROUTER_APP_URL?.trim()) {
  extraHeaders["HTTP-Referer"] = process.env.OPENROUTER_APP_URL.trim();
}
if (process.env.OPENROUTER_APP_NAME?.trim()) {
  extraHeaders["X-Title"] = process.env.OPENROUTER_APP_NAME.trim();
}

const announcementChannels = file.announcementChannels ?? {};
const ids = Object.keys(announcementChannels);
if (ids.length === 0) fail("announcementChannels is empty in config.json");
if (ids.some((id) => id.startsWith("REPLACE"))) {
  fail("announcementChannels still contains REPLACE_ placeholders");
}

// ponytail: plan says "exactly 5" but the map drives it — 1+ channels work, no
// arbitrary count check to fight later.
export const config = {
  token,
  clientId: process.env.DISCORD_CLIENT_ID?.trim() || "",
  summaryRecipients, // user IDs that receive announcement summaries
  chatUsers, // user IDs allowed to chat with the bot in DMs
  announcementChannels, // { channelId: gameName }
  serverChat: {
    // Channel that hosts the "Start a chat" button. Empty = feature disabled.
    createChannelId: serverChatCreate.startsWith("REPLACE") ? "" : serverChatCreate,
    categoryName: String(file.serverChat?.categoryName ?? "Bot Chats").trim() || "Bot Chats",
  },
  openaiBaseUrl,
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() || "",
  isOpenRouter,
  extraHeaders,
  llm: {
    model: String(file.llm?.model ?? "").trim(),
    // For model "openrouter/auto": restrict which models the auto-router may pick.
    allowedModels: idList(file.llm?.allowedModels) ?? [],
    excludedModels: idList(file.llm?.excludedModels) ?? [],
    temperature: file.llm?.temperature ?? 0.2,
    maxTokens: file.llm?.maxTokens ?? 1024,
    timeoutSeconds: file.llm?.timeoutSeconds ?? 300,
  },
  timezone: file.timezone || "Europe/Paris",
};
