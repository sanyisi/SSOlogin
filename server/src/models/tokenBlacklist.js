const jwt = require('jsonwebtoken');
const { safeRedis, getRedisClient } = require('./redis');

const BLACKLIST_PREFIX = 'token:blacklist:';

/**
 * 将 access token 加入黑名单
 * @param {string} token - JWT token 字符串
 */
async function blacklistToken(token) {
  const redis = getRedisClient();
  if (!redis) return;

  try {
    const decoded = jwt.decode(token);
    if (!decoded || !decoded.exp) return;

    // 计算 token 剩余有效期（秒）
    const now = Math.floor(Date.now() / 1000);
    const ttl = decoded.exp - now;

    // token 已过期，无需加入黑名单
    if (ttl <= 0) return;

    const key = `${BLACKLIST_PREFIX}${token}`;
    await redis.set(key, '1', 'EX', ttl);
  } catch (err) {
    console.warn('[TokenBlacklist] 加入黑名单失败:', err.message);
  }
}

/**
 * 将用户的所有 token 加入黑名单（通过 jti 或 sub+iat 组合）
 * 注意：JWT 是无状态的，无法枚举所有 token，
 * 所以我们使用一个"用户级撤销时间戳"来实现
 * @param {string} userId - 用户 ID
 */
async function blacklistAllUserTokens(userId) {
  const redis = getRedisClient();
  if (!redis) return;

  const now = Math.floor(Date.now() / 1000);
  const key = `token:revoke:user:${userId}`;

  // 设置撤销时间戳，有效期 24 小时（覆盖最长 token 有效期）
  await redis.set(key, String(now), 'EX', 86400);
}

/**
 * 检查 token 是否在黑名单中
 * @param {string} token - JWT token 字符串
 * @returns {boolean} true 表示已加入黑名单
 */
async function isTokenBlacklisted(token) {
  const redis = getRedisClient();
  if (!redis) return false;

  try {
    // 1. 检查 token 是否直接在黑名单中
    const key = `${BLACKLIST_PREFIX}${token}`;
    const blacklisted = await redis.get(key);
    if (blacklisted) return true;

    // 2. 检查用户级撤销时间戳
    const decoded = jwt.decode(token);
    if (decoded && decoded.sub) {
      const revokeKey = `token:revoke:user:${decoded.sub}`;
      const revokeTime = await redis.get(revokeKey);
      if (revokeTime && decoded.iat && decoded.iat <= parseInt(revokeTime, 10)) {
        return true;
      }
    }

    return false;
  } catch (err) {
    console.warn('[TokenBlacklist] 检查失败:', err.message);
    return false; // Redis 错误时不阻塞请求
  }
}

module.exports = { blacklistToken, blacklistAllUserTokens, isTokenBlacklisted };
