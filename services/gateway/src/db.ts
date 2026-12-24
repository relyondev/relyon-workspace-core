import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

export type Db = pg.Pool;

export function connect(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', (err) => console.error('koneksi database terputus:', err.message));
  return pool;
}

export async function migrate(db: Db, dir: string): Promise<void> {
  const conn = await db.connect();
  try {
    await conn.query('begin');
    await conn.query('select pg_advisory_xact_lock(727001)');
    await conn.query('create table if not exists migrations (name text primary key, at timestamptz not null default now())');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const done = await conn.query('select 1 from migrations where name = $1', [file]);
      if (done.rowCount) continue;
      await conn.query(await readFile(join(dir, file), 'utf8'));
      await conn.query('insert into migrations (name) values ($1)', [file]);
    }
    await conn.query('commit');
  } catch (err) {
    await conn.query('rollback');
    throw err;
  } finally {
    conn.release();
  }
}
