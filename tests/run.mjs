// Node: `npm test` (or `node tests/run.mjs`).
import { run } from './crate.test.js';
process.exitCode = (await run()) ? 1 : 0;
