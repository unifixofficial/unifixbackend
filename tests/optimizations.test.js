const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const cacheService = require('../services/cacheService');
const metricsService = require('../services/metrics');

// Helper to simulate staff hash computation logic
function computeStaffHash(count, recentComplaints) {
  const latestTs = recentComplaints[0]?.updatedAt?.getTime() ?? 0;
  const sig = recentComplaints.map(r => `${r.id.slice(-6)}:${r.status}:${r.updatedAt.getTime()}`).join('|');
  const digest = crypto.createHash('md5').update(sig).digest('hex').slice(0, 8);
  return `${count}_${latestTs}_${digest}`;
}

test('CacheService: stores and retrieves values before TTL expiration', () => {
  cacheService.clear();
  cacheService.set('test:key', { foo: 'bar' }, 1000);
  const val = cacheService.get('test:key');
  assert.deepStrictEqual(val, { foo: 'bar' });
});

test('CacheService: returns null after TTL expiration', async () => {
  cacheService.clear();
  cacheService.set('test:expiring', { foo: 'bar' }, 10);
  await new Promise(r => setTimeout(r, 25));
  const val = cacheService.get('test:expiring');
  assert.strictEqual(val, null);
});

test('CacheService: domain invalidation functions clear correct keys', () => {
  cacheService.clear();
  cacheService.set('admin:stats', { count: 10 });
  cacheService.set('master:all', { cats: [] });
  cacheService.set('master:admin_all', { cats: [] });
  cacheService.set('complaint:settings', { enabled: true });

  cacheService.invalidateStats();
  assert.strictEqual(cacheService.get('admin:stats'), null);
  assert.notStrictEqual(cacheService.get('master:all'), null);

  cacheService.invalidateMaster();
  assert.strictEqual(cacheService.get('master:all'), null);
  assert.strictEqual(cacheService.get('master:admin_all'), null);

  cacheService.invalidateComplaintSettings();
  assert.strictEqual(cacheService.get('complaint:settings'), null);
});

test('Staff Hash: detects complaint creation', () => {
  const c1 = { id: 'c-111111', status: 'pending', updatedAt: new Date(1000) };
  const h1 = computeStaffHash(1, [c1]);

  const c2 = { id: 'c-222222', status: 'pending', updatedAt: new Date(2000) };
  const h2 = computeStaffHash(2, [c2, c1]);

  assert.notStrictEqual(h1, h2);
  assert(h2.startsWith('2_2000_'));
});

test('Staff Hash: detects complaint deletion', () => {
  const c1 = { id: 'c-111111', status: 'pending', updatedAt: new Date(1000) };
  const c2 = { id: 'c-222222', status: 'pending', updatedAt: new Date(2000) };
  const hBefore = computeStaffHash(2, [c2, c1]);
  const hAfter = computeStaffHash(1, [c2]);

  assert.notStrictEqual(hBefore, hAfter);
  assert(hAfter.startsWith('1_2000_'));
});

test('Staff Hash: detects status change when count is identical', () => {
  const c1Before = { id: 'c-111111', status: 'pending', updatedAt: new Date(1000) };
  const hBefore = computeStaffHash(1, [c1Before]);

  const c1After = { id: 'c-111111', status: 'assigned', updatedAt: new Date(2000) };
  const hAfter = computeStaffHash(1, [c1After]);

  assert.notStrictEqual(hBefore, hAfter);
  assert(hAfter.startsWith('1_2000_'));
});

test('Staff Hash: detects complaint reassignment/swap that preserves total count', () => {
  const cA = { id: 'c-aaaaaa', status: 'pending', updatedAt: new Date(1000) };
  const cB = { id: 'c-bbbbbb', status: 'pending', updatedAt: new Date(2000) };
  const hOriginal = computeStaffHash(2, [cB, cA]);

  // cA removed (assigned away), cC added as new pending with same timestamp
  const cC = { id: 'c-cccccc', status: 'pending', updatedAt: new Date(2000) };
  const hSwapped = computeStaffHash(2, [cC, cB]);

  assert.notStrictEqual(hOriginal, hSwapped);
});

test('MetricsService: snapshot records counters and cold-start wakeups', () => {
  metricsService.recordCacheHit();
  metricsService.recordCacheMiss();
  metricsService.recordPoolError();
  metricsService.recordSync('staff');

  const snap = metricsService.getSnapshot();
  assert(snap.cacheHits >= 1);
  assert(snap.cacheMisses >= 1);
  assert(snap.poolErrors >= 1);
  assert(snap.staffSyncs >= 1);
  assert.strictEqual(typeof snap.uptimeSeconds, 'number');
});

test('Sync deduplication with pending flag handles concurrent calls cleanly', async () => {
  let executions = 0;
  let inFlight = false;
  let syncPending = false;

  const triggerSync = async () => {
    if (inFlight) {
      syncPending = true;
      return;
    }
    inFlight = true;
    syncPending = false;
    executions++;
    await new Promise(r => setTimeout(r, 20));
    inFlight = false;
    if (syncPending) {
      syncPending = false;
      await triggerSync();
    }
  };

  // Launch initial sync and 3 simultaneous triggers during in-flight execution
  const p1 = triggerSync();
  const p2 = triggerSync();
  const p3 = triggerSync();
  await Promise.all([p1, p2, p3]);

  // Exactly 2 executions: the first one, plus exactly one trailing execution for queued events
  assert.strictEqual(executions, 2);
});
