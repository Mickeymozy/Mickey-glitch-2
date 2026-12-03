import { sendRichMenu } from '../lib/baileysWrapper.js';

const commandList = [
  '.menu / .help',
  '.ping / .alive',
  '.tagall / .hidetag',
  '.kick / .add / .promote / .demote',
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
  return ctx.sock.sendMessage(ctx.chatId, { text: `Pong.\nLatency: ${elapsed} ms` }, { quoted: ctx.message });
}

export async function aliveCommand(ctx) {
  const uptime = Math.floor(process.uptime());
  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const seconds = uptime % 60;
  return sendRichMenu(ctx.sock, ctx.chatId, {
    title: 'Bot is online',
    body: `Session: ${ctx.session.phoneNumber}\nUptime: ${hours}h ${minutes}m ${seconds}s\nMode: ${ctx.session.mode}`,
    footer: 'MICKEYTEAM BOT',
    quoted: ctx.message
  });
}
