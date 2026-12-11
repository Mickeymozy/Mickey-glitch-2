import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { downloadContentFromMessage } from '@mickeyteam/baileys';
import { AIRich, ButtonV2 } from '../lib/messagebuilder.js';
import config from '../config.js';

const COMMANDS = [
  '.menu / .help', '.alive / .stats', '.ping', '.owner',
  '.group open|close', '.antilink on|off', '.setgname', '.setgdesc', '.setgpp', '.mute', '.unmute',
  '.tagall', '.hidetag', '.kick', '.add', '.promote', '.demote', '.getpp',
  '.poll', '.weather', '.sticker / .s', '.toimg', '.viewonce / .vv',
  '.self', '.public', '.broadcast', '.logout', '.addcmd', '.update',
  '.download / .tiktok / .facebook / .instagram / .twitter / .play',
  '.jid', '.admins', '.invite', '.revokeinvite'
];

function quotedMessage(message) {
  return message?.message?.extendedTextMessage?.contextInfo?.quotedMessage || null;
}

function formatUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = Math.floor(seconds % 60);
  return [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`, `${rest}s`].filter(Boolean).join(' ');
}

function requireGroupAdmin(ctx) {
  if (!ctx.isGroup) throw new Error('Command hii inatumika ndani ya group pekee.');
  if (!ctx.isAdmin) throw new Error('Ni admin wa group pekee anayeweza kutumia command hii.');
}

function groupTarget(ctx) {
  const mentioned = ctx.mentions[0];
  if (mentioned) return mentioned;
  const digits = String(ctx.args[0] || '').replace(/\D/g, '');
  if (!/^\d{8,15}$/.test(digits)) throw new Error('Taja member kwa mention au weka namba yenye country code.');
  return `${digits}@s.whatsapp.net`;
}

async function downloadMedia(media, type) {
  const stream = await downloadContentFromMessage(media, type);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function sendButtonCard(ctx, { title, body, footer, buttons, fallbackText }) {
  const builder = new ButtonV2(ctx.sock)
    .setTitle(title)
    .setBody(body)
    .setFooter(footer);
  for (const [label, command] of buttons) builder.button(label, command);
  return builder.send(ctx.chatId, { quoted: ctx.message, fallbackText });
}

async function sendRichCard(ctx, { title, subtitle = '', body, footer = config.bot.footer, suggestions = [] }) {
  try {
    const rich = new AIRich(ctx.sock)
      .setTitle(title)
      .setSubtitle(subtitle)
      .addText(body)
      .setFooter(footer);
    if (suggestions.length) rich.addSuggest(suggestions);
    return await rich.send(ctx.chatId, {
      quoted: ctx.message,
      fallbackText: `${title}${subtitle ? ` - ${subtitle}` : ''}\n\n${body}`
    });
  } catch {
    return ctx.reply(`${title}${subtitle ? ` - ${subtitle}` : ''}\n\n${body}`);
  }
}

function botTitle(suffix = '') {
  return suffix ? `${config.bot.name} ${suffix}` : config.bot.name;
}

export async function menuCommand(ctx) {
  const body = COMMANDS.join('\n');
  return sendButtonCard(ctx, {
    title: botTitle('MENU'),
    body,
    footer: `Session ${ctx.session.phoneNumber}`,
    buttons: [['Alive', '.alive'], ['Ping', '.ping'], ['Owner', '.owner']],
    fallbackText: `${botTitle('MENU')}\n\n${body}`
  });
}

export async function pingCommand(ctx) {
  const started = performance.now();
  const latency = Math.round(performance.now() - started);
  const total = os.totalmem();
  const free = os.freemem();
  const body = [
    `Latency: ${latency} ms`,
    `Uptime: ${formatUptime(process.uptime())}`,
    `CPU: ${os.cpus().length} cores`,
    `RAM: ${((total - free) / 1024 ** 3).toFixed(1)} / ${(total / 1024 ** 3).toFixed(1)} GB`,
    `Bot RAM: ${(process.memoryUsage().rss / 1024 ** 3).toFixed(2)} GB`
  ].join('\n');
  return sendButtonCard(ctx, {
    title: botTitle('SPEEDTEST'), body, footer: `${latency} ms`,
    buttons: [['Menu', '.menu'], ['Stats', '.stats'], ['Alive', '.alive']], fallbackText: body
  });
}

export async function aliveCommand(ctx) {
  const total = os.totalmem();
  const free = os.freemem();
  const usedPercent = ((total - free) / total) * 100;
  const now = new Date();
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Dar_es_Salaam', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).format(now);
  const body = [
    `User: ${ctx.message.pushName || 'Guest'}`,
    `Date: ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'Africa/Dar_es_Salaam' }).format(now)}`,
    `Time: ${time} EAT`,
    'Status: Online',
    `Bot uptime: ${formatUptime(process.uptime())}`,
    `Server uptime: ${formatUptime(os.uptime())}`,
    `RAM: ${usedPercent.toFixed(1)}% (${((total - free) / 1024 ** 3).toFixed(1)} / ${(total / 1024 ** 3).toFixed(1)} GB)`,
    `CPU: ${os.cpus()[0]?.model?.split('@')[0].trim() || 'Unknown'} (${os.cpus().length} cores)`,
    `OS: ${os.platform()} ${os.arch()}`,
    `Health: ${usedPercent < 85 ? 'Healthy' : 'Memory use is high'}`
  ].join('\n');

  try {
    const rich = new AIRich(ctx.sock)
      .setTitle(botTitle('STATUS'))
      .setSubtitle(`Session ${ctx.session.phoneNumber}`)
      .addText(body)
      .addText(`Mode: ${ctx.session.mode}`)
      .setFooter(config.bot.footer);
    return await rich.send(ctx.chatId, { quoted: ctx.message, fallbackText: body });
  } catch {
    return sendButtonCard(ctx, {
      title: botTitle('STATUS'), body, footer: `Session ${ctx.session.phoneNumber}`,
      buttons: [['Menu', '.menu'], ['Ping', '.ping']], fallbackText: body
    });
  }
}

export async function groupCommand(ctx) {
  requireGroupAdmin(ctx);
  const action = String(ctx.args[0] || '').toLowerCase();
  if (!['open', 'close'].includes(action)) throw new Error('Tumia .group open au .group close.');
  await ctx.sock.groupSettingUpdate(ctx.chatId, action === 'open' ? 'not_announcement' : 'announcement');
  return ctx.reply(action === 'open' ? 'Group sasa iko wazi kwa members.' : 'Group sasa ni admins pekee.');
}

export async function antilinkCommand(ctx) {
  requireGroupAdmin(ctx);
  const action = String(ctx.args[0] || '').toLowerCase();
  if (!['on', 'off'].includes(action)) throw new Error('Tumia .antilink on au .antilink off.');
  if (action === 'on') ctx.session.antiLinkGroups.add(ctx.chatId);
  else ctx.session.antiLinkGroups.delete(ctx.chatId);
  return ctx.reply(`Antilink ${action === 'on' ? 'imewashwa' : 'imezimwa'}.`);
}

export async function memberCommand(ctx) {
  requireGroupAdmin(ctx);
  const action = { kick: 'remove', add: 'add', promote: 'promote', demote: 'demote' }[ctx.command];
  if (!action) throw new Error('Aina ya member action haijulikani.');
  const target = groupTarget(ctx);
  await ctx.sock.groupParticipantsUpdate(ctx.chatId, [target], action);
  return ctx.reply(`Ombi la ${ctx.command} limetumwa kwa @${target.split('@')[0]}.`);
}

export async function tagallCommand(ctx) {
  requireGroupAdmin(ctx);
  const metadata = await ctx.session.getGroupMetadata(ctx.chatId);
  const mentions = (metadata.participants || []).map((participant) => participant.id).filter(Boolean);
  if (!mentions.length) throw new Error('Imeshindikana kupata members wa group.');
  const label = ctx.args.join(' ') || 'Group members';
  const text = `${label}\n\n${mentions.map((jid) => `@${jid.split('@')[0]}`).join(' ')}`;
  return ctx.sock.sendMessage(ctx.chatId, { text, mentions }, { quoted: ctx.message });
}

export async function hidetagCommand(ctx) {
  requireGroupAdmin(ctx);
  const metadata = await ctx.session.getGroupMetadata(ctx.chatId);
  const mentions = (metadata.participants || []).map((participant) => participant.id).filter(Boolean);
  if (!mentions.length) throw new Error('Imeshindikana kupata members wa group.');
  return ctx.sock.sendMessage(ctx.chatId, { text: ctx.args.join(' ') || '\u200b', mentions }, { quoted: ctx.message });
}

export async function groupManageCommand(ctx) {
  requireGroupAdmin(ctx);
  const value = ctx.args.join(' ').trim();
  if (ctx.command === 'setgname') {
    if (!value) throw new Error('Tumia .setgname <jina jipya>.');
    await ctx.sock.groupUpdateSubject(ctx.chatId, value);
    return ctx.reply('Jina la group limebadilishwa.');
  }
  if (ctx.command === 'setgdesc') {
    if (!value) throw new Error('Tumia .setgdesc <maelezo mapya>.');
    await ctx.sock.groupUpdateDescription(ctx.chatId, value);
    return ctx.reply('Maelezo ya group yamebadilishwa.');
  }
  if (ctx.command === 'setgpp') {
    const quoted = quotedMessage(ctx.message);
    const media = quoted?.imageMessage || quoted?.stickerMessage;
    if (!media) throw new Error('Jibu picha au sticker kwa .setgpp.');
    await ctx.sock.updateProfilePicture(ctx.chatId, await downloadMedia(media, 'image'));
    return ctx.reply('Picha ya group imebadilishwa.');
  }
  throw new Error('Group command haijulikani.');
}

export async function muteCommand(ctx) {
  requireGroupAdmin(ctx);
  await ctx.sock.groupSettingUpdate(ctx.chatId, 'announcement');
  return sendRichCard(ctx, {
    title: botTitle('GROUP'), subtitle: 'Muted',
    body: 'Group imefungwa kwa members; admins pekee wanaweza kutuma ujumbe.',
    suggestions: ['.unmute', '.admins']
  });
}

export async function unmuteCommand(ctx) {
  requireGroupAdmin(ctx);
  await ctx.sock.groupSettingUpdate(ctx.chatId, 'not_announcement');
  return sendRichCard(ctx, {
    title: botTitle('GROUP'), subtitle: 'Open',
    body: 'Group imefunguliwa kwa members.',
    suggestions: ['.mute', '.tagall']
  });
}

export async function getProfilePictureCommand(ctx) {
  const rawNumber = String(ctx.args[0] || '').replace(/\D/g, '');
  const target = ctx.mentions[0] || (rawNumber ? `${rawNumber}@s.whatsapp.net` : ctx.senderJid);
  const imageUrl = await ctx.sock.profilePictureUrl(target, 'image');
  return ctx.sock.sendMessage(ctx.chatId, {
    image: { url: imageUrl },
    caption: `Picha ya profile ya @${target.split('@')[0]}`,
    mentions: [target]
  }, { quoted: ctx.message });
}

export async function pollCommand(ctx) {
  const [question = '', ...values] = ctx.argsText.split('|').map((value) => value.trim());
  const options = values.filter(Boolean);
  if (!question || options.length < 2 || options.length > 12) {
    throw new Error('Tumia .poll Swali | Chaguo 1 | Chaguo 2 (hadi chaguo 12).');
  }
  if (new Set(options.map((value) => value.toLocaleLowerCase())).size !== options.length) {
    throw new Error('Kila chaguo la poll lazima liwe tofauti.');
  }
  return ctx.sock.sendMessage(ctx.chatId, {
    poll: { name: question, values: options, selectableCount: 1 }
  }, { quoted: ctx.message });
}

export async function weatherCommand(ctx) {
  const city = ctx.argsText.trim();
  if (!city) throw new Error('Tumia .weather <mji>, mfano .weather Dar es Salaam.');
  const geoUrl = new URL(config.apis.weather.geoUrl);
  geoUrl.search = new URLSearchParams({ name: city, count: '1', language: 'en', format: 'json' });
  const geoResponse = await fetch(geoUrl, { signal: AbortSignal.timeout(config.apis.weather.timeoutMs) });
  if (!geoResponse.ok) throw new Error(`Huduma ya hali ya hewa imejibu HTTP ${geoResponse.status}.`);
  const location = (await geoResponse.json()).results?.[0];
  if (!location) throw new Error(`Mji "${city}" haujapatikana.`);

  const weatherUrl = new URL(config.apis.weather.forecastUrl);
  weatherUrl.search = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
    timezone: 'auto'
  });
  const weatherResponse = await fetch(weatherUrl, { signal: AbortSignal.timeout(config.apis.weather.timeoutMs) });
  if (!weatherResponse.ok) throw new Error(`Hali ya hewa haipatikani sasa (HTTP ${weatherResponse.status}).`);
  const current = (await weatherResponse.json()).current;
  if (!current) throw new Error('Hakuna taarifa ya hali ya hewa kwa sasa.');
  return sendRichCard(ctx, {
    title: botTitle('WEATHER'), subtitle: `${location.name}, ${location.country || ''}`,
    body: [
      `Joto: ${current.temperature_2m}°C`,
      `Linahisiwa: ${current.apparent_temperature}°C`,
      `Unyevu: ${current.relative_humidity_2m}%`,
      `Upepo: ${current.wind_speed_10m} km/h`,
      `Weather code: ${current.weather_code}`
    ].join('\n'),
    suggestions: ['.weather Dar es Salaam', '.weather Dodoma']
  });
}

export async function downloadCommand(ctx) {
  const url = ctx.argsText.trim();
  if (!/^https?:\/\/\S+/i.test(url)) {
    throw new Error(`Tumia ${ctx.prefix}${ctx.command} <link>, mfano ${ctx.prefix}${ctx.command} https://example.com/video`);
  }

  await ctx.reply(`${botTitle('DOWNLOAD')} inachakata link...`);

  const response = await fetch(config.apis.download.url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(config.apis.download.timeoutMs)
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error?.code || payload.error?.text || payload.error || `Download API imejibu HTTP ${response.status}.`);
  }

  const candidates = [
    payload.url,
    payload.download_url,
    payload.data?.url,
    payload.result?.url,
    payload.media?.url,
    ...(Array.isArray(payload.results) ? payload.results.map((item) => item.url || item.download_url || item.link).filter(Boolean) : [])
  ].filter(Boolean);

  if (!candidates.length) {
    throw new Error('API haikurudisha link ya media. Tumia link nyingine au uangalie DOWNLOAD_API_URL kwenye config.js.');
  }

  const mediaUrl = candidates[0];
  const mediaResponse = await fetch(mediaUrl, { signal: AbortSignal.timeout(config.apis.download.timeoutMs) });
  if (!mediaResponse.ok) throw new Error(`Media haikupakuliwa (HTTP ${mediaResponse.status}).`);

  const mediaBuffer = Buffer.from(await mediaResponse.arrayBuffer());
  if (!mediaBuffer.length) throw new Error('Media iliyorudishwa ni tupu.');
  if (mediaBuffer.length > config.apis.download.maxDownloadBytes) {
    throw new Error(`Media ni kubwa zaidi ya limit ya ${Math.round(config.apis.download.maxDownloadBytes / 1024 / 1024)} MB.`);
  }

  const contentType = mediaResponse.headers.get('content-type') || payload.type || '';
  const title = payload.title || payload.filename || 'Media download';
  if (ctx.command === 'play' || contentType.startsWith('audio/')) {
    return ctx.sock.sendMessage(ctx.chatId, { audio: mediaBuffer, mimetype: contentType || 'audio/mpeg', ptt: false }, { quoted: ctx.message });
  }
  if (contentType.startsWith('image/')) {
    return ctx.sock.sendMessage(ctx.chatId, { image: mediaBuffer, caption: title }, { quoted: ctx.message });
  }
  return ctx.sock.sendMessage(ctx.chatId, {
    video: mediaBuffer,
    mimetype: contentType.startsWith('video/') ? contentType : 'video/mp4',
    caption: `${botTitle('DOWNLOAD')}\n${title}`
  }, { quoted: ctx.message });
}

