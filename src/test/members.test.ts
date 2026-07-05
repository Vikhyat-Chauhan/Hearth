import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Mock only auth; the handler runs against the real DB.
vi.mock("@/lib/supabase/server", () => ({ getUser: vi.fn() }));

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

function reqWith(body: unknown) {
  return new Request("http://localhost/api/households/members", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!hasDb)("admin removes a member", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("enforces admin/self guards and cascades the member's assignments", async () => {
    const { sql } = await import("@/db");
    const { getUser } = await import("@/lib/supabase/server");
    const { DELETE } = await import("@/app/api/households/members/route");
    const { generateInviteCode } = await import("@/lib/household");

    const admin = randomUUID();
    const m1 = randomUUID();
    const m2 = randomUUID();
    profileIds.push(admin, m1, m2);
    await sql`
      insert into profiles (id, email, name) values
      (${admin}, ${`a-${admin}@t.dev`}, ${"A"}),
      (${m1}, ${`m1-${m1}@t.dev`}, ${"M1"}),
      (${m2}, ${`m2-${m2}@t.dev`}, ${"M2"})
    `;
    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Remove House"}, ${admin}, ${generateInviteCode()})
      returning *
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships (household_id, user_id, role) values
      (${hh.id}, ${admin}, ${"admin"}),
      (${hh.id}, ${m1}, ${"member"}),
      (${hh.id}, ${m2}, ${"member"})
    `;
    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${hh.id}, ${"Mop"}, ${"FREQ=WEEKLY;BYDAY=FR"}, ${admin})
      returning *
    `;
    await sql`
      insert into chore_assignments (chore_id, user_id) values
      (${chore.id}, ${m1}),
      (${chore.id}, ${m2})
    `;
    await sql`
      insert into chore_logs (chore_id, user_id, occurrence_date)
      values (${chore.id}, ${m1}, ${"2026-06-05"})
    `;

    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;

    // A member cannot remove anyone → 403.
    mocked.mockResolvedValue({ id: m2 });
    expect((await DELETE(reqWith({ householdId: hh.id, userId: m1 }))).status).toBe(403);

    // Admin cannot remove themselves → 400.
    mocked.mockResolvedValue({ id: admin });
    expect((await DELETE(reqWith({ householdId: hh.id, userId: admin }))).status).toBe(400);

    // Admin removes m1 → 200, m1's assignment + membership gone, m2 untouched.
    const res = await DELETE(reqWith({ householdId: hh.id, userId: m1 }));
    expect(res.status).toBe(200);

    const assignments = await sql<{ userId: string }[]>`
      select * from chore_assignments where chore_id = ${chore.id}
    `;
    expect(assignments.map((a) => a.userId)).toEqual([m2]);
    const m1Membership = await sql`
      select * from memberships where household_id = ${hh.id} and user_id = ${m1}
    `;
    expect(m1Membership).toHaveLength(0);
    // Completion history is preserved.
    expect(await sql`select * from chore_logs where chore_id = ${chore.id}`).toHaveLength(1);
  });
});
