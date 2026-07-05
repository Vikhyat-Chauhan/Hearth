// Applies pending SQL migrations from ./migrations, in filename order, tracking
// what's already run in a `_migrations` table.
// Schema is frozen after Sprint 0 — new migrations are hand-authored SQL files
// named like the existing ones (e.g. 0009_add_foo.sql).
//
// Run with: node --env-file=.env.local scripts/migrate.mjs
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import postgres from "postgres";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const sql = postgres(process.env.DIRECT_URL ?? process.env.DATABASE_URL, {
  prepare: false,
  max: 1,
});

try {
  await sql`create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql`select name from _migrations`).map((r) => r.name));

  const pending = files.filter((f) => !applied.has(f));
  if (pending.length === 0) {
    console.log("No pending migrations.");
  }

  for (const file of pending) {
    const content = readFileSync(path.join(dir, file), "utf8");
    console.log(`Applying ${file}...`);
    await sql.begin(async (tx) => {
      await tx.unsafe(content);
      await tx`insert into _migrations (name) values (${file})`;
    });
  }

  console.log(`Done. ${pending.length} migration(s) applied.`);
} finally {
  await sql.end();
}
