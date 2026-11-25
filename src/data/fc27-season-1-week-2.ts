// Published Week 2 lineups and fixture posts from the FC27 Discord channels.
export const weekTwoAnnouncement =
  "https://discord.com/channels/1238030872809181265/1571448077997445220/1575217846936404120";

export const weekTwoDivisions = [
  {
    name: "Platinum",
    players: [
      "stonzy.",
      "wariat_byyyszcz",
      "Araoluwakitan20",
      "dayo.jr",
      "Slixrow.",
      "GlitchNatsuki002",
    ],
    fixturesUrl:
      "https://discord.com/channels/1238030872809181265/1571448089292570784/1574720327643308093",
  },
  {
    name: "Gold",
    players: [
      "sliwkafc",
      "Cero97",
      "XPrincessxangelx",
      "Flcnsmike84",
      "Tomdevalckenaere",
    ],
    fixturesUrl:
      "https://discord.com/channels/1238030872809181265/1571448106812309604/1574720801611976714",
  },
] as const;

export const weekTwoPlayerCount = weekTwoDivisions.reduce(
  (total, division) => total + division.players.length,
  0,
);
