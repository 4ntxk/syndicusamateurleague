import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

const reportButtons = (reportId, disabled = false) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`fc27-confirm:${reportId}`)
      .setLabel("Confirm result")
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`fc27-dispute:${reportId}`)
      .setLabel("Dispute")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
  );

const reportEmbed = (report) =>
  new EmbedBuilder()
    .setTitle(
      `${report.fixtureId} · ${report.homeUsername} ${report.homeGoals}–${report.awayGoals} ${report.awayUsername}`,
    )
    .setColor(
      report.status === "confirmed"
        ? 0x10b981
        : report.status === "disputed"
          ? 0xef4444
          : 0xf59e0b,
    )
    .setDescription(
      `Status: **${report.status.toUpperCase()}**\nReported by <@${report.reporterUserId}>. Confirmation required from <@${report.opponentUserId}>.`,
    )
    .setImage(report.screenshotUrl)
    .setFooter({ text: `SAL FC27 report ${report.id}` })
    .setTimestamp(new Date(report.createdAt));

const replyLines = async (interaction, lines) => {
  const chunks = [];
  for (let index = 0; index < lines.length; index += 20) {
    chunks.push(lines.slice(index, index + 20).join("\n"));
  }
  await interaction.reply({
    content: chunks.shift() || "No entries.",
    ephemeral: true,
  });
  for (const chunk of chunks) {
    await interaction.followUp({ content: chunk, ephemeral: true });
  }
};

