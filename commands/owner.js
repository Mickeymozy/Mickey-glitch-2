import { setTimeout as delay } from 'node:timers/promises';

export async function ownerCommand(ctx) {
  if (!ctx.isOwner) throw new Error('Owner-only command.');

  if (ctx.command === 'self' || ctx.command === 'public') {
    ctx.session.mode = ctx.command === 'self' ? 'self' : 'public';
    return ctx.reply(`Bot mode changed to ${ctx.session.mode}.`);
  }

  if (ctx.command === 'broadcast') {
    const [target, ...messageParts] = ctx.args;
    const text = messageParts.join(' ').trim();
    const validTarget = /^(\d{8,15}@s\.whatsapp\.net|[\d-]{8,30}@g\.us)$/.test(String(target || ''));
    if (!validTarget || !text) {
      throw new Error('Use .broadcast <phone@s.whatsapp.net or group@g.us> <message>. It sends to one explicit chat only.');
    }
    await ctx.sock.sendMessage(target, { text });
    return ctx.reply('Message sent to the specified chat.');
  }

  if (ctx.command === 'logout') {
    await ctx.reply('Logging out this WhatsApp session and removing its local auth files.');
    await delay(500);
    await ctx.session.logout();
    return;
  }

  throw new Error('Unknown owner command.');
}
