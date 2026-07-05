import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { toISODate } from "@/lib/recurrence";

// Mock only auth; handlers run against the real DB.
vi.mock("@/lib/supabase/server", () => ({ getUser: vi.fn() }));
// No Next request scope in this unit test: stub cookies() so viewerToday() (used
// by the POST future-occurrence guard) falls back to UTC, like the server default.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

// Integration: runs locally (DATABASE_URL from .env.local); skips in CI.
const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("my chores + mark done", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("lists assigned chores, marks done idempotently, and reflects done state", async () => {
    const { sql } = await import("@/db");
    const { getMyChores, isAssignee } = await import("@/lib/chores");
    const { generateInviteCode } = await import("@/lib/household");

    const userId = randomUUID();
    const stranger = randomUUID();
    profileIds.push(userId);
    await sql`insert into profiles (id, email, name) values (${userId}, ${`u-${userId}@test.dev`}, ${"User"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Logs House"}, ${userId}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${userId}, ${"admin"})`;

    // Daily chore so "today" is always an occurrence.
    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${hh.id}, ${"Dishes"}, ${"FREQ=DAILY"}, ${userId})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${userId})`;

    expect(await isAssignee(userId, chore.id)).toBe(true);
    expect(await isAssignee(stranger, chore.id)).toBe(false);

    const before = await getMyChores(userId);
    expect(before).toHaveLength(1);
    const today = toISODate(new Date());
    expect(before[0].occurrences[0].date).toBe(today);
    expect(before[0].occurrences[0].done).toBe(false);

    // Mark today done — twice, to prove idempotency (unique chore+date).
    for (let i = 0; i < 2; i++) {
      await sql`
        insert into chore_logs (chore_id, user_id, occurrence_date)
        values (${chore.id}, ${userId}, ${today})
        on conflict (chore_id, occurrence_date) do nothing
      `;
    }
    const logs = await sql`select * from chore_logs where chore_id = ${chore.id}`;
    expect(logs).toHaveLength(1); // not duplicated

    const after = await getMyChores(userId);
    expect(after[0].occurrences.find((o) => o.date === today)?.done).toBe(true);

    // Mark undone — twice, to prove the delete is idempotent (no row, no error).
    for (let i = 0; i < 2; i++) {
      await sql`delete from chore_logs where chore_id = ${chore.id} and occurrence_date = ${today}`;
    }
    const afterUndo = await sql`select * from chore_logs where chore_id = ${chore.id}`;
    expect(afterUndo).toHaveLength(0);

    const reverted = await getMyChores(userId);
    expect(reverted[0].occurrences.find((o) => o.date === today)?.done).toBe(false);
  });

  it("rejects marking a future occurrence done via the POST route, writing no log", async () => {
    const { sql } = await import("@/db");
    const { getUser } = await import("@/lib/supabase/server");
    const { POST } = await import("@/app/api/chore-logs/route");
    const { generateInviteCode } = await import("@/lib/household");

    const userId = randomUUID();
    profileIds.push(userId);
    await sql`insert into profiles (id, email, name) values (${userId}, ${`u-${userId}@test.dev`}, ${"User"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Future House"}, ${userId}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${userId}, ${"admin"})`;

    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${hh.id}, ${"Trash"}, ${"FREQ=DAILY"}, ${userId})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${userId})`;

    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;
    mocked.mockResolvedValue({ id: userId });

    function reqWith(occurrenceDate: string) {
      return new Request("http://localhost/api/chore-logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choreId: chore.id, occurrenceDate }),
      });
    }

    // A future occurrence is rejected with 400 and persists nothing.
    const tomorrow = toISODate(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect((await POST(reqWith(tomorrow))).status).toBe(400);
    const none = await sql`select * from chore_logs where chore_id = ${chore.id}`;
    expect(none).toHaveLength(0);

    // Today still succeeds and writes a single log.
    const today = toISODate(new Date());
    expect((await POST(reqWith(today))).status).toBe(200);
    const after = await sql`select * from chore_logs where chore_id = ${chore.id}`;
    expect(after).toHaveLength(1);
  });
});
