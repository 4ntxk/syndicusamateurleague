import fs from "node:fs";
import path from "node:path";

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } from "discord.js";

export const wednesdayChannelId = "1579572758801682432";
export const isWednesdayButton = (id) => id === "wednesday:join" || id === "wednesday:leave";
export const resultsGuide = {
  title: "Report your match result",
  color: 0x8b5cf6,
  description: [
    "**Winner:** Post the round and score here, tag your opponent and attach a screenshot of the final score.",
    "",
    "**Example:** Quarter-final · I beat @opponent 3-1 📎",
    "",
    "**Opponent:** React ✅ to confirm. If the score is wrong, reply with the correct score and tag an organiser.",
  ].join("\n"),
};
const londonTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function startWednesdaySignups(client, runtimeDirectory, state, initialEvent) {
  const file = path.join(runtimeDirectory, "wednesday-signups.json");
  const event = state ? initialEvent : fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  const persist = async (value) => {
    if (state) {
      try {
        await state.write("wednesday-signups", value);
      } catch (error) {
        console.error("Could not save Wednesday signups:", error.message);
        process.exit(1);
      }
      return;
    }
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  };
  let queue = Promise.resolve();
  const run = (task) => {
    const pending = queue.then(task);
    queue = pending.catch((error) => console.error("Wednesday signups:", error));
    return pending;
  };
  const signups = createWednesdaySignups(client, event, persist, true, run);
  client.on("interactionCreate", signups.handle);
  void signups.tick().catch(() => {});
  setInterval(() => void signups.tick().catch(() => {}), 60_000);
}

