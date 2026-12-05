import os from 'node:os';
import { sendRichMenu } from '../lib/baileysWrapper.js';

const commandList = [
  '.menu / .help',
  '.ping / .alive',
  '.tagall / .hidetag',
  '.kick / .add / .promote / .demote / .setgname / .setgdesc / .setgpp',
  '.group open|close',
  '.antilink on|off',
  '.sticker / .s / .toimg',
  '.viewonce',
  '.self / .public / .broadcast / .logout'
];

export async function menuCommand(ctx) {
  const body = commandList.join('\n');
  return sendRichMenu(ctx.sock, ctx.chatId, {
    title: 'WhatsApp Bot',
    body,
    footer: `Session ${ctx.session.phoneNumber}`,
    quoted: ctx.message
  });
}

export async function pingCommand(ctx) {
  const started = performance.now();
  const elapsed = Math.round(performance.now() - started);
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const usedMemory = totalMemory - freeMemory;
  const memoryPercent = (usedMemory / totalMemory) * 100;
  const uptime = Math.floor(process.uptime());
  const uptimeText = [
    Math.floor(uptime / 86400) && `${Math.floor(uptime / 86400)}d`,
    Math.floor((uptime % 86400) / 3600) && `${Math.floor((uptime % 86400) / 3600)}h`,
    Math.floor((uptime % 3600) / 60) && `${Math.floor((uptime % 3600) / 60)}m`,
    `${uptime % 60}s`
  ].filter(Boolean).join(' ');
  return ctx.sock.sendMessage(ctx.chatId, {
    text: [
      `Mickey Glitch speedtest: ${elapsed} ms`,
      `Uptime: ${uptimeText}`,
      `CPU cores: ${os.cpus().length}`,
      `System RAM: ${(usedMemory / 1024 ** 3).toFixed(1)} / ${(totalMemory / 1024 ** 3).toFixed(1)} GB (${memoryPercent.toFixed(1)}%)`,
      `Bot RAM: ${(process.memoryUsage().rss / 1024 ** 3).toFixed(2)} GB`
    ].join('\n')
  }, { quoted: ctx.message });
}

export async function aliveCommand(ctx) {
  const formatUptime = (seconds) => {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    return [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`, `${remainingSeconds}s`]
      .filter(Boolean)
      .join(' ');
  };
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const usedMemory = totalMemory - freeMemory;
  const memoryPercent = (usedMemory / totalMemory) * 100;
  const memoryBar = `${'█'.repeat(Math.round(memoryPercent / 10))}${'░'.repeat(10 - Math.round(memoryPercent / 10))}`;
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.split('@')[0].trim() || 'Unknown CPU';
  const platformNames = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
  const platform = platformNames[os.platform()] || os.platform();
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Dar_es_Salaam',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(new Date());
  const health = memoryPercent < 70 ? 'Healthy' : memoryPercent < 85 ? 'Memory use elevated' : 'High memory use';
  const botName = process.env.BOT_NAME || 'Mickey Glitch';

  return sendRichMenu(ctx.sock, ctx.chatId, {
    title: `${botName} Status`,
    body: [
      `User: ${ctx.message.pushName || 'Guest'}`,
      `Date: ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'Africa/Dar_es_Salaam' }).format(new Date())}`,
      `Time: ${time} EAT`,
      'Status: Online',
      `Bot uptime: ${formatUptime(process.uptime())}`,
      `Server uptime: ${formatUptime(os.uptime())}`,
      `System RAM: ${memoryPercent.toFixed(1)}% (${(usedMemory / 1024 ** 3).toFixed(1)} / ${(totalMemory / 1024 ** 3).toFixed(1)} GB)`,
      memoryBar,
      `Bot RAM: ${(process.memoryUsage().rss / 1024 ** 3).toFixed(2)} GB`,
      `CPU: ${cpuModel.split(' ').slice(0, 2).join(' ')} (${cpus.length} cores)`,
      `OS: ${platform} (${os.arch()})`,
      `Health: ${health}`
    ].join('\n'),
    footer: `Session ${ctx.session.phoneNumber} | ${ctx.session.mode}`,
    quoted: ctx.message
  });
}
