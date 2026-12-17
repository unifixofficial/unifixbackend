const crypto = require('crypto');

const SESSION_PREFIX = 'erp:sess:';
const USER_SESSION_PREFIX = 'erp:user:';
const DEFAULT_TTL_SECONDS = 1800; // 30 minutes

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function resolveEncryptionKey(explicitKey, isProduction = process.env.NODE_ENV === 'production') {
  if (explicitKey && typeof explicitKey === 'string' && explicitKey.trim().length > 0) {
    const trimmed = explicitKey.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    return crypto.createHash('sha256').update(trimmed).digest();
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
    this.isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  }

  _getKey() {
    return resolveEncryptionKey(this.explicitKey, this.isProduction);
  }

  _sessKey(sessionId) {
    return `${SESSION_PREFIX}${sessionId}`;
  }

  _userKey(uid) {
    return `${USER_SESSION_PREFIX}${uid}`;
  }

  async createSession(uid, upstreamSession) {
    if (!uid) throw new Error('Student uid is required for ERP session isolation');

    const key = this._getKey();
    const sessionId = crypto.randomUUID();
    const now = Date.now();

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
    await this.redis.set(this._sessKey(sessionId), ciphertext, 'EX', this.ttlSeconds);
    await this.redis.set(this._userKey(uid), sessionId, 'EX', this.ttlSeconds);

    return {
      sessionId,
      expiresAt: new Date(now + this.ttlSeconds * 1000).toISOString(),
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

  async touchSession(uid, sessionId, updatedUpstream) {
    const existing = await this.getSession(uid, sessionId);
    if (!existing) return null;

    const key = this._getKey();
    const updated = {
      ...existing,
      upstream: updatedUpstream !== undefined ? updatedUpstream : existing.upstream,
      lastAccessedAt: Date.now(),
    };
    const ciphertext = encryptPayload(updated, key);
    await this.redis.set(this._sessKey(sessionId), ciphertext, 'EX', this.ttlSeconds);
    await this.redis.set(this._userKey(uid), sessionId, 'EX', this.ttlSeconds);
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
