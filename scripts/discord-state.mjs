import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

import { Pool } from "pg";

async function importDiscordState(database, encoded) {
  const data = JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8"));
  const entries = [
    ["wednesday-signups", data.signups],
    ["fc27-reports", data.reports],
    ["fc27-roster", data.roster],
    ["fc27-fixtures", data.fixtures],
  ];
  if (!Array.isArray(data.signups?.players) || !Array.isArray(data.reports?.reports) ||
      !Array.isArray(data.roster?.players) || !Array.isArray(data.fixtures?.fixtures)) {
    throw new Error("Invalid Discord state import.");
  }
  const { rows } = await database.query(`SELECT to_regclass('public."FC27Result"') IS NOT NULL AS ready`);
  if (!rows[0].ready) throw new Error("FC27Result is missing from the target Neon database.");

  await database.query("BEGIN");
  try {
    await database.query(await readFile(new URL("../prisma/discord-bot-state.sql", import.meta.url), "utf8"));
    for (const [key, value] of entries) {
      await database.query(
        'INSERT INTO "DiscordBotState" ("key", "value") VALUES ($1, $2::jsonb) ON CONFLICT ("key") DO NOTHING',
        [key, JSON.stringify(value)],
      );
    }
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK");
    throw error;
  }
}

export async function connectDiscordState(connectionString, guildId) {
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });
  pool.on("error", (error) => console.error("Discord database:", error.message));
  const ownerKey = `owner:${guildId}`;
  const owner = JSON.stringify(randomUUID());
  const database = await pool.connect();
  try {
    if (process.env.DISCORD_STATE_IMPORT) {
      await importDiscordState(database, process.env.DISCORD_STATE_IMPORT);
    }
    await database.query(
      'INSERT INTO "DiscordBotState" ("key", "value") VALUES ($1, $2::jsonb) ' +
      'ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"',
      [ownerKey, owner],
    );
  } finally {
    database.release();
  }

  return {
    async read(key) {
      const { rows } = await pool.query(
        'SELECT "value" FROM "DiscordBotState" WHERE "key" = $1',
        [key],
      );
      if (rows.length === 0) throw new Error(`Missing Discord bot state: ${key}`);
      return rows[0].value;
    },
    async write(key, value) {
      // A replacement daemon claims the owner row before reading the current state.
      // Lock that row for each update so an older deployment cannot overwrite it.
      const { rowCount } = await pool.query(
        'UPDATE "DiscordBotState" SET "value" = $2::jsonb WHERE "key" = $1 ' +
        'AND EXISTS (SELECT 1 FROM "DiscordBotState" WHERE "key" = $3 AND "value" = $4::jsonb FOR SHARE)',
        [key, JSON.stringify(value), ownerKey, owner],
      );
      if (rowCount !== 1) throw new Error(`Discord bot state missing or owned by a newer process: ${key}`);
    },
    close: () => pool.end(),
  };
}
