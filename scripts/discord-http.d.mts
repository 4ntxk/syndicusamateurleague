export function readDiscordInteraction(request: Request): Promise<Record<string, unknown> | null>;
export function discordResponse(interaction: Record<string, unknown>): {
  type: number;
  data?: { flags: number; content?: string };
};
export function runDiscordInteraction(interaction: Record<string, unknown>): Promise<void>;
export function runWednesdaySchedule(): Promise<void>;
