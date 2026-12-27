const defaultPrisma = require('../../config/prisma');
const logger = require('../../services/logger');
const {
  encryptPayload,
  decryptPayload,
  resolveEncryptionKey,
} = require('./erpSessionStore');

function isMissingTableError(err) {
  return err?.code === 'P2021' || /ErpAccountLink/i.test(err?.message || '') && /does not exist/i.test(err?.message || '');
}

/**
 * Persistent, PostgreSQL-backed ERP account-linking store.
 * Stores AES-256-GCM encrypted ERP credentials & upstream session state keyed
 * by an application secret outside the database, strictly isolated per UniFiX userId.
 */
class ErpLinkStore {
  constructor(options = {}) {
    this.prisma = options.prisma || defaultPrisma;
    this.explicitKey = options.encryptionKey ?? process.env.ERP_SESSION_ENCRYPTION_KEY;
    this.fallbackSecret = options.fallbackSecret ?? process.env.JWT_ACCESS_SECRET;
    this.isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
    this._cachedKey = null;
  }

  _getKey() {
    if (!this._cachedKey) {
      this._cachedKey = resolveEncryptionKey(
        this.explicitKey,
        this.isProduction,
        this.fallbackSecret
      );
    }
    return this._cachedKey;
  }

  async getLinkSummary(userId) {
    if (!userId) return null;
    try {
      const row = await this.prisma.erpAccountLink.findUnique({
        where: { userId: String(userId) },
        select: {
          id: true,
          userId: true,
          erpLoginId: true,
          status: true,
          sessionExpiresAt: true,
          lastRestoredAt: true,
          lastVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      return row || null;
    } catch (err) {
      if (isMissingTableError(err)) {
        logger.warn('[ERP] ErpAccountLink table missing; run prisma db push / migrate.');
        return null;
      }
      throw err;
    }
  }

  async getLinkWithSecrets(userId) {
    if (!userId) return null;
    try {
      const row = await this.prisma.erpAccountLink.findUnique({
        where: { userId: String(userId) },
      });
      if (!row || !row.encryptedSecrets) return null;
      const secrets = decryptPayload(row.encryptedSecrets, this._getKey());
      return {
        id: row.id,
        userId: row.userId,
        erpLoginId: row.erpLoginId,
        status: row.status,
        sessionExpiresAt: row.sessionExpiresAt,
        lastRestoredAt: row.lastRestoredAt,
        lastVerifiedAt: row.lastVerifiedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        secrets,
      };
    } catch (err) {
      if (isMissingTableError(err)) {
        logger.warn('[ERP] ErpAccountLink table missing; run prisma db push / migrate.');
        return null;
      }
      throw err;
    }
  }

  async upsertLink({
    userId,
    erpLoginId,
    password,
    upstreamSession,
    sessionExpiresAt = null,
  }) {
    if (!userId || !erpLoginId || !password) {
      throw new Error('userId, erpLoginId, and password are required to link ERP account');
    }
    const encryptedSecrets = encryptPayload(
      {
        loginId: String(erpLoginId).trim(),
        password: String(password),
        upstreamSession: upstreamSession || null,
      },
      this._getKey()
    );
    const now = new Date();
    const expiresDate = sessionExpiresAt ? new Date(sessionExpiresAt) : null;

    try {
      return await this.prisma.erpAccountLink.upsert({
        where: { userId: String(userId) },
        create: {
          userId: String(userId),
          erpLoginId: String(erpLoginId).trim(),
          encryptedSecrets,
          status: 'connected',
          sessionExpiresAt: expiresDate,
          lastRestoredAt: now,
          lastVerifiedAt: now,
        },
        update: {
          erpLoginId: String(erpLoginId).trim(),
          encryptedSecrets,
          status: 'connected',
          sessionExpiresAt: expiresDate,
          lastRestoredAt: now,
          lastVerifiedAt: now,
        },
        select: {
          id: true,
          userId: true,
          erpLoginId: true,
          status: true,
          sessionExpiresAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    } catch (err) {
      if (isMissingTableError(err)) {
        logger.warn('[ERP] ErpAccountLink table missing; skipping DB persist until migration.');
        return null;
      }
      throw err;
    }
  }

  async updateRestoredSession(userId, upstreamSession, sessionExpiresAt = null) {
    if (!userId) return null;
    try {
      const existing = await this.getLinkWithSecrets(userId);
      if (!existing || !existing.secrets?.loginId || !existing.secrets?.password) {
        return null;
      }
      const encryptedSecrets = encryptPayload(
        {
          loginId: existing.secrets.loginId,
          password: existing.secrets.password,
          upstreamSession: upstreamSession || existing.secrets.upstreamSession || null,
        },
        this._getKey()
      );
      const now = new Date();
      return await this.prisma.erpAccountLink.update({
        where: { userId: String(userId) },
        data: {
          encryptedSecrets,
          status: 'connected',
          sessionExpiresAt: sessionExpiresAt ? new Date(sessionExpiresAt) : existing.sessionExpiresAt,
          lastRestoredAt: now,
          lastVerifiedAt: now,
        },
        select: {
          id: true,
          userId: true,
          erpLoginId: true,
          status: true,
          sessionExpiresAt: true,
        },
      });
    } catch (err) {
      if (isMissingTableError(err)) return null;
      throw err;
    }
  }

  async markStatus(userId, status) {
    if (!userId) return null;
    try {
      return await this.prisma.erpAccountLink.updateMany({
        where: { userId: String(userId) },
        data: { status },
      });
    } catch (err) {
      if (isMissingTableError(err)) return null;
      throw err;
    }
  }

  async deleteLink(userId) {
    if (!userId) return;
    try {
      await this.prisma.erpAccountLink.deleteMany({
        where: { userId: String(userId) },
      });
    } catch (err) {
      if (isMissingTableError(err)) return;
      throw err;
    }
  }
}

module.exports = { ErpLinkStore };
