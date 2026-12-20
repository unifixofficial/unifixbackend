const test = require('node:test');
const assert = require('node:assert');
const worker = require('../workers/cleanupWorker');

test('runDailyCleanup deletes only expired handed_over items without claims inside a transaction', async () => {
  const calls = [];
  const mockTx = {
    lostFound: {
      async findMany(args) {
        calls.push({ op: 'tx.lostFound.findMany', args });
        return [{ id: 'unclaimed-old-item' }];
      },
      async deleteMany(args) {
        calls.push({ op: 'tx.lostFound.deleteMany', args });
        return { count: 1 };
      },
    },
  };

  const mockPrisma = {
    lostReport: {
      async findMany(args) {
        calls.push({ op: 'lostReport.findMany', args });
        return [{ id: 'old-report-1' }];
      },
      async deleteMany(args) {
        calls.push({ op: 'lostReport.deleteMany', args });
        return { count: 1 };
      },
    },
    async $transaction(fn) {
      calls.push({ op: '$transaction' });
      return fn(mockTx);
    },
  };

  const result = await worker.runDailyCleanup(mockPrisma, new Date('2026-12-20T00:00:00Z').getTime());
  assert.deepStrictEqual(result, { deletedLostReports: 1, deletedFoundItems: 1 });

  const lfFind = calls.find((c) => c.op === 'tx.lostFound.findMany');
  assert.ok(lfFind, 'expected tx.lostFound.findMany call');
  assert.strictEqual(lfFind.args.where.status, 'handed_over');
  assert.deepStrictEqual(lfFind.args.where.claims, { none: {} });

  const lfDel = calls.find((c) => c.op === 'tx.lostFound.deleteMany');
  assert.ok(lfDel, 'expected tx.lostFound.deleteMany call');
  assert.strictEqual(lfDel.args.where.status, 'handed_over');
  assert.deepStrictEqual(lfDel.args.where.claims, { none: {} });
  assert.deepStrictEqual(lfDel.args.where.id, { in: ['unclaimed-old-item'] });
});

test.after(async () => {
  const redisModule = require('../config/redis');
  await worker.close(true).catch(() => {});
  if (typeof redisModule.disconnect === 'function') {
    redisModule.disconnect();
  }
  if (worker.opts?.connection && typeof worker.opts.connection.disconnect === 'function') {
    worker.opts.connection.disconnect();
  }
});
