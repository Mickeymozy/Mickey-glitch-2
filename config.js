const ownerNumbers = String(process.env.OWNER_NUMBERS || process.env.OWNER_NUMBER || '')
  .split(',')
  .map((value) => value.trim().replace(/\D/g, ''))
  .filter(Boolean);

export const config = Object.freeze({
  bot: {
    name: process.env.BOT_NAME?.trim() || 'MICKEY GLITCH',
    footer: process.env.BOT_FOOTER?.trim() || 'MICKEY GLITCH',
    prefix: process.env.BOT_PREFIX?.trim() || '.'
  },
  ownerNumbers,
  apis: {
    download: {
      type: 'cobalt',
      url: process.env.DOWNLOAD_API_URL?.trim() || 'https://api.cobalt.tools/',
      timeoutMs: Number(process.env.DOWNLOAD_API_TIMEOUT_MS) || 30000,
      maxDownloadBytes: Number(process.env.MAX_DOWNLOAD_BYTES) || 100 * 1024 * 1024
    },
    weather: {
      geoUrl: 'https://geocoding-api.open-meteo.com/v1/search',
      forecastUrl: 'https://api.open-meteo.com/v1/forecast',
      timeoutMs: 10000
    }
  },
  limits: {
    phoneMinDigits: 8,
    phoneMaxDigits: 15,
    pollMaxOptions: 12
  }
});

export default config;
