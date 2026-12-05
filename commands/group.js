import { downloadContentFromMessage } from '@whiskeysockets/baileys';

function requireGroupAdmin(ctx) {
  if (!ctx.isGroup) throw new Error('This command works only in a WhatsApp group.');
  if (!ctx.isAdmin) throw new Error('Only group admins can use this command.');
}

function targetJid(ctx) {
  const mentioned = ctx.mentions[0];
  if (mentioned) return mentioned;
  const raw = String(ctx.args[0] || '').replace(/[^\d]/g, '');
  if (!/^\d{8,15}$/.test(raw)) throw new Error('Reply to a member or provide a phone number with country code.');
  return `${raw}@s.whatsapp.net`;
}

export async function groupCommand(ctx) {
  requireGroupAdmin(ctx);
  const action = String(ctx.args[0] || '').toLowerCase();
  if (action === 'open' || action === 'close') {
    await ctx.sock.groupSettingUpdate(ctx.chatId, action === 'open' ? 'not_announcement' : 'announcement');
    return ctx.reply(`Group is now ${action === 'open' ? 'open to members' : 'admin-only'}.`);
  }
  throw new Error('Use .group open or .group close.');
}

export async function antilinkCommand(ctx) {
  requireGroupAdmin(ctx);
  const action = String(ctx.args[0] || '').toLowerCase();
  if (!['on', 'off'].includes(action)) throw new Error('Use .antilink on or .antilink off.');
  if (action === 'on') ctx.session.antiLinkGroups.add(ctx.chatId);
  else ctx.session.antiLinkGroups.delete(ctx.chatId);
  return ctx.reply(`Antilink is ${action.toUpperCase()} for this group.`);
}

export async function tagallCommand(ctx) {
  requireGroupAdmin(ctx);
  const metadata = await ctx.session.getGroupMetadata(ctx.chatId);
  const participants = metadata.participants || [];
  if (!participants.length) throw new Error('Could not read group participants.');
  const mentions = participants.map((participant) => participant.id).filter(Boolean);
  const text = `${ctx.args.join(' ') || 'Group members'}\n\n${mentions.map((jid) => `@${jid.split('@')[0]}`).join(' ')}`;
  return ctx.sock.sendMessage(ctx.chatId, { text, mentions }, { quoted: ctx.message });
}

export async function hidetagCommand(ctx) {
  requireGroupAdmin(ctx);
  const metadata = await ctx.session.getGroupMetadata(ctx.chatId);
  const mentions = (metadata.participants || []).map((participant) => participant.id).filter(Boolean);
  if (!mentions.length) throw new Error('Could not read group participants.');
  return ctx.sock.sendMessage(ctx.chatId, { text: ctx.args.join(' ') || '\u200b', mentions }, { quoted: ctx.message });
}

export async function memberCommand(ctx) {
  requireGroupAdmin(ctx);
  const actions = {
    kick: 'remove',
    add: 'add',
    promote: 'promote',
    demote: 'demote'
  };
  const action = actions[ctx.command];
  if (!action) throw new Error('Unsupported group action.');
  const target = targetJid(ctx);
  await ctx.sock.groupParticipantsUpdate(ctx.chatId, [target], action);
  return ctx.reply(`${ctx.command} request sent for @${target.split('@')[0]}.`);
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
    const quoted = ctx.message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imageMessage = quoted?.imageMessage || quoted?.stickerMessage;
    if (!imageMessage) throw new Error('Jibu picha au sticker kwa .setgpp.');
    const stream = await downloadContentFromMessage(imageMessage, 'image');
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    await ctx.sock.updateProfilePicture(ctx.chatId, Buffer.concat(chunks));
    return ctx.reply('Picha ya group imebadilishwa.');
  }

  throw new Error('Command ya group haijulikani.');
}
