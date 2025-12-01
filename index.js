require('dotenv').config();
const fs = require('fs-extra');
const express = require('express');
const bodyParser = require('body-parser');
const { Client, GatewayIntentBits, EmbedBuilder } = require('discord.js');

const {
  BOT_TOKEN,
  GUILD_ID,
  PLAYER_LIST_CHANNEL,
  ANNOUNCEMENT_CHANNEL,
  DEATH_LOG_CHANNEL,
  ROLE_ID_MENTION,
  BANNER_URL,
  API_SECRET,
  PORT
} = process.env;

if (!BOT_TOKEN || !API_SECRET || !PLAYER_LIST_CHANNEL) {
  console.error("Missing required env variables. See README.");
  process.exit(1);
}

const MESSAGE_STORE = './messageStore.json';
const app = express();
app.use(bodyParser.json({ limit: '256kb' }));

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages]
});

async function readStore() {
  try {
    const data = await fs.readFile(MESSAGE_STORE, 'utf8');
    return JSON.parse(data);
  } catch (e) {
    return {};
  }
}

async function writeStore(obj) {
  await fs.writeFile(MESSAGE_STORE, JSON.stringify(obj, null, 2));
}

async function getOrCreatePlayerListMessage() {
  const store = await readStore();
  let channel = await client.channels.fetch(PLAYER_LIST_CHANNEL);

  // Try fetch message if ID exists
  if (store.playerListMessageId) {
    try {
      const msg = await channel.messages.fetch(store.playerListMessageId);
      return msg; // FOUND → Good!
    } catch (e) {
      console.log("[BOT] Player list message not found. Recreating...");
    }
  }

  // Create new message
  const embed = new EmbedBuilder()
    .setTitle("👥 Current Server Members")
    .setDescription("_No players online_")
    .setColor(0x3498db)
    .setFooter({ text: "Live player list — auto-updates on join / leave" })
    .setTimestamp();

  const msg = await channel.send({ embeds: [embed] });

  // Save new message ID
  await writeStore({ playerListMessageId: msg.id });

  console.log("[BOT] Created new player list message:", msg.id);

  return msg;
}


async function updatePlayerListEmbed(players) {
  // players = [ { id: "1", name: "Hrithic" }, ... ]
  const message = await getOrCreatePlayerListMessage();
  const embed = new EmbedBuilder()
    .setTitle('👥 Current Server Members')
    .setColor(0x3498db)
    .setTimestamp()
    .setFooter({ text: 'Live player list — auto-updates on join / leave' });

  if (!players || players.length === 0) {
    embed.setDescription('_No players online_');
  } else {
    // sort by id numeric ascending
    players.sort((a,b) => Number(a.id) - Number(b.id));
    // Build fields or a description
    let desc = '';
    for (const p of players) {
      // protect against long names
      const safeName = p.name ? p.name.replace(/[`*_~]/g,'') : 'Unknown';
      desc += `• **${safeName}** — \`id: ${p.id}\`\n`;
    }
    embed.setDescription(desc);
    embed.setFooter({ text: `${players.length} player(s) online` });
  }

//   await message.edit({ embeds: [embed] });
await message.edit({ embeds: [embed] }).catch(err => {
    console.log("[BOT] Failed to edit message:", err.message);
});
}

async function sendAnnouncement(kind, extraText) {
  // kind: up | down | restart
  const channel = await client.channels.fetch(ANNOUNCEMENT_CHANNEL);
  let title, desc, color;

  if (kind === 'up') {
    title = '🟢 Server Online';
    desc = `**Server is up and running!**\n${extraText || 'Connect to the city and have fun!'}`;
    color = 0x2ecc71;
  } else if (kind === 'down') {
    title = '🔴 Server Offline';
    desc = `**Server is offline**\n${extraText || 'We will be back soon.'}`;
    color = 0xe74c3c;
  } else {
    title = '🔁 Server Restarting';
    desc = `**Server is restarting**\n${extraText || 'Please wait a moment and rejoin.'}`;
    color = 0xf1c40f;
  }

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(`${ROLE_ID_MENTION ? `<@&${ROLE_ID_MENTION}> \n\n` : ''}${desc}`)
    .setColor(color)
    .setImage(BANNER_URL || null)
    .setTimestamp()
    .setFooter({ text: 'Server status' });

  await channel.send({ embeds: [embed] });
}

async function sendDeathLog(data) {
  // data: { victimId, victimName, killerId, killerName, killerType, weaponHash, reason }
  const channel = await client.channels.fetch(DEATH_LOG_CHANNEL);

  const embed = new EmbedBuilder()
    .setTitle('💀 Player Death')
    .addFields(
      { name: 'Victim', value: `${data.victimName || ('Player ' + data.victimId)}`, inline: true },
      { name: 'Killer', value: `${data.killerName || data.killerType || 'Unknown'}`, inline: true },
      { name: 'Weapon / Cause', value: `${data.weaponName || ('Hash: ' + String(data.weaponHash || 'Unknown'))}`, inline: false }
    )
    .setColor(0xe74c3c)
    .setTimestamp()
    .setFooter({ text: data.reason || 'Death log' });

  await channel.send({ embeds: [embed] });
}

/* ---------- Express API (FiveM calls these endpoints) ---------- */

/* middleware to check secret */
function requireSecret(req, res, next) {
  const secret = req.headers['x-api-secret'] || req.query.secret;
  if (!secret || secret !== API_SECRET) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  next();
}

/* update player list (bulk) */
app.post('/api/playerlist', requireSecret, async (req, res) => {
  // body: { players: [ { id: "1", name: "Hrithic" }, ... ] }
  try {
    const players = req.body.players || [];
    await updatePlayerListEmbed(players);
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});

/* announcement endpoint */
app.post('/api/announce', requireSecret, async (req, res) => {
  // body: { kind: "up"|"down"|"restart", text: "optional text" }
  console.log("[BOT] Received announcement request:", req.body);
  try {
    const kind = req.body.kind || 'up';
    const text = req.body.text || '';
    await sendAnnouncement(kind, text);
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});

/* death log endpoint */
app.post('/api/death', requireSecret, async (req, res) => {
  try {
    const data = req.body || {};
    await sendDeathLog(data);
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});

/* health check */
app.get('/api/health', (req, res) => res.json({ ok: true }));

/* ---------- Start server and login to discord ---------- */
client.once('ready', async () => {
  console.log(`Bot logged in as ${client.user.tag}`);
  // Ensure player list message exists (create if not)
  try {
    await getOrCreatePlayerListMessage();
  } catch (e) {
    console.warn('Could not create player list on startup:', e.message || e);
  }
});

client.login(BOT_TOKEN).catch(err => {
  console.error('Failed to login:', err);
  process.exit(1);
});

app.listen(PORT || 3000, () => {
  console.log('Express listening on port', PORT || 3000);
});
