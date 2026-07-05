// Single entry point for all database access.
//
// Golden Principle: never import the postgres client anywhere else — import `sql`
// from here. This keeps connection handling in one place and lets parallel
// streams share one stable surface.
//
// The client is initialized lazily on first query, not at import time, so route
// modules that import `sql` can be loaded during `next build` even before env is
// provisioned. The DATABASE_URL check fires on first real use, surfacing as a
// structured error through withErrorHandling rather than crashing the build.

import postgres from "postgres";

// Reuse the client across hot reloads / Fluid Compute instances.
const globalForDb = globalThis as unknown as {
  sql?: postgres.Sql;
};

function getSql(): postgres.Sql {
  if (globalForDb.sql) return globalForDb.sql;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set — add it to .env.local");
  }

  // Cache the client on global scope in ALL environments. Module/global scope
  // is reused across requests on the same Fluid Compute instance, so without this
  // a brand-new pool would open on every query and exhaust the Supabase
  // transaction pooler under load. `prepare: false` is required for the
  // transaction pooler (port 6543); the limits keep each instance's footprint small.
  //
  // `transform: postgres.camel` maps snake_case DB columns to camelCase JS
  // properties (and back on insert/update) so call sites match the camelCase
  // shapes in src/lib/types.ts without hand-aliasing every column.
  //
  // `date` columns (OID 1082) are parsed back as raw "YYYY-MM-DD" strings,
  // not native Date objects — this matches the string-typed date fields in
  // src/lib/types.ts (scheduleFrom, occurrenceDate, dueDate) and avoids
  // timezone-shift bugs in string-keyed date comparisons.
  const client = postgres(connectionString, {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    transform: postgres.camel,
    types: {
      date: {
        to: 1082,
        from: [1082],
        serialize: (value: string) => value,
        parse: (value: string) => value,
      },
    },
  });
  globalForDb.sql = client;
  return client;
}

// Lazy proxy: calling/property access initializes the real client on demand.
export const sql = new Proxy(function () {} as unknown as postgres.Sql, {
  apply(_target, _thisArg, args) {
    return Reflect.apply(getSql() as unknown as (...a: unknown[]) => unknown, undefined, args);
  },
  get(_target, prop, receiver) {
    return Reflect.get(getSql(), prop, receiver);
  },
});
