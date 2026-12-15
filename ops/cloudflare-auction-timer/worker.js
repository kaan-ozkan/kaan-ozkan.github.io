// Watch the cached summary index, never the full market feeds. Collection and
// per-market version deduplication remain in Actions.
const MARKET_KEYS = { alliance: 'eu-2-111', horde: 'eu-2-114', neutral: 'eu-2-117' };
export function providerVersions(index, now = Date.now()) {
  if (!Array.isArray(index?.houses)) return null;
  const versions = {};
  for (const [name, key] of Object.entries(MARKET_KEYS)) {
    const houses = index.houses.filter(house => house?.key === key);
    const stamp = houses[0]?.snapshot;
    if (houses.length !== 1 || !Number.isSafeInteger(stamp) || stamp <= 0 || stamp > now + 300000) return null;
    versions[name] = stamp;
  }
  return versions;
}

export function refreshDue(status, now = Date.now(), versions = null) {
  const checked = typeof status?.checkedAt === 'string' ? Date.parse(status.checkedAt) : NaN;
  if (status?.schemaVersion !== 1 || !Number.isFinite(checked) || checked > now + 300000) {
    return { due: true, reason: 'Missing or invalid collector status' };
  }
  if (versions) {
    const advanced = Object.entries(versions).some(([name, stamp]) => !Number.isSafeInteger(status.markets?.[name]) || stamp > status.markets[name]);
    return { due: advanced, reason: advanced ? 'New provider snapshot available' : 'Published markets match the provider', providerSnapshots: versions };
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
  let versions;
  try {
    const response = await fetcher('https://auctionhouse.tk.gg/api/markets',
      { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (response.ok) versions = providerVersions(await response.json(), now);
  } catch { /* The hourly recovery guard remains available if metadata fails. */ }
  const decision = refreshDue(status, now, versions);
  // Temporary verification exercises the credential; the collector independently
  // checks source versions so unchanged market feeds are never downloaded again.
  const verification = typeof env.VERIFY_UNTIL === 'string' && Date.parse(env.VERIFY_UNTIL) > now;
  if (!decision.due && !verification) return { action: 'skipped', ...decision };
  const root = `https://api.github.com/repos/${repository}/actions/workflows/auction-house.yml`;
  const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'User-Agent': 'ForeverAuctionClock/2.0',
    Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' };
  const runsResponse = await fetcher(`${root}/runs?branch=main&per_page=10`,
    { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) });
  if (!runsResponse.ok) throw new Error(`GitHub active-run check failed (HTTP ${runsResponse.status})`);
  const runs = (await runsResponse.json()).workflow_runs;
  if (!Array.isArray(runs)) throw new Error('GitHub returned an invalid active-run list');
  if (runs.some(run => run.head_branch === 'main' && ['queued', 'in_progress', 'pending', 'waiting', 'requested'].includes(run.status))) {
    return { action: 'skipped', ...decision, reason: 'A collection or deployment is already active' };
  }
  const response = await fetcher(`${root}/dispatches`, {
    method: 'POST', headers, redirect: 'manual', signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ ref: 'main' }),
  });
  if (response.status !== 204) throw new Error(`GitHub collection dispatch failed (HTTP ${response.status})`);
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
      intervalMinutes: 1, collectionMode: 'new-provider-snapshot', recoveryIntervalMinutes: 60 }, { status: env.GITHUB_TOKEN ? 200 : 503 });
  },
};
