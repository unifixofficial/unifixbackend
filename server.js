const dotenv = require('dotenv');
dotenv.config();

const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
require('./config/sentry');
const Sentry = require('@sentry/node');
require('./config/env');

const express = require('express');
const cors = require('cors');
const logger = require('./services/logger');
const { generalLimiter } = require('./middleware/rateLimiter');
const errorHandler = require('./middleware/errorHandler');
const securityHeaders = require('./middleware/securityHeaders');

require('./workers/escalationWorker');
require('./workers/cleanupWorker');
require('./workers/notificationWorker');

const app = express();
app.set('trust proxy', 1);
app.use(securityHeaders);
app.use(cors({
  origin: ['https://unifix-admin.onrender.com', 'https://unifix-app.onrender.com', 'http://localhost:5173', 'http://localhost:5174',  'https://unifixapp.onrender.com'],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-cron-secret', 'x-platform'],
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(generalLimiter);

app.use('/auth', require('./routes/auth'));
app.use('/admin', require('./routes/adminRoutes'));
app.use('/complaints', require('./routes/complaints'));
app.use('/lost-found', require('./routes/lostFound'));
app.use('/lost-reports', require('./routes/lostReportRoutes'));
app.use('/analytics', require('./routes/analyticsRoutes'));
app.use('/contact', require('./routes/contact'));
app.use('/delete-account', require('./routes/deleteAccountRoutes'));
app.use('/master', require('./routes/masterRoutes'));
app.use('/uploads', require('./routes/uploads'));

app.get('/health', (req, res) =>
  res.json({ status: 'OK', timestamp: new Date().toISOString() })
);

Sentry.setupExpressErrorHandler(app);
app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errorHandler);

const { scheduleCleanup } = require('./services/escalationQueue');
scheduleCleanup().catch(err => logger.error('[Cleanup] Failed to schedule cleanup job', { error: err.message }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Server running on port ${PORT}`);
});

const prisma = require('./config/prisma');
setInterval(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {}
}, 4 * 60 * 1000);

module.exports = app;