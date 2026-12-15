import { simulateTrades } from './simulation.js?v=20261216-research9';
self.onmessage = ({ data }) => {
  const start = performance.now();
  try { self.postMessage({ result: simulateTrades(data), elapsedMs: performance.now() - start }); }
  catch (error) { self.postMessage({ error: error.message || 'Simulation failed' }); }
};
