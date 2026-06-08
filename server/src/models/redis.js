const Redis = require('ioredis');
let client = null;
let status = 'disabled';

function isRedisEnabled() {
  return String(process.env.USE_REDIS || '').toLowerCase() === 'true' || process.env.NODE_ENV === 'production';
}

function isRedisRequired() {
  return String(process.env.REDIS_REQUIRED || '').toLowerCase() === 'true' || process.env.NODE_ENV === 'production';
}

function getRedisClient() {
  if (!isRedisEnabled()) return null;
  if (client) return client;

  client = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
    keyPrefix: process.env.REDIS_KEY_PREFIX || 'sso:',
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
    lazyConnect: false
  });

  status = 'connecting';
  client.on('ready', () => {
    status = 'ready';
    console.log('[Redis] connected');
  });
  client.on('error', (err) => {
    status = 'error';
    console.error('[Redis]', err.message);
  });

  return client;
}

function getRedisStatus() {
  return { enabled: isRedisEnabled(), required: isRedisRequired(), status };
}

async function safeRedis(action, fallback = null) {
  const redis = getRedisClient();
  if (!redis) return fallback;
  try {
    return await action(redis);
  } catch (err) {
    if (isRedisRequired()) throw err;
    console.warn('[Redis] fallback:', err.message);
    return fallback;
  }
}

module.exports = { getRedisClient, getRedisStatus, isRedisEnabled, isRedisRequired, safeRedis };
