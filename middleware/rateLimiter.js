const { default: rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const redis = require('../config/redis');

const redisStore = (prefix) => {
  if (!process.env.REDIS_URL) return undefined;
  return new RedisStore({
    sendCommand: (...args) => redis.call(...args),
    prefix,
  });
};

const userOrIpKey = (req) => req.user?.uid || ipKeyGenerator(req);

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('general:'),
  message: { error: 'Too many requests. Please try again later.' },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: ipKeyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('auth:'),
  message: { error: 'Too many auth attempts. Please try again later.' },
});

const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  keyGenerator: ipKeyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('otp:'),
  message: { error: 'Too many OTP requests. Please wait 10 minutes.' },
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: ipKeyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('refresh:'),
  message: { error: 'Too many refresh attempts. Please try again later.' },
});

const complaintLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 30,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('complaint:'),
  skip: (req) => req.user?.role === 'admin',
  handler: (req, res) => {
    res.status(429).json({
      error: 'Daily complaint limit reached. Please try again tomorrow.',
    });
  },
});

const lostReportLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 30,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('lostreport:'),
  message: { error: 'Too many lost reports submitted. Please wait 24 hours.' },
});

const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: ipKeyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('contact:'),
  message: { error: 'Too many requests. Please try again later.' },
});

const strictLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  keyGenerator: ipKeyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('strict:'),
  message: { error: 'Too many attempts. Please try again later.' },
});

const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('upload:'),
  message: { error: 'Too many uploads. Please try again later.' },
});

const erpAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('erp-auth:'),
  message: { error: 'Too many ERP login attempts. Please try again later.', code: 'ERP_RATE_LIMITED' },
});

const erpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  store: redisStore('erp:'),
  message: { error: 'Too many ERP requests. Please try again later.', code: 'ERP_RATE_LIMITED' },
});

module.exports = { generalLimiter, authLimiter, otpLimiter, refreshLimiter, complaintLimiter, lostReportLimiter, contactLimiter, strictLimiter, uploadLimiter, erpAuthLimiter, erpLimiter };
