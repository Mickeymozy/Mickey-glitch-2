import sharp from 'sharp';
import { downloadMediaMessage, normalizeMessageContent } from '@whiskeysockets/baileys';

const VIEW_ONCE_KEYS = new Set(['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension']);

function containsViewOnce(message) {
  return Boolean(message && typeof message === 'object' && Object.entries(message).some(([key, value]) =>
    VIEW_ONCE_KEYS.has(key) || (value && typeof value === 'object' && containsViewOnce(value))
  ));
}

function getMediaTarget(ctx) {
  const content = ctx.message.message || {};
  const contextInfo = content.extendedTextMessage?.contextInfo ||
    content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo;
  if (!contextInfo?.quotedMessage) return ctx.message;

  return {
    key: {
      remoteJid: ctx.chatId,
      fromMe: false,
      participant: contextInfo.participant,
      id: contextInfo.stanzaId
    },
    message: contextInfo.quotedMessage
  };
}

async function downloadTarget(ctx, target) {
  return downloadMediaMessage(target, 'buffer', { logger: ctx.session.logger }, {
    logger: ctx.session.logger,
    reuploadRequest: (message) => ctx.sock.updateMediaMessage(message)
  });
}

export async function stickerCommand(ctx) {
  const target = getMediaTarget(ctx);
  if (containsViewOnce(target.message)) {
    throw new Error('I will not extract view-once media. Ask the sender to resend it as a regular image or video.');
  }
  const content = normalizeMessageContent(target.message) || target.message || {};
  const media = content.imageMessage;
  if (!media) throw new Error('Send or reply to a regular image with .sticker. Video conversion is not enabled.');
  if (Number(media.fileLength || 0) > 16 * 1024 * 1024) throw new Error('Media is larger than the 16 MB limit.');

  const buffer = await downloadTarget(ctx, target);
  return ctx.sock.sendMessage(ctx.chatId, { sticker: buffer }, { quoted: ctx.message });
}

export async function toImageCommand(ctx) {
  const target = getMediaTarget(ctx);
  const content = normalizeMessageContent(target.message) || target.message || {};
  if (!content.stickerMessage || containsViewOnce(target.message)) {
    throw new Error('Reply to a regular sticker with .toimg. View-once media is not recovered.');
  }
  const buffer = await downloadTarget(ctx, target);
  const image = await sharp(buffer).png().toBuffer();
  return ctx.sock.sendMessage(ctx.chatId, { image, caption: 'Converted from sticker.' }, { quoted: ctx.message });
}
