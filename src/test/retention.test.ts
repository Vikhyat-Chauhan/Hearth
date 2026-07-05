import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { toISODate } from "@/lib/recurrence";

// --- Cron route auth (no DB; 401 paths return before any query) ------------
describe("GET /api/cron/retention auth", () => {
  it("returns 401 without the correct bearer token", async () => {
    process.env.CRON_SECRET = "test-secret";
    const { GET } = await import("@/app/api/cron/retention/route");

    const none = await GET(new Request("http://localhost/api/cron/retention"));
    expect(none.status).toBe(401);

    const wrong = await GET(
      new Request("http://localhost/api/cron/retention", {
        headers: { authorization: "Bearer nope" },
      }),
    );
    expect(wrong.status).toBe(401);
  });
});

// --- Pruning logic (DB-backed) ---------------------------------------------
const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

function daysAgo(n: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d;
}

describe.skipIf(!hasDb)("pruneOldData", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    // households cascade-delete chores/logs/announcements/shopping_items.
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("deletes data past its window and keeps recent data", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { pruneOldData } = await import("@/lib/retention");

    // Tight windows so the test's "old" rows fall outside them deterministically.
    process.env.RETENTION_CHORELOG_DAYS = "30";
    process.env.RETENTION_ANNOUNCEMENT_DAYS = "30";
    process.env.RETENTION_SHOPPING_DAYS = "30";

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`ret-${uid}@test.dev`}, ${"Ret"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Retention House"}, ${uid}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${uid}, ${"admin"})`;

    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Trash"}, ${"FREQ=DAILY"}, ${toISODate(daysAgo(100))}, ${uid})
      returning id
    `;

    // chore_logs: one old (by occurrence_date), one recent.
    await sql`
      insert into chore_logs ${sql(
        [
          { choreId: chore.id, userId: uid, occurrenceDate: toISODate(daysAgo(100)) },
          { choreId: chore.id, userId: uid, occurrenceDate: toISODate(daysAgo(2)) },
        ],
        "choreId",
        "userId",
        "occurrenceDate",
      )}
    `;

    // announcements: one old, one recent (created_at).
    const [oldAnn] = await sql<{ id: string }[]>`
      insert into announcements (household_id, author_id, body, created_at)
      values (${hh.id}, ${uid}, ${"old"}, ${daysAgo(100)})
      returning id
    `;
    const [newAnn] = await sql<{ id: string }[]>`
      insert into announcements (household_id, author_id, body, created_at)
      values (${hh.id}, ${uid}, ${"new"}, ${daysAgo(1)})
      returning id
    `;

    // shopping_items: old+checked (pruned), old+unchecked (kept), recent+checked (kept).
    const [oldChecked] = await sql<{ id: string }[]>`
      insert into shopping_items (household_id, name, added_by, checked, created_at)
      values (${hh.id}, ${"old checked"}, ${uid}, ${true}, ${daysAgo(100)})
      returning id
    `;
    const [oldOpen] = await sql<{ id: string }[]>`
      insert into shopping_items (household_id, name, added_by, checked, created_at)
      values (${hh.id}, ${"old open"}, ${uid}, ${false}, ${daysAgo(100)})
      returning id
    `;
    const [recentChecked] = await sql<{ id: string }[]>`
      insert into shopping_items (household_id, name, added_by, checked, created_at)
      values (${hh.id}, ${"recent checked"}, ${uid}, ${true}, ${daysAgo(1)})
      returning id
    `;

    await pruneOldData();

    // chore_logs: old gone, recent kept.
    const logs = await sql<{ occurrenceDate: string }[]>`select occurrence_date from chore_logs where chore_id = ${chore.id}`;
    expect(logs.map((l) => l.occurrenceDate)).toContain(toISODate(daysAgo(2)));
    expect(logs.map((l) => l.occurrenceDate)).not.toContain(toISODate(daysAgo(100)));

    // announcements: old gone, recent kept.
    expect(await sql`select id from announcements where id = ${oldAnn.id}`).toHaveLength(0);
    expect(await sql`select id from announcements where id = ${newAnn.id}`).toHaveLength(1);

    // shopping_items: only old+checked pruned.
    expect(await sql`select id from shopping_items where id = ${oldChecked.id}`).toHaveLength(0);
    expect(await sql`select id from shopping_items where id = ${oldOpen.id}`).toHaveLength(1);
    expect(await sql`select id from shopping_items where id = ${recentChecked.id}`).toHaveLength(1);
  });
});
