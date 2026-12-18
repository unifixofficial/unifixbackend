const { encryptPayload, decryptPayload, resolveEncryptionKey } = require('./erpSessionStore');

const CACHE_VERSION_PREFIX = 'erp:cver:';
const CACHE_DATA_PREFIX = 'erp:cache:';
const DEFAULT_VERSION_TTL = 7200; // 2 hours
const REDIS_OP_TIMEOUT_MS = 1200;
const MEMORY_CACHE_MAX_ENTRIES = 400;
const VERSION_L1_FRESH_MS = 15000;

function withTimeout(promise, ms = REDIS_OP_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Redis cache timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Per-student encrypted L1 (memory) + L2 (shared Redis) cache and in-flight
 * request deduplication. Bounds memory usage and Redis operation timeouts so
 * Redis latency never stalls academic reads.
 */
class ErpCache {
  constructor(options = {}) {
    this.redis = options.redis || require('../../config/redis');
    this.explicitKey = options.encryptionKey ?? process.env.ERP_SESSION_ENCRYPTION_KEY;
    this.fallbackSecret = options.fallbackSecret ?? process.env.JWT_ACCESS_SECRET;
    this.isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
    this._cachedKey = null;
    this.inFlight = new Map();
    this.memoryFallback = new Map();
    this.memoryVersions = new Map();
    this.memoryVersionCheckedAt = new Map();
  }

  _getKey() {
    if (!this._cachedKey) {
      this._cachedKey = resolveEncryptionKey(this.explicitKey, this.isProduction, this.fallbackSecret);
    }
    return this._cachedKey;
  }

  async _getCacheVersion(uid) {
    const localVer = this.memoryVersions.get(uid);
    const checkedAt = this.memoryVersionCheckedAt.get(uid) || 0;
    if (localVer && Date.now() - checkedAt < VERSION_L1_FRESH_MS) {
      return localVer;
    }

    const vKey = `${CACHE_VERSION_PREFIX}${uid}`;
    try {
      let ver = await withTimeout(this.redis.get(vKey));
      if (!ver) {
        ver = localVer || String(Date.now());
        await withTimeout(this.redis.set(vKey, ver, 'EX', DEFAULT_VERSION_TTL));
      }
      this.memoryVersions.set(uid, ver);
      this.memoryVersionCheckedAt.set(uid, Date.now());
      return ver;
    } catch {
      let ver = localVer;
      if (!ver) {
        ver = String(Date.now());
        this.memoryVersions.set(uid, ver);
      }
      return ver;
    }
  }

  async invalidateUser(uid) {
    if (!uid) return;
    const nextVer = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.memoryVersions.set(uid, nextVer);
    this.memoryVersionCheckedAt.set(uid, Date.now());
    const userSegment = `${CACHE_DATA_PREFIX}${uid}:`;
    for (const k of this.memoryFallback.keys()) {
      if (k.startsWith(userSegment)) this.memoryFallback.delete(k);
    }
    try {
      await withTimeout(this.redis.set(`${CACHE_VERSION_PREFIX}${uid}`, nextVer, 'EX', DEFAULT_VERSION_TTL));
    } catch {
      // Memory version already rotated.
    }
  }

  async _readCached(uid, cacheKey) {
    const memEntry = this.memoryFallback.get(cacheKey);
    if (memEntry) {
      if (Date.now() <= memEntry.expiresAt) {
        return memEntry.value;
      }
      this.memoryFallback.delete(cacheKey);
    }

    try {
      const raw = await withTimeout(this.redis.get(cacheKey));
      if (raw) {
        const key = this._getKey();
        const value = decryptPayload(raw, key);
        // Hydrate L1 cache with short local TTL (capped at 5 min) so repeated screen visits avoid Redis.
        this._setMemoryEntry(cacheKey, value, 300);
        return value;
      }
    } catch {
      // Ignore Redis outage; L1 already missed or expired.
    }
    return null;
  }

  _setMemoryEntry(cacheKey, value, ttlSeconds) {
    if (this.memoryFallback.size >= MEMORY_CACHE_MAX_ENTRIES) {
      const oldestKey = this.memoryFallback.keys().next().value;
      if (oldestKey !== undefined) this.memoryFallback.delete(oldestKey);
    }
    this.memoryFallback.set(cacheKey, {
      value,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  async _writeCached(cacheKey, value, ttlSeconds) {
    this._setMemoryEntry(cacheKey, value, ttlSeconds);
    try {
      const key = this._getKey();
      const encrypted = encryptPayload(value, key);
      await withTimeout(this.redis.set(cacheKey, encrypted, 'EX', ttlSeconds));
    } catch {
      // Memory fallback already holds value.
    }
  }

  async getOrLoad({ uid, sessionId, resourceKey, ttlSeconds = 300, refresh = false, loader }) {
    const version = await this._getCacheVersion(uid);
    const fullKey = `${CACHE_DATA_PREFIX}${uid}:${sessionId}:${version}:${resourceKey}`;
    const dedupKey = `${uid}:${sessionId}:${resourceKey}:${refresh ? 'refresh' : 'read'}`;

    if (!refresh) {
      const cached = await this._readCached(uid, fullKey);
      if (cached !== null) {
        return { data: cached, cached: true };
      }
    }

    if (this.inFlight.has(dedupKey)) {
      const data = await this.inFlight.get(dedupKey);
      return { data, cached: false };
    }

    const promise = (async () => {
      try {
        const fresh = await loader();
        await this._writeCached(fullKey, fresh, ttlSeconds);
        return fresh;
      } finally {
        this.inFlight.delete(dedupKey);
      }
    })();

    this.inFlight.set(dedupKey, promise);
    const data = await promise;
    return { data, cached: false };
  }
}

module.exports = { ErpCache };
