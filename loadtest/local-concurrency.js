const runLevel = async (concurrency, base, rounds, authHeader) => {
  const endpoints = [
    { path: '/health', weight: 2, auth: false },
    { path: '/complaints/settings', weight: 2, auth: false },
    { path: '/master/all', weight: 2, auth: false },
    { path: '/auth/my-profile', weight: 3, auth: true },
    { path: '/complaints/my-complaints?limit=20', weight: 3, auth: true },
    { path: '/lost-found/feed?limit=10', weight: 2, auth: true },
  ];
  const pool = [];
  for (const e of endpoints) for (let i = 0; i < e.weight; i++) pool.push(e);
  const latencies = [];
  let ok = 0;
  let status4xx = 0;
  let status5xx = 0;
  let timeouts = 0;
  const start = Date.now();
  const userFlow = async () => {
    for (let r = 0; r < rounds; r++) {
      const ep = pool[Math.floor(Math.random() * pool.length)];
      const t0 = Date.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        const res = await fetch(base + ep.path, {
          headers: ep.auth && authHeader ? { Authorization: authHeader } : {},
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));
        const ms = Date.now() - t0;
        latencies.push(ms);
        if (res.ok) ok++;
        else if (res.status >= 500) status5xx++;
        else if (res.status >= 400) status4xx++;
        await res.text().catch(() => {});
      } catch (e) {
        timeouts++;
        latencies.push(Date.now() - t0);
      }
      await new Promise((res) => setTimeout(res, 200 + Math.random() * 800));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => userFlow()));
  const ms = Date.now() - start;
  const total = ok + status4xx + status5xx + timeouts;
  latencies.sort((a, b) => a - b);
  const pct = (p) => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] : 0);
  return {
    concurrency,
    requests: total,
    rps: Math.round((total / Math.max(ms, 1)) * 1000),
    p50: pct(50),
    p95: pct(95),
    p99: pct(99),
    ok2xx: ok,
    status4xx,
    status5xx,
    timeouts,
    ms,
  };
};

const main = async () => {
  const base = process.argv[2] || 'http://localhost:3000';
  const levels = (process.argv[3] || '100,300,500').split(',').map((n) => parseInt(n, 10));
  const rounds = parseInt(process.argv[4] || '5', 10);
  const authHeader = process.env.AUTH_TOKEN ? `Bearer ${process.env.AUTH_TOKEN}` : 'Bearer invalid.validation.token';
  for (const level of levels) {
    const r = await runLevel(level, base, rounds, authHeader);
    console.log(JSON.stringify(r));
    await new Promise((res) => setTimeout(res, 2000));
  }
};

main();
