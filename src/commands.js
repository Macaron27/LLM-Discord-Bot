import {
  SlashCommandBuilder,
  REST,
  Routes,
  InteractionContextType,
  ApplicationIntegrationType,
} from "discord.js";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import * as llm from "./llm.js";
import { ERRORS, renderModelList } from "./format.js";

export const modelsCommand = new SlashCommandBuilder()
  .setName("models")
  .setDescription("List available LLM models, or switch to one")
  .addStringOption((o) =>
    o.setName("name").setDescription("Model to load").setRequired(false).setAutocomplete(true),
  )
  .setContexts(
    InteractionContextType.Guild,
    InteractionContextType.BotDM,
    InteractionContextType.PrivateChannel,
  )
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall);

// Shared reply builders — used by both the /models slash command and the
// "/models" text fallback in DMs (see index.js). Each returns a ready-to-send string.

// Lists available models (capped) and shows which one is selected.
export async function modelsListText() {
  try {
    return renderModelList(await llm.listModelsWithStatus());
  } catch {
    return ERRORS.offline;
  }
}

// Tells the server which model to use for subsequent requests. Serialized through the
// queue so it can't race an in-flight generation.
export async function modelSwitchText(wanted, enqueue) {
  try {
    const { name } = await enqueue(() => llm.setModel(wanted));
    return `Now using model: **${name}**`;
  } catch (err) {
    return ERRORS[err?.kind] ?? ERRORS.offline;
  }
}

export async function handleModels(interaction, enqueue) {
  const wanted = interaction.options.getString("name");
  await interaction.deferReply();
  const text = wanted ? await modelSwitchText(wanted, enqueue) : await modelsListText();
  return interaction.editReply(text);
}

export async function handleModelsAutocomplete(interaction) {
  try {
    const focused = interaction.options.getFocused().toLowerCase();
    const models = await llm.listModels();
    const choices = models
      .filter((m) => m.name.toLowerCase().includes(focused) || m.key.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((m) => ({ name: m.name.slice(0, 100), value: m.key.slice(0, 100) }));
    await interaction.respond(choices);
  } catch {
    await interaction.respond([]);
  }
}

// `npm run register` — registers /models globally.
async function register() {
  if (!config.clientId) {
    console.error("DISCORD_CLIENT_ID missing in .env — cannot register commands.");
    process.exit(1);
  }
  const rest = new REST().setToken(config.token);
  await rest.put(Routes.applicationCommands(config.clientId), { body: [modelsCommand.toJSON()] });
  console.log("Registered /models globally. Global commands can take up to 1 hour to propagate.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) register();
