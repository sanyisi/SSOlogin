const { safeRedis } = require('./redis');

const memoryBuckets = new Map();

function normalizeLimitKeyPart(value) {
  return String(value || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9_.:@-]/gi, '_')
    .slice(0, 160);
}

function clearExpiredMemoryBuckets(now = Date.now()) {
  for (const [key, entry] of memoryBuckets.entries()) {
    if (!entry || entry.expiresAt <= now) {
      memoryBuckets.delete(key);
    }
  }
}

function hitMemoryBucket(key, windowSeconds) {
  const now = Date.now();
  clearExpiredMemoryBuckets(now);
  const entry = memoryBuckets.get(key);
  if (entry && entry.expiresAt > now) {
    entry.count += 1;
    return {
      count: entry.count,
      ttl: Math.max(1, Math.ceil((entry.expiresAt - now) / 1000))
    };
  }

  memoryBuckets.set(key, {
    count: 1,
    expiresAt: now + windowSeconds * 1000
  });
  return { count: 1, ttl: windowSeconds };
}

async function hitRateLimitBucket(key, windowSeconds) {
  const redisResult = await safeRedis(async (redis) => {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSeconds);
    }
    const ttl = await redis.ttl(key);
    return { count, ttl: ttl > 0 ? ttl : windowSeconds, backend: 'redis' };
  }, null);

  if (redisResult) return redisResult;

  const memoryResult = hitMemoryBucket(key, windowSeconds);
  return { ...memoryResult, backend: 'memory' };
}

async function enforceRateLimit({ namespace, keyParts, limit, windowSeconds }) {
  const safeNamespace = normalizeLimitKeyPart(namespace);
  const safeKey = keyParts.map(normalizeLimitKeyPart).join(':');
  const key = `ratelimit:${safeNamespace}:${safeKey}`;
  const result = await hitRateLimitBucket(key, windowSeconds);
  const retryAfter = Math.max(1, result.ttl || windowSeconds);

  if (result.count > limit) {
    const err = new Error(`请求过于频繁，请 ${retryAfter} 秒后重试`);
    err.status = 429;
    err.code = 'TOO_MANY_REQUESTS';
    err.retryAfter = retryAfter;
    err.limit = limit;
    err.windowSeconds = windowSeconds;
    throw err;
  }

  return {
    count: result.count,
    remaining: Math.max(0, limit - result.count),
    retryAfter,
    limit,
    windowSeconds,
    backend: result.backend
  };
}

function setRateLimitHeaders(res, info) {
  if (!res || !info) return;
  res.set('X-RateLimit-Limit', String(info.limit));
  res.set('X-RateLimit-Remaining', String(info.remaining));
  res.set('X-RateLimit-Reset', String(Math.floor(Date.now() / 1000) + info.retryAfter));
}

function sendRateLimitError(res, err, message) {
  res.set('Retry-After', String(err.retryAfter || 60));
  return res.status(429).json({
    error: message || err.message || '请求过于频繁，请稍后重试',
    code: err.code || 'TOO_MANY_REQUESTS',
    retryAfter: err.retryAfter || 60
  });
}

module.exports = {
  enforceRateLimit,
  setRateLimitHeaders,
  sendRateLimitError,
  normalizeLimitKeyPart
};
