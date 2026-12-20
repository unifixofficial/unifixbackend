const logger = require('./logger');

class CacheService {
  constructor(maxEntries = 1000) {
    this.store = new Map();
    this.inFlight = new Map();
    this.maxEntries = maxEntries;
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, ttlMs = 60000) {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const now = Date.now();
      for (const [k, entry] of this.store.entries()) {
        if (now > entry.expiresAt) this.store.delete(k);
      }
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  /**
   * Stampede-safe cache read/populate: concurrent callers for the same key
   * share a single in-flight loader promise.
   */
  async getOrSet(key, ttlMs, loader) {
    const cached = this.get(key);
    if (cached !== null) return cached;

    if (this.inFlight.has(key)) {
      return this.inFlight.get(key);
    }

    const promise = Promise.resolve()
      .then(() => loader())
      .then((value) => {
        if (value !== undefined && value !== null) {
          this.set(key, value, ttlMs);
        }
        return value;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  del(key) {
    this.store.delete(key);
  }

  delPrefix(prefix) {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear() {
    this.store.clear();
    this.inFlight.clear();
  }

  // Domain-specific invalidation helpers
  invalidateStats() {
    this.del('admin:stats');
  }

  invalidateMaster() {
    this.delPrefix('master:');
  }

  invalidateComplaintSettings() {
    this.del('complaint:settings');
  }

  invalidateAuthUser(uid) {
    if (uid) this.del(`auth:user:${uid}`);
  }
}

const cacheService = new CacheService();
module.exports = cacheService;
