import {
  Client,
  GatewayIntentBits,
  Partials,
  ChannelType,
  Events,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  PermissionFlagsBits,
  MessageFlags,
} from "discord.js";
import { config } from "./config.js";
import * as llm from "./llm.js";
import { classify, parseModelsCommand } from "./router.js";
import { summarySystemPrompt, buildAnnouncementPrompt, CHAT_SYSTEM_PROMPT } from "./prompts.js";
import { buildHistory, buildUserContent } from "./llm-core.js";
import { withFooter, splitMessage, errorText } from "./format.js";
import { createQueue } from "./queue.js";
import { extractAttachments, dataUriToFile } from "./attachments.js";
import {
  handleModels,
  handleModelsAutocomplete,
  modelsListText,
  modelSwitchText,
} from "./commands.js";

const enqueue = createQueue();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel], // required to receive DMs
});

// Log the real failure (URL/status) to the console, return the clean user-facing text.
function reportError(context, err) {
  console.warn(`${context} failed: ${err?.message || err}`);
  return errorText(err);
}

// Discovered at startup; identifies channels that belong to server chat.
let chatCategoryId = null;

async function extractContent(message) {
  const parts = [];
  if (message.content) parts.push(message.content);
  for (const embed of message.embeds) {
    if (embed.title) parts.push(embed.title);
    if (embed.description) parts.push(embed.description);
    for (const f of embed.fields ?? []) parts.push(`${f.name}: ${f.value}`);
    if (embed.footer?.text) parts.push(embed.footer.text);
  }
  const { text, images } = await extractAttachments(message.attachments.values());
  if (text) parts.push(text);
  return { text: parts.join("\n"), images };
}

async function summarize(gameName, raw, images) {
  const { content, stats } = await llm.generate({
    system: summarySystemPrompt(config.timezone),
    user: buildAnnouncementPrompt(gameName, raw, { hasImages: images.length > 0 }),
    images,
  });
  return withFooter(content.trim(), stats);
}

async function chat(text, images) {
  const { content, stats } = await llm.generate({ system: CHAT_SYSTEM_PROMPT, user: text, images });
  return withFooter(content.trim(), stats);
}

async function dmSummary(text, images = []) {
  const files = images.map((uri, i) => dataUriToFile(uri, i)).filter(Boolean);
  const chunks = splitMessage(text);
  // Deliver to every recipient independently — one failed DM must not block the rest.
  await Promise.all(
    config.summaryRecipients.map((id) =>
      sendDM(id, chunks, files).catch((err) => console.warn(`Could not DM ${id}: ${err.message}`)),
    ),
  );
}

async function sendDM(userId, chunks, files) {
  const user = await client.users.fetch(userId);
  for (let i = 0; i < chunks.length; i++) {
    const attach = i === 0 && files.length > 0; // re-attach source images to the first message
    try {
      await user.send(attach ? { content: chunks[i], files } : { content: chunks[i] });
    } catch (err) {
      if (!attach) throw err;
      await user.send({ content: chunks[i] }); // don't lose the summary if the upload fails
    }
  }
}

async function replyChunks(message, text) {
  const [first, ...rest] = splitMessage(text);
  await message.reply(first);
  for (const part of rest) await message.channel.send(part);
}

async function handleModelsText(message, wanted) {
  const text = wanted ? await modelSwitchText(wanted, enqueue) : await modelsListText();
  await replyChunks(message, text);
}

// --- Server chat: private per-user channels under an auto-created category ---

async function ensureChatCategory(guild) {
  const cached = chatCategoryId && guild.channels.cache.get(chatCategoryId);
  if (cached) return cached;
  const name = config.serverChat.categoryName;
  let category = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildCategory && c.name === name,
  );
  if (!category) category = await guild.channels.create({ name, type: ChannelType.GuildCategory });
  chatCategoryId = category.id;
  return category;
}

async function ensureCreateButton() {
  const channel = await client.channels.fetch(config.serverChat.createChannelId).catch(() => null);
  if (!channel?.guild) {
    console.warn(`serverChat.createChannelId not found or not a guild channel`);
    return;
  }
  await ensureChatCategory(channel.guild);
  const recent = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  if (recent?.some((m) => m.author.id === client.user.id && m.components.length > 0)) return;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("serverchat:create")
      .setLabel("Start a chat with the bot")
      .setStyle(ButtonStyle.Primary),
  );
  await channel.send({
    content: "Click below to open a private chat channel with the bot.",
    components: [row],
  });
}

function chatChannelBase(username) {
  const slug = username
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `chat-${slug || "user"}`;
}

