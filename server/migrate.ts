import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgPool } from './db.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

export async function runMigrations(): Promise<void> {
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const pool = createPgPool({ unpooled: true, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(sql);
    const tablesRes = await client.query<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );
    const triggersRes = await client.query<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM information_schema.triggers
       WHERE trigger_schema = 'public'`
    );
    console.log(
      `Migration complete: ${tablesRes.rows[0].count} tables and ${triggersRes.rows[0].count} triggers verified.`
    );
  } finally {
    client.release();
    await pool.end();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runMigrations().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
