import type pg from 'pg';

/** Returns the rate effective on `onDate` (YYYY-MM-DD). Throws when not configured. */
export async function getRate(db: pg.Pool | pg.PoolClient, key: string, onDate: string): Promise<number> {
  const { rows } = await db.query<{ value: string }>(
    `SELECT value FROM settings_rates WHERE key = $1 AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1`,
    [key, onDate],
  );
  if (!rows[0]) throw new Error(`rate "${key}" not configured for ${onDate}`);
  return Number(rows[0].value);
}

export async function getRates<K extends string>(db: pg.Pool | pg.PoolClient, keys: readonly K[], onDate: string): Promise<Record<K, number>> {
  const { rows } = await db.query<{ key: K; value: string }>(
    `SELECT DISTINCT ON (key) key, value FROM settings_rates
      WHERE key = ANY($1) AND effective_from <= $2::date
      ORDER BY key, effective_from DESC`,
    [keys, onDate],
  );
  const out = {} as Record<K, number>;
  for (const r of rows) out[r.key] = Number(r.value);
  const missing = keys.filter((k) => out[k] === undefined);
  if (missing.length) throw new Error(`rates not configured for ${onDate}: ${missing.join(', ')}`);
  return out;
}
