import { after } from "next/server";
import {
  discordResponse,
  readDiscordInteraction,
  runDiscordInteraction,
} from "../../../../../scripts/discord-http.mjs";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const interaction = await readDiscordInteraction(request);
  if (!interaction) return new Response("Invalid Discord signature", { status: 401 });

  const response = discordResponse(interaction);
  if (response.type === 5) {
    after(async () => {
      try {
        await runDiscordInteraction(interaction);
      } catch (error) {
        console.error("Could not start Discord interaction:", error instanceof Error ? error.message : error);
      }
    });
  }
  return Response.json(response);
}
