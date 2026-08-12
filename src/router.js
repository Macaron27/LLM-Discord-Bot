// Pure message classifier. `msg` is a plain object, so this needs no discord.js
// import and stays trivially testable. Returns "announcement" | "chat" | "ignore".
export function classify(msg, config) {
  if (msg.isBot || msg.isEdit) return "ignore";
  if (config.announcementChannels[msg.channelId]) return "announcement";
  if (msg.isDM && config.chatUsers.includes(msg.authorId)) return "chat";
  return "ignore";
}

// Parse a typed "/models" command out of DM text (fallback for when the slash
// command isn't registered yet). Returns { name } (name=null → list), or null if
// the text isn't a models command and should go to chat.
export function parseModelsCommand(content) {
  const text = (content ?? "").trim();
  const lower = text.toLowerCase();
  if (lower === "/models") return { name: null };
  if (lower.startsWith("/models ")) return { name: text.slice(8).trim() || null };
  return null;
}