export function createDiscordCommandHandler({ readReports, writeReports, readRoster, readFixtures, syncConfirmedResult }) {
  return async (interaction) => {
    try {
      if (interaction.isButton()) {
        const [action, reportId] = interaction.customId.split(":");
        if (!action?.startsWith("fc27-") || !reportId) return;
        const data = readReports();
        const report = data.reports.find(
          (candidate) => candidate.id === reportId,
        );

        if (!report || interaction.user.id !== report.opponentUserId) {
          await interaction.reply({
            content: "Only the opponent may review this result.",
            ephemeral: true,
          });
          return;
        }
        if (report.status !== "pending") {
          await interaction.reply({
            content: `This result is already ${report.status}.`,
            ephemeral: true,
          });
          return;
        }

        report.status = action === "fc27-confirm" ? "confirmed" : "disputed";
        report.reviewedAt = new Date().toISOString();
        report.reviewedByUserId = interaction.user.id;
        await writeReports(data);
        if (report.status === "confirmed") {
          try {
            await syncConfirmedResult(report);
          } catch (error) {
            console.error(
              "Confirmed result could not sync to the website:",
              error,
            );
          }
        }
        await interaction.update({
          embeds: [reportEmbed(report)],
          components: [reportButtons(report.id, true)],
          allowedMentions: { parse: [] },
        });
        return;
      }

      if (!interaction.isChatInputCommand()) return;

      if (interaction.commandName === "sal-status") {
        await interaction.reply({
          content: "SAL League Manager is online and ready.",
          ephemeral: true,
        });
        return;
      }
      if (interaction.commandName === "sal-help") {
        await interaction.reply({
          embeds: [
            new EmbedBuilder()
              .setTitle("SAL League Manager commands")
              .setColor(0x8b5cf6)
              .setDescription(
                "Use **Join** or **Leave** in <#1579572758801682432> for Ultimate Team Wednesdays. Find your matches and post results in the weekly thread.",
              )
              .addFields(
                { name: "General commands", value: "`/sal-help` shows this guide. `/sal-status` checks whether the bot is online." },
                { name: "Questions", value: "Use <#1550453213117939802> or contact an organiser privately if you need to share sensitive evidence." },
              ),
          ],
          ephemeral: true,
        });
        return;
      }
      if (interaction.commandName === "sal-audit") {
        await interaction.reply({
          content: "Run `npm run discord:audit` in the SAL project.",
          ephemeral: true,
        });
        return;
      }
      if (interaction.commandName === "fc27-roster") {
        const division = interaction.options.getString("division");
        const players = readRoster().players.filter(
          (player) => !division || player.division === division,
        );
        await replyLines(
          interaction,
          players.map(
            (player) =>
              `**${player.division}** · ${player.discordUserId ? `<@${player.discordUserId}>` : player.discordUsername} · EA ID: ${player.eaId}`,
          ),
        );
        return;
      }
      if (interaction.commandName === "fc27-fixtures") {
        const division = interaction.options.getString("division");
        const divisionFixtures = readFixtures().fixtures.filter(
          (fixture) => !division || fixture.division === division,
        );
        await replyLines(
          interaction,
          divisionFixtures.map(
            (fixture) =>
              `**${fixture.id}** · ${fixture.homeDiscordUsername} vs ${fixture.awayDiscordUsername}`,
          ),
        );
        return;
      }
      if (interaction.commandName === "fc27-test-report") {
        await interaction.deferReply({ ephemeral: true });
        const myGoals = interaction.options.getInteger("my-goals", true);
        const opponentGoals = interaction.options.getInteger(
          "opponent-goals",
          true,
        );
        const screenshot = interaction.options.getAttachment("screenshot", true);
        const data = readReports();
        const report = {
          id: `TEST-${interaction.id}`,
          fixtureId: "TEST-FIXTURE",
          division: "Test",
          homeUsername: `${interaction.user.username} (Test)`,
          awayUsername: "Test Away Player",
          homeGoals: myGoals,
          awayGoals: opponentGoals,
          reporterUserId: interaction.user.id,
          opponentUserId: interaction.user.id,
          screenshotUrl: screenshot.url,
          status: "pending",
          test: true,
          createdAt: new Date().toISOString(),
        };
        if (data.reports.some((entry) => entry.id === report.id)) {
          await interaction.editReply("This test report was already submitted.");
          return;
        }
        const resultsForum = interaction.guild.channels.cache.find(
          (channel) =>
            channel.name === "fc27-results" && channel.isThreadOnly(),
        );
        if (!resultsForum) throw new Error("#fc27-results forum was not found.");

        const thread = await resultsForum.threads.create({
          name: `TEST · FC27 result workflow · ${interaction.user.username}`.slice(
            0,
            100,
          ),
          message: {
            content: `<@${interaction.user.id}> this is a test. Select **Confirm result** or **Dispute** below.`,
            embeds: [reportEmbed(report)],
            components: [reportButtons(report.id)],
            allowedMentions: { users: [interaction.user.id] },
          },
        });
        report.threadId = thread.id;
        data.reports.push(report);
        await writeReports(data);
        await interaction.editReply(
          `Test report created: <#${thread.id}>. This does not affect fixtures or standings.`,
        );
        return;
      }
      if (interaction.commandName !== "fc27-report") return;

      const fixtureId = interaction.options
        .getString("fixture", true)
        .trim()
        .toUpperCase();
      const myGoals = interaction.options.getInteger("my-goals", true);
      const opponentGoals = interaction.options.getInteger(
        "opponent-goals",
        true,
      );
      const screenshot = interaction.options.getAttachment("screenshot", true);
      const fixture = readFixtures().fixtures.find(
        (candidate) => candidate.id === fixtureId,
      );

      if (!fixture) {
        await interaction.reply({
          content: "Fixture not found.",
          ephemeral: true,
        });
        return;
      }
      const isHome = fixture.homeDiscordUserId === interaction.user.id;
      const isAway = fixture.awayDiscordUserId === interaction.user.id;
      if (!isHome && !isAway) {
        await interaction.reply({
          content: "You are not a player in this fixture.",
          ephemeral: true,
        });
        return;
      }
      if (myGoals < opponentGoals) {
        await interaction.reply({
          content: "The winner normally reports the result.",
          ephemeral: true,
        });
        return;
      }

      const opponentUserId = isHome
        ? fixture.awayDiscordUserId
        : fixture.homeDiscordUserId;
      if (!opponentUserId) {
        await interaction.reply({
          content: "The opponent's Discord account is not linked yet.",
          ephemeral: true,
        });
        return;
      }

      const data = readReports();
      const existing = data.reports.find(
        (report) =>
          report.fixtureId === fixture.id &&
          ["pending", "confirmed"].includes(report.status),
      );
      if (existing) {
        await interaction.reply({
          content: `This fixture already has a ${existing.status} report.`,
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply({ ephemeral: true });
      const report = {
        id: `R-${interaction.id}`,
        fixtureId: fixture.id,
        division: fixture.division,
        homeUsername: fixture.homeDiscordUsername,
        awayUsername: fixture.awayDiscordUsername,
        homeGoals: isHome ? myGoals : opponentGoals,
        awayGoals: isHome ? opponentGoals : myGoals,
        reporterUserId: interaction.user.id,
        opponentUserId,
        screenshotUrl: screenshot.url,
        status: "pending",
        createdAt: new Date().toISOString(),
      };
      const resultsForum = interaction.guild.channels.cache.find(
        (channel) => channel.name === "fc27-results" && channel.isThreadOnly(),
      );
      if (!resultsForum) throw new Error("#fc27-results forum was not found.");

      const thread = await resultsForum.threads.create({
        name: `${fixture.id} · ${report.homeUsername} vs ${report.awayUsername}`.slice(
          0,
          100,
        ),
        message: {
          content: `<@${opponentUserId}> please confirm or dispute this result.`,
          embeds: [reportEmbed(report)],
          components: [reportButtons(report.id)],
          allowedMentions: { users: [opponentUserId] },
        },
      });
      report.threadId = thread.id;
      data.reports.push(report);
      await writeReports(data);
      await interaction.editReply(`Result submitted: <#${thread.id}>`);
    } catch (error) {
      console.error("Discord command failed:", error.message);
      const message = "Something went wrong. Organisers have been notified.";
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content: message, ephemeral: true });
      } else {
        await interaction.reply({ content: message, ephemeral: true });
      }
    }
  };
}

export async function syncResult(report, secret, resultsApiUrl) {
  if (report.test) return;
  if (!secret) {
    throw new Error("FC27 result sync secret is not configured.");
  }

  const response = await fetch(resultsApiUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      fixtureId: report.fixtureId,
      division: report.division,
      homeUsername: report.homeUsername,
      awayUsername: report.awayUsername,
      homeGoals: report.homeGoals,
      awayGoals: report.awayGoals,
    }),
  });
  if (!response.ok) {
    throw new Error(`Website result sync failed (${response.status}).`);
  }
}