export async function jidCommand(ctx) {
  const target = ctx.mentions[0] || ctx.args[0] || ctx.senderJid;
  return sendRichCard(ctx, {
    title: botTitle('CONTACT'),
    subtitle: 'WhatsApp identifier',
    body: `JID: ${target}`,
    suggestions: ['.getpp', '.admins']
  });
}

export async function adminsCommand(ctx) {
  requireGroupAdmin(ctx);
  const metadata = await ctx.session.getGroupMetadata(ctx.chatId);
  const admins = (metadata.participants || []).filter((participant) => participant.admin).map((participant) => participant.id);
  if (!admins.length) throw new Error('Hakuna admins waliopatikana kwenye group hii.');
  return ctx.sock.sendMessage(ctx.chatId, {
    text: `${botTitle('ADMINS')}\n\n${admins.map((jid, index) => `${index + 1}. @${jid.split('@')[0]}`).join('\n')}`,
    mentions: admins
  }, { quoted: ctx.message });
}

export async function inviteCommand(ctx) {
  requireGroupAdmin(ctx);
  const code = await ctx.sock.groupInviteCode(ctx.chatId);
  return sendRichCard(ctx, {
    title: botTitle('GROUP INVITE'),
    subtitle: 'Temporary group link',
    body: `https://chat.whatsapp.com/${code}`,
    suggestions: ['.revokeinvite', '.group close']
  });
}

