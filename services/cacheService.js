const logger = require('./logger');

class CacheService {
  constructor() {
    this.store = new Map();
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
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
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
}

const cacheService = new CacheService();
module.exports = cacheService;
