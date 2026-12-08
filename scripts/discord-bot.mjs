import fs from "node:fs";
import path from "node:path";

import {
  Client,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from "discord.js";

import { createDiscordCommandHandler, syncResult } from "./discord-commands.mjs";
import { getDiscordConfig } from "./discord-lib.mjs";
import { connectDiscordState } from "./discord-state.mjs";
import { startWednesdaySignups } from "./discord-wednesdays.mjs";

const config = getDiscordConfig();
const dataPath = (...parts) => path.resolve(process.cwd(), ...parts);
const seasonPath = dataPath("src", "data", "fc27-season-1-players.json");
const fixturesPath = dataPath("src", "data", "fc27-season-1-week-1.json");
const runtimeDirectory = dataPath(".discord-data");
const reportsPath = path.join(runtimeDirectory, "fc27-reports.json");
const resultsApiUrl =
  process.env.FC27_RESULTS_API_URL ??
  "https://syndicusamateurleague.vercel.app/api/fc27/results";

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, "utf8"));
const cloud = process.env.DISCORD_STATE_BACKEND === "neon";
const databaseUrl = process.env.DATABASE_URL;
if (cloud && (!databaseUrl || !process.env.FC27_RESULTS_SYNC_SECRET)) {
  throw new Error("Missing database URL or result sync secret for the hosted Discord bot.");
}
const state = cloud ? await connectDiscordState(databaseUrl, config.guildId) : null;
const initialEvent = state ? await state.read("wednesday-signups") : undefined;
const cloudReports = state ? await state.read("fc27-reports") : null;
const roster = state ? await state.read("fc27-roster") : null;
const fixtures = state ? await state.read("fc27-fixtures") : null;
if (!state) {
  fs.mkdirSync(runtimeDirectory, { recursive: true });
  if (!fs.existsSync(reportsPath)) {
    fs.writeFileSync(reportsPath, '{"reports":[]}\n', "utf8");
  }
}
const readReports = () => cloudReports ?? readJson(reportsPath);
const writeReports = async (data) => {
  if (state) {
    try {
      await state.write("fc27-reports", data);
    } catch (error) {
      console.error("Could not save FC27 reports:", error.message);
      process.exit(1);
    }
    return;
  }
  fs.writeFileSync(reportsPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
};

const syncConfirmedResult = (report) => {
  const secretPath = path.join(runtimeDirectory, "fc27-sync-secret.txt");
  const secret =
    process.env.FC27_RESULTS_SYNC_SECRET ||
    (fs.existsSync(secretPath)
      ? fs.readFileSync(secretPath, "utf8").trim()
      : undefined);
  return syncResult(report, secret, resultsApiUrl);
};

const addDivisionOption = (command) =>
  command.addStringOption((option) =>
    option
      .setName("division")
      .setDescription("FC27 division")
      .addChoices(
        { name: "Platinum", value: "Platinum" },
        { name: "Gold", value: "Gold" },
        { name: "Silver", value: "Silver" },
      ),
  );

const commands = [
  new SlashCommandBuilder()
    .setName("sal-status")
    .setDescription("Check the SAL League Manager status."),
  new SlashCommandBuilder()
    .setName("sal-help")
    .setDescription("Show the available SAL commands and how to use them."),
  new SlashCommandBuilder()
    .setName("sal-audit")
    .setDescription("Show how to run the read-only Discord audit.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  addDivisionOption(
    new SlashCommandBuilder()
      .setName("fc27-roster")
      .setDescription("Show the FC27 Season 1 roster."),
  ),
  addDivisionOption(
    new SlashCommandBuilder()
      .setName("fc27-fixtures")
      .setDescription("Show FC27 Week 1 fixtures."),
  ),
  new SlashCommandBuilder()
    .setName("fc27-report")
    .setDescription("Report an FC27 Week 1 result.")
    .addStringOption((option) =>
      option
        .setName("fixture")
        .setDescription("Fixture ID, for example W1-PLATINUM-01")
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("my-goals")
        .setDescription("Your final score")
        .setMinValue(0)
        .setMaxValue(99)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("opponent-goals")
        .setDescription("Your opponent's final score")
        .setMinValue(0)
        .setMaxValue(99)
        .setRequired(true),
    )
    .addAttachmentOption((option) =>
      option
        .setName("screenshot")
        .setDescription("Final-score screenshot")
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("fc27-test-report")
    .setDescription("Create a safe organiser-only FC27 result test.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addIntegerOption((option) =>
      option
        .setName("my-goals")
        .setDescription("Your test score")
        .setMinValue(0)
        .setMaxValue(99)
        .setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("opponent-goals")
        .setDescription("The test opponent's score")
        .setMinValue(0)
        .setMaxValue(99)
        .setRequired(true),
    )
    .addAttachmentOption((option) =>
      option
        .setName("screenshot")
        .setDescription("Any image used only for the test")
        .setRequired(true),
    ),
].map((command) => command.toJSON());

const rest = new REST({ version: "10" }).setToken(config.token);
await rest.put(
  Routes.applicationGuildCommands(config.applicationId, config.guildId),
  { body: commands },
);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(`SAL League Manager connected as ${readyClient.user.tag} (${cloud ? "Neon" : "local"}).`);
  startWednesdaySignups(readyClient, runtimeDirectory, state, initialEvent);
});
if (state) {
  process.once("SIGTERM", async () => {
    await client.destroy();
    await state.close();
    process.exit(0);
  });
}

client.on(Events.InteractionCreate, createDiscordCommandHandler({
  readReports,
  writeReports,
  readRoster: () => roster ?? readJson(seasonPath),
  readFixtures: () => fixtures ?? readJson(fixturesPath),
  syncConfirmedResult,
}));

await client.login(config.token);
