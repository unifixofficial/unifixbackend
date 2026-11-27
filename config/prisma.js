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

const poolMax = parsePoolParam('connection_limit', 10);
const poolIdleTimeout = parsePoolParam('pool_timeout', 30) * 1000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Math.min(poolMax, 20),
  idleTimeoutMillis: poolIdleTimeout,
  connectionTimeoutMillis: 15000,
  allowExitOnIdle: true,
});

pool.on('error', (err) => {
  const logger = require('../services/logger');
  const metrics = require('../services/metrics');
  metrics.recordPoolError();
  logger.error('[DB] Pool error', { error: err.message });
});

const adapter = new PrismaPg(pool);

const prisma = new PrismaClient({
  adapter,
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

module.exports = prisma;
