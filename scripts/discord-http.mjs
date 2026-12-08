import { createPublicKey, verify } from "node:crypto";
import { Client, GatewayIntentBits, Routes } from "discord.js";
import { Client as PostgresClient } from "pg";

import { createDiscordCommandHandler, syncResult } from "./discord-commands.mjs";
import { getDiscordConfig } from "./discord-lib.mjs";
import { createWednesdaySignups, isWednesdayButton, wednesdayChannelId } from "./discord-wednesdays.mjs";

const publicKeyPrefix = Buffer.from("302a300506032b6570032100", "hex");
const commandNames = new Set([
  "sal-status", "sal-help", "sal-audit", "fc27-roster", "fc27-fixtures",
  "fc27-report", "fc27-test-report",
]);
const resultsApiUrl = "https://syndicusamateurleague.vercel.app/api/fc27/results";

export async function readDiscordInteraction(request) {
  const key = process.env.DISCORD_INTERACTIONS_PUBLIC_KEY;
  const signature = request.headers.get("x-signature-ed25519") ?? "";
  const timestamp = request.headers.get("x-signature-timestamp") ?? "";
  if (!key || !/^[a-f0-9]{64}$/i.test(key) || !/^[a-f0-9]{128}$/i.test(signature) ||
      !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp) * 1000) > 300_000) {
    return null;
  }
  const body = Buffer.from(await request.arrayBuffer());
  const publicKey = createPublicKey({
    key: Buffer.concat([publicKeyPrefix, Buffer.from(key, "hex")]),
    format: "der",
    type: "spki",
  });
  if (!verify(null, Buffer.concat([Buffer.from(timestamp), body]), publicKey, Buffer.from(signature, "hex"))) {
    return null;
  }
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
}

function isSignup(interaction) {
  return interaction.type === 3 && interaction.channel_id === wednesdayChannelId &&
    isWednesdayButton(interaction.data?.custom_id);
}

export function discordResponse(interaction) {
  if (interaction.type === 1) return { type: 1 };
  if (interaction.application_id !== process.env.DISCORD_APPLICATION_ID ||
      interaction.guild_id !== process.env.DISCORD_GUILD_ID) {
    return { type: 4, data: { flags: 64, content: "This action is unavailable on this server." } };
  }
  if (interaction.type === 2 && interaction.data?.name === "sal-status") {
    return { type: 4, data: { flags: 64, content: "SAL League Manager is online and ready." } };
  }
  const resultButton = interaction.type === 3 && /^fc27-(confirm|dispute):[^:]+$/.test(interaction.data?.custom_id ?? "");
  const knownCommand = interaction.type === 2 && commandNames.has(interaction.data?.name);
  if (!isSignup(interaction) && !resultButton && !knownCommand) {
    return { type: 4, data: { flags: 64, content: "This action is unavailable." } };
  }
  return { type: 5, data: { flags: 64 } };
}

async function withDiscordState(guildId, scope, task) {
  const connectionString = process.env.DATABASE_URL_UNPOOLED;
  if (!connectionString) throw new Error("Missing direct Neon connection.");
  const url = new URL(connectionString);
  url.searchParams.set("sslmode", "verify-full");
  const database = new PostgresClient({ connectionString: url.toString(), connectionTimeoutMillis: 8_000 });
  database.on("error", (error) => console.error("Discord database:", error.message));
  await database.connect();
  try {
    await database.query("SET lock_timeout = '12s'");
    // Keep the lock only while this invocation is handling a signup or report.
    // Each write commits before Discord receives confirmation.
    await database.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      `sal-http:${guildId}:${scope}`,
    ]);
    const state = {
      async read(key) {
        const { rows } = await database.query(
          'SELECT "value" FROM "DiscordBotState" WHERE "key" = $1',
          [key],
        );
        if (rows.length === 0) throw new Error(`Missing Discord bot state: ${key}`);
        return rows[0].value;
      },
      async write(key, value) {
        const { rowCount } = await database.query(
          'UPDATE "DiscordBotState" SET "value" = $2::jsonb WHERE "key" = $1',
          [key, JSON.stringify(value)],
        );
        if (rowCount !== 1) throw new Error(`Missing Discord bot state: ${key}`);
      },
    };
    return await task(state);
  } finally {
    await database.end();
  }
}

