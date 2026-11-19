import { createPool } from './pool.js';
import { runMigrations } from './migrate.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const pool = createPool(url, { ssl: ['1', 'true'].includes(String(process.env.DATABASE_SSL)) });
try {
  const res = await runMigrations(pool, undefined, (m) => console.log(`[migrate] ${m}`));
  console.log(`[migrate] done. applied=${res.applied.length} already=${res.skipped.length}`);
} catch (err) {
  console.error(`[migrate] FAILED: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
