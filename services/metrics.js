const logger = require('./logger');

class MetricsService {
  constructor() {
    this.counters = {
      cacheHits: 0,
      cacheMisses: 0,
      queriesTotal: 0,
      coldStartsDetected: 0,
      poolErrors: 0,
      staffSyncs: 0,
      adminSyncs: 0,
    };
    this.lastQueryTime = 0;
  }

  recordCacheHit() {
    this.counters.cacheHits++;
  }

  recordCacheMiss() {
    this.counters.cacheMisses++;
  }

  recordQuery(durationMs) {
    this.counters.queriesTotal++;
    const now = Date.now();
    // If more than 5 minutes elapsed since last query and this query took > 1.5s, likely a cold-start resume
    if (this.lastQueryTime > 0 && (now - this.lastQueryTime) > 5 * 60 * 1000 && durationMs > 1500) {
      this.counters.coldStartsDetected++;
      logger.info('[Metrics] Neon cold-start wake-up detected', { durationMs, idleElapsedMs: now - this.lastQueryTime });
    }
    this.lastQueryTime = now;
  }

  recordPoolError() {
    this.counters.poolErrors++;
  }

  recordSync(type) {
    if (type === 'staff') this.counters.staffSyncs++;
    if (type === 'admin') this.counters.adminSyncs++;
  }

  getSnapshot() {
    return {
      ...this.counters,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }
}

const metricsService = new MetricsService();
module.exports = metricsService;