export async function revokeInviteCommand(ctx) {
  requireGroupAdmin(ctx);
  await ctx.sock.groupRevokeInvite(ctx.chatId);
  return sendRichCard(ctx, {
    title: botTitle('GROUP SECURITY'),
    subtitle: 'Invite link revoked',
    body: 'Link ya zamani imeondolewa. Tumia .invite kuunda link mpya.',
    suggestions: ['.invite', '.group close']
  });
}

export async function stickerCommand(ctx) {
  const quoted = quotedMessage(ctx.message);
  const source = quoted?.imageMessage || ctx.message.message?.imageMessage;
  if (!source) throw new Error('Jibu picha ya kawaida kwa .sticker.');
  const buffer = await downloadMedia(source, 'image');
  const sticker = await sharp(buffer, { animated: false }).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
  return ctx.sock.sendMessage(ctx.chatId, { sticker }, { quoted: ctx.message });
}

export async function toImageCommand(ctx) {
  const stickerMessage = quotedMessage(ctx.message)?.stickerMessage;
  if (!stickerMessage) throw new Error('Jibu sticker kwa .toimg.');
  const buffer = await downloadMedia(stickerMessage, 'sticker');
  const image = await sharp(buffer, { animated: false }).png().toBuffer();
  return ctx.sock.sendMessage(ctx.chatId, { image, caption: 'Sticker converted to image.' }, { quoted: ctx.message });
}

