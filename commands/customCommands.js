import path from 'node:path';
import fs from 'fs-extra';
import { ButtonV2 } from '../lib/messagebuilder.js';
import config from '../config.js';

const COMMAND_NAME = /^[a-z][a-z0-9_-]{1,23}$/;
const TEMPLATE_TOKEN = /{{(user|number|bot|uptime|date|time|args)}}/gi;

function validateDefinition(value) {
  return value &&
    typeof value.name === 'string' && COMMAND_NAME.test(value.name) &&
    typeof value.title === 'string' && value.title.length <= 80 &&
    typeof value.body === 'string' && value.body.length > 0 && value.body.length <= 3000 &&
    typeof value.footer === 'string' && value.footer.length <= 80;
}

export function createCustomCommandManager({ commands, directory }) {
  const definitions = new Map();
  const fileFor = (name) => path.join(directory, `${name}.json`);

  function render(definition, ctx) {
    const now = new Date();
    const values = {
      user: ctx.message.pushName || 'Guest',
      number: ctx.session.phoneNumber,
      bot: config.bot.name,
      uptime: `${Math.floor(process.uptime())}s`,
      date: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Dar_es_Salaam' }).format(now),
      time: new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'Africa/Dar_es_Salaam' }).format(now),
      args: ctx.argsText || ''
    };
    return definition.body.replace(TEMPLATE_TOKEN, (_match, key) => values[key.toLowerCase()] ?? '');
  }

  async function sendDefinition(ctx, definition) {
    const body = render(definition, ctx);
    const builder = new ButtonV2(ctx.sock)
      .setTitle(definition.title)
      .setBody(body)
      .setFooter(definition.footer || 'Custom command')
      .button('Menu', '.menu');
    return builder.send(ctx.chatId, { quoted: ctx.message, fallbackText: `${definition.title}\n\n${body}\n\n${definition.footer}` });
  }

  function register(definition) {
    if (!validateDefinition(definition) || commands.has(definition.name)) return false;
    definitions.set(definition.name, definition);
    commands.set(definition.name, (ctx) => sendDefinition(ctx, definition));
    return true;
  }

  async function load() {
    await fs.ensureDir(directory);
    const files = await fs.readdir(directory);
    for (const file of files.filter((name) => name.endsWith('.json'))) {
      try {
        const definition = await fs.readJson(path.join(directory, file));
        if (!register(definition)) console.warn(`Custom command skipped: ${file}`);
      } catch (error) {
        console.warn(`Custom command file could not be loaded: ${file}: ${error.message}`);
      }
    }
  }

  async function command(ctx) {
    if (!ctx.isOwner || ctx.isGroup) throw new Error('.addcmd inapatikana kwa owner kupitia private chat tu.');
    const input = String(ctx.argsText || '').trim();
    const action = input.match(/^(create|run|list|delete)\b/i)?.[1]?.toLowerCase();
    if (!action || action === 'help') {
      return ctx.reply([
        'Custom commands (safe templates):',
        '.addcmd create <name> | <title> | <body> | <footer>',
        '.addcmd run <name>',
        '.addcmd list',
        '.addcmd delete <name>',
        'Placeholders: {{user}}, {{number}}, {{bot}}, {{uptime}}, {{date}}, {{time}}, {{args}}'
      ].join('\n'));
    }

    if (action === 'list') {
      return ctx.reply(definitions.size
        ? `Custom commands:\n${[...definitions.keys()].map((name) => `.${name}`).join('\n')}`
        : 'Hakuna custom commands zilizohifadhiwa.');
    }

    if (action === 'create') {
      const match = input.match(/^create\s+([a-z][a-z0-9_-]{1,23})\s*\|\s*([^|]{1,80})\s*\|\s*([\s\S]{1,3000})\s*\|\s*([^|]{0,80})$/i);
      if (!match) throw new Error('Tumia: .addcmd create <name> | <title> | <body> | <footer>');
      const [, rawName, title, body, footer] = match;
      const definition = { name: rawName.toLowerCase(), title: title.trim(), body: body.trim(), footer: footer.trim() };
      if (commands.has(definition.name)) throw new Error(`.${definition.name} tayari imesajiliwa.`);
      if (!validateDefinition(definition)) throw new Error('Jina au urefu wa template si sahihi.');
      await fs.outputJson(fileFor(definition.name), definition, { spaces: 2 });
      register(definition);
      await ctx.reply(`.${definition.name} imehifadhiwa na iko live. Preview:`);
      return sendDefinition(ctx, definition);
    }

    const name = input.match(/^(?:run|delete)\s+([a-z][a-z0-9_-]{1,23})$/i)?.[1]?.toLowerCase();
    if (!name) throw new Error(`Tumia .addcmd ${action} <name>.`);
    if (!definitions.has(name)) throw new Error(`Custom command .${name} haipo.`);

    if (action === 'run') return sendDefinition(ctx, definitions.get(name));
    await fs.remove(fileFor(name));
    definitions.delete(name);
    commands.delete(name);
    return ctx.reply(`.${name} imeondolewa.`);
  }

  return { command, load, names: () => [...definitions.keys()] };
}
