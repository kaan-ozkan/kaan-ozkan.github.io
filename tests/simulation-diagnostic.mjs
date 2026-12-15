// Run against actual collected files, not just hand-written market fixtures:
// npm run diagnose:simulation -- --history .local/diagnostic-history.json
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { simulateTrades } from '../assets/simulation.js';

export const sensitivityCases = [
  ['baseline', {}], ['inventory 1', { maxPerItem: 1 }], ['inventory 10', { maxPerItem: 10 }],
  ['inventory 1000', { maxPerItem: 1000 }], ['capital 1g', { startingCopper: 10000 }],
  ['capital 1000g', { startingCopper: 10000000 }], ['horizon 1h', { hours: 1 }],
  ['horizon 168h', { hours: 168 }], ['demand 0%', { marketShare: 0 }],
  ['demand 25%', { marketShare: .25 }], ['listing 8h', { listingDurationHours: 8 }],
  ['listing 24h', { listingDurationHours: 24 }], ['mail delay 6h', { waitHours: 6 }],
  ['Horde to neutral', { route: 'horde-neutral' }], ['orders 100', { minBuyOrders: 100, minSellOrders: 100 }],
  ['seeded 1', { mode: 'seeded', seed: 1 }], ['seeded 2', { mode: 'seeded', seed: 2 }],
];

export function runSimulationDiagnostic(input, cases = sensitivityCases) {
  const rows = cases.map(([label, patch]) => {
    try {
      const result = simulateTrades({ ...input, ...patch });
      const trades = result.operations.map(({ type, hour, itemId, quantity, cashDeltaCopper }) =>
        [type, hour, itemId, quantity, cashDeltaCopper]);
      const fingerprint = createHash('sha256').update(JSON.stringify(trades)).digest('hex');
      return { label, patch, status: 'completed', dataMode: result.dataMode,
        requestedHours: result.requestedHours, hours: result.hours, buys: result.totals.tradesOpened,
        bought: result.totals.unitsBought, sold: result.totals.unitsSold,
        profitCopper: result.totals.netProfitCopper, cashCopper: result.totals.cashCopper,
        fingerprint, coverage: result.coverage, warnings: result.warnings };
    } catch (error) { return { label, patch, status: 'blocked', reason: error.message }; }
  });
  return rows.map(row => ({ ...row, sameTradesAsBaseline: row.status === 'completed' && row.fingerprint === rows[0].fingerprint }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argument = (flag, fallback) => { const at = process.argv.indexOf(flag); return at < 0 ? fallback : process.argv[at + 1]; };
  const snapshotPath = argument('--snapshot', '.local/output/latest.json');
  const historyPath = argument('--history', '.local/output/simulation-history.json');
  const snapshot = JSON.parse(readFileSync(snapshotPath)), history = JSON.parse(readFileSync(historyPath));
  const input = { snapshot, history, startingCopper: 600000, hours: 24, maxPerItem: 100, maxTrades: 1000,
    marketShare: .05, listingDurationHours: 2, waitHours: 1, minBuyOrders: 3, minSellOrders: 3 };
  const report = { snapshotPath, historyPath, historyGeneratedAt: history.generatedAt,
    groups: Object.fromEntries(['replay', 'snapshot'].map(dataMode => [dataMode,
      runSimulationDiagnostic({ ...input, dataMode })])) };
  const output = argument('--output', '.local/simulation-diagnostic.json');
  writeFileSync(output, JSON.stringify(report, null, 2));
  for (const [mode, rows] of Object.entries(report.groups)) {
    console.log(`\n${mode}:`);
    console.table(rows.map(({ label, status, hours, buys, bought, sold, profitCopper, sameTradesAsBaseline }) =>
      ({ label, status, hours, buys, bought, sold, profitCopper, sameTradesAsBaseline })));
    if (rows[0].reason) console.log(rows[0].reason);
  }
  console.log(`Full diagnostic report: ${output}`);
}