function createDiscordRestClient(config) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  client.rest.setToken(config.token);
  client.user = { id: config.applicationId };
  return client;
}

function apiBody(options) {
  if (typeof options === "string") return { content: options };
  const { allowedMentions, ephemeral, ...body } = options;
  return {
    ...body,
    ...(ephemeral ? { flags: 64 } : {}),
    ...(allowedMentions ? { allowed_mentions: allowedMentions } : {}),
  };
}

function createInteraction(client, payload) {
  const { application_id: applicationId, token, channel_id: channelId, data } = payload;
  const original = Routes.webhookMessage(applicationId, token);
  const values = new Map((data.options ?? []).map(({ name, value }) => [name, value]));
  const option = (name, required) => {
    const value = values.get(name) ?? null;
    if (required && value === null) throw new Error(`Missing option: ${name}`);
    return value;
  };
  const editReply = (options) => client.rest.patch(original, { auth: false, body: apiBody(options) });
  return {
    id: payload.id,
    user: payload.member.user,
    message: payload.message,
    channelId,
    customId: data.custom_id,
    commandName: data.name,
    isButton: () => payload.type === 3,
    isChatInputCommand: () => payload.type === 2,
    options: {
      getString: option,
      getInteger: option,
      getAttachment: (name, required) => data.resolved?.attachments?.[option(name, required)],
    },
    deferred: true,
    replied: false,
    deferReply: async () => {},
    reply: editReply,
    editReply,
    followUp: (options) => client.rest.post(Routes.webhook(applicationId, token), {
      auth: false,
      body: apiBody(options),
    }),
    update: async (options) => {
      await client.rest.patch(Routes.channelMessage(channelId, payload.message.id), {
        body: apiBody(options),
      });
      await editReply("Result review saved.");
    },
  };
}

async function wednesday(client, config, action) {
  await client.guilds.fetch({ guild: config.guildId, withCounts: false });
  return withDiscordState(config.guildId, "wednesday", async (state) => {
    const key = "wednesday-signups";
    const signups = createWednesdaySignups(client, await state.read(key), (event) => state.write(key, event));
    return action(signups);
  });
}

export async function runDiscordInteraction(payload) {
  const config = getDiscordConfig();
  const client = createDiscordRestClient(config);
  const interaction = createInteraction(client, payload);
  const useResultsForum = ["fc27-report", "fc27-test-report"].includes(interaction.commandName);
  try {
    if (isSignup(payload)) {
      await wednesday(client, config, (signups) => signups.handle(interaction));
      return;
    }
    if (useResultsForum) {
      interaction.guild = await client.guilds.fetch({ guild: config.guildId, withCounts: false });
      await interaction.guild.channels.fetch();
    }
    const respond = async (state) => {
      const reports = interaction.isButton() || useResultsForum ? await state.read("fc27-reports") : null;
      const roster = interaction.commandName === "fc27-roster" ? await state.read("fc27-roster") : null;
      const fixtures = ["fc27-report", "fc27-fixtures"].includes(interaction.commandName)
        ? await state.read("fc27-fixtures") : null;
      await createDiscordCommandHandler({
        readReports: () => reports,
        writeReports: (data) => state.write("fc27-reports", data),
        readRoster: () => roster,
        readFixtures: () => fixtures,
        syncConfirmedResult: (report) => syncResult(report, process.env.FC27_RESULTS_SYNC_SECRET, resultsApiUrl),
      })(interaction);
    };
    if (interaction.commandName === "sal-help" || interaction.commandName === "sal-audit") {
      await respond(null);
    } else {
      await withDiscordState(config.guildId, "fc27", respond);
    }
  } catch (error) {
    console.error("Discord interaction failed:", error.message);
    await interaction.editReply("Something went wrong. Organisers have been notified.")
      .catch((replyError) => console.error("Discord reply failed:", replyError.message));
  } finally {
    await client.destroy();
  }
}

export async function runWednesdaySchedule() {
  const config = getDiscordConfig();
  const client = createDiscordRestClient(config);
  try {
    await wednesday(client, config, (signups) => signups.tick());
  } finally {
    await client.destroy();
  }
}
