const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('@prisma/client');
const { Pool } = require('pg');

const parsePoolParam = (name, fallback) => {
  try {
    const url = new URL(process.env.DATABASE_URL);
    const raw = url.searchParams.get(name);
    const n = parseInt(raw, 10);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {}
  const envRaw = process.env[name.toUpperCase()];
  const envN = parseInt(envRaw, 10);
  if (Number.isFinite(envN) && envN > 0) return envN;
  return fallback;
};

const normalizeDatabaseUrl = (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  try {
    const url = new URL(rawUrl);
    const sslmode = url.searchParams.get('sslmode');
    const libpqCompat = url.searchParams.get('uselibpqcompat');
    if (
      !libpqCompat &&
      (sslmode === 'require' || sslmode === 'prefer' || sslmode === 'verify-ca')
    ) {
      url.searchParams.set('sslmode', 'verify-full');
      return url.toString();
    }
  } catch {
    // Keep original connection string if URL parsing fails.
  }
  return rawUrl;
};

const poolMax = parsePoolParam('connection_limit', 10);
const poolIdleTimeout = parsePoolParam('pool_timeout', 30) * 1000;
const queryTimeoutMs = parsePoolParam('query_timeout', 30) * 1000;

// Runtime uses DATABASE_URL (Neon pooled `-pooler` endpoint); migrations use DIRECT_URL in prisma.config.ts.
// Reuse a single Pool and PrismaClient per Node process via globalThis.
const pool =
  globalThis.__prismaPool ||
  new Pool({
    connectionString: normalizeDatabaseUrl(process.env.DATABASE_URL),
    max: Math.min(poolMax, 20),
    idleTimeoutMillis: poolIdleTimeout,
    connectionTimeoutMillis: 15000,
    query_timeout: queryTimeoutMs,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    allowExitOnIdle: true,
  });

if (!globalThis.__prismaPool) {
  pool.on('error', (err) => {
    const logger = require('../services/logger');
    const metrics = require('../services/metrics');
    metrics.recordPoolError();
    logger.error('[DB] Pool error', { error: err.message });
  });
  globalThis.__prismaPool = pool;
}

const adapter = new PrismaPg(pool);

const prisma =
  globalThis.__prisma ||
  new PrismaClient({
    adapter,
    errorFormat: process.env.NODE_ENV === 'production' ? 'minimal' : 'colorless',
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (!globalThis.__prisma) {
  globalThis.__prisma = prisma;
}

module.exports = prisma;