export function createWednesdaySignups(client, initialEvent, persist, refresh = false, run = (task) => task()) {
  let event = initialEvent;
  const save = () => persist(event);
  const updatePost = async () => {
    const channel = await client.channels.fetch(wednesdayChannelId);
    const time = Math.floor(event.start / 1000);
    const open = Date.now() < event.start;
    const players = event.players.slice(0, 8);
    const playerNames = await Promise.all(players.map(async (id) => {
      try {
        const member = await channel.guild.members.fetch(id);
        return escapeMarkdown(member.displayName);
      } catch (error) {
        if (error.code !== 10007) throw error;
        const user = await client.users.fetch(id);
        return escapeMarkdown(user.displayName);
      }
    }));
    const reserves = event.players.length - players.length;
    const available = 8 - players.length;
    const status = !open
      ? "Signups closed"
      : available === 0
        ? "All spots filled · waitlist open"
        : `${available} ${available === 1 ? "spot" : "spots"} left`;
    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("wednesday:join").setLabel("Join")
        .setStyle(ButtonStyle.Success).setDisabled(!open),
      new ButtonBuilder().setCustomId("wednesday:leave").setLabel("Leave")
        .setStyle(ButtonStyle.Secondary).setDisabled(!open),
    );
    const post = {
      content: "",
      embeds: [{
        color: open ? 0xf59e0b : 0x747f8d,
        title: "🏆 SAL Ultimate Team Wednesdays",
        thumbnail: channel.guild.icon
          ? { url: channel.guild.iconURL({ extension: "png", size: 128 }) }
          : undefined,
        description: [
          `**<t:${time}:F>** · <t:${time}:R>`,
          "Free FC 27 tournament · Bring your Ultimate Team squad · 1v1 knockout",
        ].join("\n"),
        fields: [
          {
            name: "Prize pool · £20",
            value: "🥇 **£15** winner · 🥈 **£5** runner-up\nPrizes can be converted to your chosen currency.",
          },
          {
            name: `Players · ${players.length}/8`,
            value: [
              `**${status}**`,
              `🟨`.repeat(players.length) + `⬛`.repeat(available),
              playerNames.map((name, index) => `${index + 1}. ${name}`).join("\n"),
              reserves ? `Waitlist · ${reserves}` : "",
            ].filter(Boolean).join("\n"),
          },
          {
            name: "Match results",
            value: "Use the **Matches and results** thread under this post to submit or confirm a score.",
          },
        ],
        footer: { text: "The tournament goes ahead when all 8 spots are filled." },
      }],
      components: [buttons],
      allowedMentions: { parse: [] },
    };
    if (event.messageId) {
      await channel.messages.edit(event.messageId, post);
    } else {
      const recent = await channel.messages.fetch({ limit: 10 });
      const timestamp = `<t:${time}:F>`;
      const existing = recent.find((message) =>
        message.author.id === client.user.id &&
        (message.content.includes(timestamp) ||
          message.embeds.some((embed) => embed.description?.includes(timestamp))));
      const message = existing ? await existing.edit(post) : await channel.send(post);
      event.messageId = message.id;
      await save();
    }
    const message = await channel.messages.fetch(event.messageId);
    if (!event.resultsGuideId) {
      const thread = message.hasThread
        ? await client.channels.fetch(message.id)
        : await message.startThread({
            name: `Matches and results · ${new Date(event.start).toISOString().slice(0, 10)}`,
          });
      const recent = await thread.messages.fetch({ limit: 25 });
      const existing = recent.find((entry) =>
        entry.author.id === client.user.id &&
        entry.embeds.some((embed) => embed.title === resultsGuide.title));
      const guide = existing ?? await thread.send({
        embeds: [resultsGuide],
        allowedMentions: { parse: [] },
      });
      event.resultsGuideId = guide.id;
    }
    event.closed = !open;
    await save();
  };

  let needsRefresh = refresh;
  const tick = () => run(async () => {
    const now = new Date();
    if (event && now.getTime() >= event.start) {
      if (!event.closed) await updatePost();
      // Keep tonight's signup visible until Thursday.
      if (now.toISOString().slice(0, 10) === new Date(event.start).toISOString().slice(0, 10)) return;
    }
    if (!event || event.closed) {
      const day = new Date(now);
      day.setUTCDate(day.getUTCDate() + (3 - day.getUTCDay() + 7) % 7);
      day.setUTCHours(19, 30, 0, 0);
      if (londonTime.format(day) !== "19:30") day.setUTCHours(18);
      if (day <= now) day.setUTCDate(day.getUTCDate() + 7);
      if (londonTime.format(day) !== "19:30") {
        day.setUTCHours(day.getUTCHours() === 19 ? 18 : 19);
      }
      event = { start: day.getTime(), players: [], messageId: null, closed: false };
      await save();
    }
    if (!event.messageId || !event.resultsGuideId || needsRefresh) {
      await updatePost();
      needsRefresh = false;
    }
  });

  const handle = async (interaction) => {
    if (!interaction.isButton() || interaction.channelId !== wednesdayChannelId ||
        !isWednesdayButton(interaction.customId)) return;
    try {
      await interaction.deferReply({ flags: 64 });
      await run(async () => {
        if (interaction.message.id !== event?.messageId || Date.now() >= event.start) {
          await interaction.editReply("Signups for this edition have closed.");
          return;
        }
        const id = interaction.user.id;
        if (interaction.customId === "wednesday:join") {
          if (!event.players.includes(id)) event.players.push(id);
        } else {
          event.players = event.players.filter((player) => player !== id);
        }
        await save();
        needsRefresh = true;
        await updatePost();
        needsRefresh = false;
        const index = event.players.indexOf(id);
        await interaction.editReply(index < 0 ? "You’ve left the signup list." :
          index < 8 ? `You’re signed up in spot ${index + 1}.` :
          `You’re #${index - 7} on the waitlist.`);
      });
    } catch (error) {
      console.error("Wednesday signup interaction:", error.message);
      if (interaction.deferred) {
        await interaction.editReply("The signup post could not be refreshed. Please try again.")
          .catch(console.error);
      }
    }
  };
  return { tick, handle };
}
