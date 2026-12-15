// This clock only starts GitHub's timer. All collection and its polling guard
// remain in Actions; no market data or archives are stored in Cloudflare.
export function refreshDue(status, now = Date.now()) {
  const checked = typeof status?.checkedAt === 'string' ? Date.parse(status.checkedAt) : NaN;
  if (status?.schemaVersion !== 1 || !Number.isFinite(checked) || checked > now + 300000) {
    return { due: true, reason: 'Missing or invalid collector status' };
  }
  const ageMinutes = Math.max(0, (now - checked) / 60000);
  // Startup jitter should not miss the hour: the collector waits for the full
  // 60-minute window, with an existing 90-second early-arrival allowance.
  return { due: ageMinutes >= 59, ageMinutes, reason: `Last provider check ${ageMinutes.toFixed(1)} minutes ago` };
}

export async function checkAndDispatch(env, fetcher = fetch, now = Date.now()) {
  if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN secret is not configured');
  const repository = env.GITHUB_REPOSITORY || 'kaan-ozkan/kaan-ozkan.github.io';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid repository configuration');
  let status;
  // Workers supports manual redirects without an additional compatibility
  // flag. Never forward the GitHub credential to a redirect destination.
  try {
    const response = await fetcher(`https://kaan-ozkan.github.io/data/status.json?clock=${Math.floor(now / 60000)}`,
      { headers: { 'Cache-Control': 'no-cache' }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (response.ok) status = await response.json();
  } catch { /* Let the Actions timer attempt recovery of a missing publication. */ }
  const decision = refreshDue(status, now);
  // A short-lived deployment verification can exercise the real credential
  // before collection is due. The Actions timer still enforces freshness.
  const verification = typeof env.VERIFY_UNTIL === 'string' && Date.parse(env.VERIFY_UNTIL) > now;
  if (!decision.due && !verification) return { action: 'skipped', ...decision };
  const response = await fetcher(`https://api.github.com/repos/${repository}/actions/workflows/auction-timer.yml/dispatches`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'User-Agent': 'ForeverAuctionClock/1.0',
      Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ ref: 'main', inputs: { force: 'false' } }),
  });
  if (response.status !== 204) throw new Error(`GitHub timer dispatch failed (HTTP ${response.status})`);
  return { action: 'dispatched', ...decision, verification };
}

export default {
  async scheduled(controller, env) {
    const result = await checkAndDispatch(env);
    console.log(JSON.stringify({ clock: 'forever-auctions', scheduledAt: controller.scheduledTime, ...result }));
  },
  async fetch(request, env) {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/health') {
      return new Response('Not found', { status: 404 });
    }
    return Response.json({ service: 'forever-auction-clock', configured: Boolean(env.GITHUB_TOKEN),
      intervalMinutes: 10, collectionIntervalMinutes: 60 }, { status: env.GITHUB_TOKEN ? 200 : 503 });
  },
};
