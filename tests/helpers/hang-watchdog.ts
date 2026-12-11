import { Worker } from 'node:worker_threads';
import { beforeEach, expect } from 'vitest';

const HEARTBEAT_INTERVAL_MS = 1_000;

const WATCHDOG_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { writeSync } = require('node:fs');
let lastHeartbeat = Date.now();
let testName = '';
parentPort.on('message', (message) => {
  lastHeartbeat = Date.now();
  if (typeof message === 'string') {
    testName = message;
  }
});
setInterval(() => {
  const blockedMs = Date.now() - lastHeartbeat;
  if (blockedMs > workerData.limitMs) {
    writeSync(
      2,
      '\\nHanging test: the test process was blocked for ' + blockedMs + ' ms while running "' +
        testName + '" and was stopped\\n',
    );
    process.kill(process.pid, 'SIGKILL');
  }
}, workerData.heartbeatIntervalMs);
`;

export function startHangWatchdog(limitMs: number): void {
  const watchdog = new Worker(WATCHDOG_SOURCE, {
    eval: true,
    workerData: { limitMs, heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS },
  });
  watchdog.unref();

  setInterval(() => {
    watchdog.postMessage(null);
  }, HEARTBEAT_INTERVAL_MS).unref();

  beforeEach(() => {
    watchdog.postMessage(expect.getState().currentTestName ?? '');
  });
}
