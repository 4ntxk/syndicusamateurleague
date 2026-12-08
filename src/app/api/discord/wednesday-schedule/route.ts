import { timingSafeEqual } from "node:crypto";
import { runWednesdaySchedule } from "../../../../../scripts/discord-http.mjs";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const header = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || header.length !== expected.length || !timingSafeEqual(header, expected)) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    await runWednesdaySchedule();
    return Response.json({ ok: true });
  } catch (error) {
    console.error("Could not update Wednesday signups:", error instanceof Error ? error.message : error);
    return new Response("Could not update Wednesday signups", { status: 500 });
  }
}
