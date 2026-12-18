const crypto = require('crypto');

const SESSION_PREFIX = 'erp:sess:';
const USER_SESSION_PREFIX = 'erp:user:';
const DEFAULT_TTL_SECONDS = 1800; // 30 minutes

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function resolveEncryptionKey(
  explicitKey,
  isProduction = process.env.NODE_ENV === 'production',
  fallbackSecret = process.env.JWT_ACCESS_SECRET
) {
  if (explicitKey && typeof explicitKey === 'string' && explicitKey.trim().length > 0) {
    const trimmed = explicitKey.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    return crypto.createHash('sha256').update(trimmed).digest();
  }

  // Derive a deterministic, domain-separated key from JWT_ACCESS_SECRET so
  // backend restarts do not invalidate live Redis ERP sessions when
  // ERP_SESSION_ENCRYPTION_KEY is not explicitly provided.
  if (fallbackSecret && typeof fallbackSecret === 'string' && fallbackSecret.trim().length > 0) {
    return crypto
      .createHmac('sha256', fallbackSecret.trim())
      .update('unifix-erp-session-key-v1')
      .digest();
  }

  if (isProduction) {
    const err = new Error('ERP_SESSION_ENCRYPTION_KEY must be configured in production');
    err.code = 'ERP_CONFIG_ERROR';
    err.status = 503;
    throw err;
  }

  return EPHEMERAL_FALLBACK_KEY;
}

function encryptPayload(data, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(data);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });
}

function decryptPayload(raw, key) {
  const parsed = JSON.parse(raw);
  if (!parsed || parsed.v !== 1 || !parsed.iv || !parsed.tag || !parsed.data) {
    throw new Error('Invalid encrypted session payload');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(parsed.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}

/**
 * Encrypted, per-student isolated ERP session store backed by Redis.
 * Never persists ERP passwords or exposes upstream cookies/tokens to clients.
 */
class ErpSessionStore {
  constructor(options = {}) {
    this.redis = options.redis || require('../../config/redis');
    this.ttlSeconds = options.ttlSeconds || DEFAULT_TTL_SECONDS;
    this.explicitKey = options.encryptionKey ?? process.env.ERP_SESSION_ENCRYPTION_KEY;
    this.fallbackSecret = options.fallbackSecret ?? process.env.JWT_ACCESS_SECRET;
    this.isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
    this._cachedKey = null;
  }

  _getKey() {
    if (!this._cachedKey) {
      this._cachedKey = resolveEncryptionKey(this.explicitKey, this.isProduction, this.fallbackSecret);
    }
    return this._cachedKey;
  }

  async _writeBatch(ops) {
    if (typeof this.redis.pipeline === 'function') {
      const pipe = this.redis.pipeline();
      for (const op of ops) {
        pipe[op.cmd](...op.args);
      }
      await pipe.exec();
      return;
    }
    await Promise.all(ops.map((op) => this.redis[op.cmd](...op.args)));
  }

  _isSameUpstream(a, b) {
    if (a === b) return true;
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  _sessKey(sessionId) {
    return `${SESSION_PREFIX}${sessionId}`;
  }

  _userKey(uid) {
    return `${USER_SESSION_PREFIX}${uid}`;
  }

  _resolveTtl(ttlOverrideSeconds) {
    if (
      typeof ttlOverrideSeconds === 'number' &&
      Number.isFinite(ttlOverrideSeconds) &&
      ttlOverrideSeconds >= 60
    ) {
      return Math.min(Math.round(ttlOverrideSeconds), 86400);
    }
    return this.ttlSeconds;
  }

  async createSession(uid, upstreamSession, ttlOverrideSeconds) {
    if (!uid) throw new Error('Student uid is required for ERP session isolation');

    const key = this._getKey();
    const sessionId = crypto.randomUUID();
    const now = Date.now();
    const effectiveTtl = this._resolveTtl(ttlOverrideSeconds);

    // Replace any prior ERP session held by the same UniFiX user so stale
    // sessions do not accumulate.
    const previousId = await this.redis.get(this._userKey(uid));
    if (previousId) {
      await this.redis.del(this._sessKey(previousId));
    }

    const record = {
      ownerUid: uid,
      upstream: upstreamSession,
      createdAt: now,
      lastAccessedAt: now,
    };

    const ciphertext = encryptPayload(record, key);
    await this._writeBatch([
      { cmd: 'set', args: [this._sessKey(sessionId), ciphertext, 'EX', effectiveTtl] },
      { cmd: 'set', args: [this._userKey(uid), sessionId, 'EX', effectiveTtl] },
    ]);

    return {
      sessionId,
      expiresAt: new Date(now + effectiveTtl * 1000).toISOString(),
    };
  }

  async getSession(uid, sessionId) {
    if (!uid || !sessionId || typeof sessionId !== 'string') return null;

    const raw = await this.redis.get(this._sessKey(sessionId));
    if (!raw) return null;

    try {
      const key = this._getKey();
      const record = decryptPayload(raw, key);
      // Enforce strict cross-student isolation.
      if (!record || record.ownerUid !== uid) {
        return null;
      }
      return record;
    } catch {
      return null;
    }
  }

  async getActiveSessionIdForUser(uid) {
    if (!uid) return null;
    const sessionId = await this.redis.get(this._userKey(uid));
    if (!sessionId) return null;
    const record = await this.getSession(uid, sessionId);
    if (!record) {
      await this.redis.del(this._userKey(uid));
      return null;
    }
    return sessionId;
  }

  async touchSession(uid, sessionId, updatedUpstream, ttlOverrideSeconds, existingRecord = null) {
    const existing = existingRecord || (await this.getSession(uid, sessionId));
    if (!existing) return null;

    const nextUpstream = updatedUpstream !== undefined ? updatedUpstream : existing.upstream;
    const now = Date.now();
    const upstreamUnchanged = this._isSameUpstream(existing.upstream, nextUpstream);

    // Avoid redundant Redis writes on rapid consecutive reads (< 60s) when session state didn't change.
    if (upstreamUnchanged && !ttlOverrideSeconds && now - (existing.lastAccessedAt || 0) < 60000) {
      return existing;
    }

    const effectiveTtl = this._resolveTtl(ttlOverrideSeconds);
    const updated = {
      ...existing,
      upstream: nextUpstream,
      lastAccessedAt: now,
    };

    const sessKey = this._sessKey(sessionId);
    const userKey = this._userKey(uid);
    if (upstreamUnchanged && typeof this.redis.expire === 'function') {
      await this._writeBatch([
        { cmd: 'expire', args: [sessKey, effectiveTtl] },
        { cmd: 'expire', args: [userKey, effectiveTtl] },
      ]);
      return updated;
    }

    const key = this._getKey();
    const ciphertext = encryptPayload(updated, key);
    await this._writeBatch([
      { cmd: 'set', args: [sessKey, ciphertext, 'EX', effectiveTtl] },
      { cmd: 'set', args: [userKey, sessionId, 'EX', effectiveTtl] },
    ]);
    return updated;
  }

  async deleteSession(uid, sessionId) {
    if (!uid) return;
    if (sessionId) {
      const existing = await this.getSession(uid, sessionId);
      if (existing) {
        await this.redis.del(this._sessKey(sessionId));
      }
    }
    const mappedId = await this.redis.get(this._userKey(uid));
    if (mappedId && (!sessionId || mappedId === sessionId)) {
      await this.redis.del(this._sessKey(mappedId));
      await this.redis.del(this._userKey(uid));
    }
  }
}

module.exports = {
  ErpSessionStore,
  encryptPayload,
  decryptPayload,
  resolveEncryptionKey,
};
