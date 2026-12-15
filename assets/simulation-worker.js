import { simulateTrades } from './simulation.js?v=20261215-workspace';
self.onmessage = ({ data }) => {
  const start = performance.now();
  try { self.postMessage({ result: simulateTrades(data), elapsedMs: performance.now() - start }); }
  catch (error) { self.postMessage({ error: error.message || 'Simulation failed' }); }
};