export async function viewOnceCommand(ctx) {
  return ctx.reply('Bot hii haitoi wala kuhifadhi view-once media. Muombe aliyetuma akutumie kama picha/video ya kawaida.');
}

export async function ownerCommand(ctx) {
  if (ctx.command === 'owner' || ctx.command === 'ownercmd') {
    const body = 'Owner commands: .self, .public, .broadcast, .logout';
    return sendButtonCard(ctx, {
      title: botTitle('OWNER'), body, footer: 'Owner only',
      buttons: [['Menu', '.menu'], ['Ping', '.ping']], fallbackText: body
    });
  }
  if (!ctx.isOwner) throw new Error('Command hii ni ya owner pekee.');
  if (ctx.command === 'self' || ctx.command === 'public') {
    ctx.session.mode = ctx.command === 'self' ? 'self' : 'public';
    return sendRichCard(ctx, {
      title: botTitle('OWNER'), subtitle: 'Mode changed',
      body: `Bot mode sasa ni ${ctx.session.mode.toUpperCase()}.`,
      suggestions: ['.owner', '.alive', '.menu']
    });
  }
  if (ctx.command === 'logout') {
    await ctx.reply('Natoa WhatsApp session hii.');
    await delay(500);
    return ctx.session.logout();
  }
  if (ctx.command === 'broadcast') {
    const [target, ...parts] = ctx.args;
    const text = parts.join(' ').trim();
    if (!/^\d{8,15}@s\.whatsapp\.net$/.test(String(target || '')) || !text) {
      throw new Error('Tumia .broadcast <namba@s.whatsapp.net> <ujumbe>.');
    }
    await ctx.sock.sendMessage(target, { text: `${config.bot.name}\n\n${text}` });
    return ctx.reply('Ujumbe umetumwa.');
  }
  throw new Error('Owner command haijulikani.');
}
