const { themes } = require("../shared/botThemes.json");

const gameBots = ["Botterfly", "Botanic", "Botarion", "BotFantom", "BotMarin"]
  .map((name, index) => ({ name, index: index + 15 }));

const nameKey = (name) => name.toLowerCase();
const validTheme = (theme) => theme === "standard" || Object.hasOwn(themes, theme);

function originalBotName(bot, theme) {
  const index = bot.botIndex ?? Number(/^Bot (\d+)$/.exec(bot.canonicalName)?.[1]) - 1;
  return themes[theme]?.[index] ?? bot.canonicalName;
}

function resolveBotNames(hub) {
  const humans = new Set(hub.players.filter(({ isBot }) => !isBot).map(({ pseudo }) => nameKey(pseudo)));
  const bots = hub.players.filter(({ isBot }) => isBot).sort((a, b) => Number(!!b.nameLocked) - Number(!!a.nameLocked));
  const used = new Set(humans);
  const remaining = [];
  for (const bot of bots) {
    const name = bot.nameLocked ? bot.pseudo : originalBotName(bot, hub.theme);
    if (used.has(nameKey(name))) remaining.push(bot);
    else {
      bot.pseudo = name;
      used.add(nameKey(name));
    }
  }
  for (const bot of remaining) {
    const initial = originalBotName(bot, hub.theme);
    let name = initial + "Bot";
    if (used.has(nameKey(name))) {
      name = (themes[hub.theme] ?? []).find((alias) => !used.has(nameKey(alias))) ?? name;
      for (let suffix = 2; used.has(nameKey(name)); suffix++) name = initial + "Bot" + suffix;
    }
    bot.pseudo = name;
    bot.nameLocked = true;
    used.add(nameKey(name));
  }
}

module.exports = { gameBots, validTheme, resolveBotNames };
