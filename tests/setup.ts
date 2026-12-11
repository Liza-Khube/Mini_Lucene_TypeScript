import { url } from 'node:inspector';
import { enableInvariantChecks } from '../src/shared/invariants.js';
import { startHangWatchdog } from './helpers/hang-watchdog.js';

const HANG_LIMIT_MS = 30_000;

enableInvariantChecks();

if (process.env['STRYKER_MUTATOR_WORKER'] === undefined && url() === undefined) {
  startHangWatchdog(HANG_LIMIT_MS);
}