async function createChatChannel(interaction) {
  const { guild, user } = interaction;
  const category = await ensureChatCategory(guild);
  const base = chatChannelBase(user.username);
  const n =
    guild.channels.cache.filter((c) => c.parentId === category.id && c.name.startsWith(base)).size +
    1;
  const allow = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
  ];
  const channel = await guild.channels.create({
    name: `${base}-${n}`,
    type: ChannelType.GuildText,
    parent: category.id,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: user.id, allow },
      { id: client.user.id, allow },
    ],
  });
  await channel.send(`Hi <@${user.id}> — chat with me here. I keep the last 5 exchanges as context.`);
  return channel;
}

async function handleCreateChatButton(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const channel = await createChatChannel(interaction);
    await interaction.editReply(`Created your chat: <#${channel.id}>`);
  } catch (err) {
    console.error("create chat channel failed:", err);
    await interaction.editReply(
      "Could not create your chat channel — make sure the bot has the **Manage Channels** permission.",
    );
  }
}

async function serverChatReply(message) {
  const fetched = await message.channel.messages.fetch({ limit: 20 });
  const { text: attachText, images } = await extractAttachments(message.attachments.values());
  const raw = [...fetched.values()].reverse().map((m) => {
    if (m.id === message.id) {
      // Current turn: fold in attachment text so an image-only message isn't empty.
      const t = [m.content, attachText].filter(Boolean).join("\n").trim() || "(image attached)";
      return { isBot: false, content: t };
    }
    return { isBot: m.author.id === client.user.id, content: m.content };
  });
  const history = buildHistory(raw, 5); // last 5 user + 5 assistant, chronological
  const last = history[history.length - 1];
  if (images.length && last?.role === "user") last.content = buildUserContent(last.content, images);
  const { content, stats } = await llm.generate({
    messages: [{ role: "system", content: CHAT_SYSTEM_PROMPT }, ...history],
  });
  return withFooter(content.trim(), stats);
}

client.on(Events.MessageCreate, async (message) => {
  // Server chat: any non-bot message in a private channel under our category. The
  // !bot check also stops the bot's own replies from re-triggering (infinite loop).
  if (chatCategoryId && !message.author.bot && message.channel.parentId === chatCategoryId) {
    message.channel.sendTyping().catch(() => {});
    enqueue(() => serverChatReply(message))
      .then((out) => replyChunks(message, out))
      .catch((err) => message.reply(reportError("server chat", err)).catch(() => {}));
    return;
  }

  const kind = classify(
    {
      isBot: message.author.bot,
      isEdit: false,
      channelId: message.channelId,
      isDM: message.channel.type === ChannelType.DM,
      authorId: message.author.id,
    },
    config,
  );
  if (kind === "ignore") return;

  if (kind === "chat") {
    // Typed "/models" in the DM is a command, not chat — handle it before the LLM.
    const modelsCmd = parseModelsCommand(message.content);
    if (modelsCmd) {
      handleModelsText(message, modelsCmd.name).catch((err) =>
        message.reply(errorText(err)).catch(() => {}),
      );
      return;
    }
    message.channel.sendTyping().catch(() => {});
  }

  // Downloads/parses attachments (images → vision, PDFs → text) before queueing.
  const { text, images } = await extractContent(message);
  if (!text.trim() && images.length === 0) return;

  if (kind === "announcement") {
    const gameName = config.announcementChannels[message.channelId];
    enqueue(() => summarize(gameName, text, images))
      .then((out) => dmSummary(out, images))
      .catch((err) => dmSummary(reportError("summarize", err)).catch(() => {}));
  } else {
    enqueue(() => chat(text, images))
      .then((out) => replyChunks(message, out))
      .catch((err) => message.reply(reportError("chat", err)).catch(() => {}));
  }
});

client.on(Events.InteractionCreate, (interaction) => {
  if (interaction.isButton() && interaction.customId === "serverchat:create") {
    return handleCreateChatButton(interaction);
  }
  if (interaction.isAutocomplete() && interaction.commandName === "models") {
    return handleModelsAutocomplete(interaction);
  }
  if (interaction.isChatInputCommand() && interaction.commandName === "models") {
    return handleModels(interaction, enqueue);
  }
});

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  console.log(`LLM endpoint: ${config.openaiBaseUrl}${config.llm.model ? ` (model: ${config.llm.model})` : ""}`);
  if (config.serverChat.createChannelId) {
    await ensureCreateButton().catch((err) => console.warn(`Server chat setup: ${err.message}`));
    console.log(`Server chat ready (category: ${config.serverChat.categoryName})`);
  }
});

process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));

client.login(config.token);
