import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Mock only auth; the handlers run against the real DB.
vi.mock("@/lib/supabase/server", () => ({ getUser: vi.fn() }));

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

function req(url: string, method: string, body: unknown) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!hasDb)("household lifecycle: leave / delete / transfer", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  // Seed an admin + two members + a chore assigned to both members. Returns ids.
  async function seedHousehold(name: string) {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const admin = randomUUID();
    const m1 = randomUUID();
    const m2 = randomUUID();
    profileIds.push(admin, m1, m2);
    await sql`
      insert into profiles (id, email, name) values
      (${admin}, ${`a-${admin}@t.dev`}, ${"Admin"}),
      (${m1}, ${`m1-${m1}@t.dev`}, ${"Mem One"}),
      (${m2}, ${`m2-${m2}@t.dev`}, ${"Mem Two"})
    `;
    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${name}, ${admin}, ${generateInviteCode()})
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
    return { admin, m1, m2, hh, chore };
  }

  it("member leaves: removes their membership + assignments, admin can't leave", async () => {
    const { sql } = await import("@/db");
    const { getUser } = await import("@/lib/supabase/server");
    const { POST: LEAVE } = await import("@/app/api/households/leave/route");
    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;
    const { admin, m1, m2, hh, chore } = await seedHousehold("Leave House");

    // A non-member can't leave → 403.
    mocked.mockResolvedValue({ id: randomUUID() });
    expect((await LEAVE(req("http://t/api/households/leave", "POST", { householdId: hh.id }))).status).toBe(403);

    // The admin can't leave → 400.
    mocked.mockResolvedValue({ id: admin });
    expect((await LEAVE(req("http://t/api/households/leave", "POST", { householdId: hh.id }))).status).toBe(400);

    // m1 leaves → 200; their membership + assignment gone, m2 untouched.
    mocked.mockResolvedValue({ id: m1 });
    expect((await LEAVE(req("http://t/api/households/leave", "POST", { householdId: hh.id }))).status).toBe(200);

    const m1Membership = await sql`
      select * from memberships where household_id = ${hh.id} and user_id = ${m1}
    `;
    expect(m1Membership).toHaveLength(0);
    const assignments = await sql<{ userId: string }[]>`
      select * from chore_assignments where chore_id = ${chore.id}
    `;
    expect(assignments.map((a) => a.userId)).toEqual([m2]);
  });

  it("admin transfers to a member and leaves; non-admin/self/non-member are rejected", async () => {
    const { sql } = await import("@/db");
    const { getUser } = await import("@/lib/supabase/server");
    const { POST: TRANSFER } = await import("@/app/api/households/transfer/route");
    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;
    const { admin, m1, m2, hh } = await seedHousehold("Transfer House");

    // A member can't transfer → 403.
    mocked.mockResolvedValue({ id: m2 });
    expect(
      (await TRANSFER(req("http://t/api/households/transfer", "POST", { householdId: hh.id, newAdminUserId: m1 }))).status,
    ).toBe(403);

    mocked.mockResolvedValue({ id: admin });
    // Transferring to self → 400.
    expect(
      (await TRANSFER(req("http://t/api/households/transfer", "POST", { householdId: hh.id, newAdminUserId: admin }))).status,
    ).toBe(400);
    // Transferring to a non-member → 400.
    expect(
      (await TRANSFER(req("http://t/api/households/transfer", "POST", { householdId: hh.id, newAdminUserId: randomUUID() }))).status,
    ).toBe(400);

    // Admin hands off to m1 → 200; m1 is admin, household.adminUserId updated, old admin gone.
    expect(
      (await TRANSFER(req("http://t/api/households/transfer", "POST", { householdId: hh.id, newAdminUserId: m1 }))).status,
    ).toBe(200);

    const [m1Row] = await sql<{ role: string }[]>`
      select * from memberships where household_id = ${hh.id} and user_id = ${m1}
    `;
    expect(m1Row.role).toBe("admin");
    const [hhRow] = await sql<{ adminUserId: string }[]>`
      select * from households where id = ${hh.id}
    `;
    expect(hhRow.adminUserId).toBe(m1);
    const oldAdmin = await sql`
      select * from memberships where household_id = ${hh.id} and user_id = ${admin}
    `;
    expect(oldAdmin).toHaveLength(0);
  });

  it("admin deletes the household (cascade); a member is forbidden", async () => {
    const { sql } = await import("@/db");
    const { getUser } = await import("@/lib/supabase/server");
    const { DELETE } = await import("@/app/api/households/route");
    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;
    const { admin, m1, hh, chore } = await seedHousehold("Delete House");

    // A member can't delete → 403.
    mocked.mockResolvedValue({ id: m1 });
    expect((await DELETE(req("http://t/api/households", "DELETE", { householdId: hh.id }))).status).toBe(403);

    // Admin deletes → 200; household + memberships + chores cascade-gone.
    mocked.mockResolvedValue({ id: admin });
    expect((await DELETE(req("http://t/api/households", "DELETE", { householdId: hh.id }))).status).toBe(200);

    expect(await sql`select * from households where id = ${hh.id}`).toHaveLength(0);
    expect(await sql`select * from memberships where household_id = ${hh.id}`).toHaveLength(0);
    expect(await sql`select * from chores where id = ${chore.id}`).toHaveLength(0);
  });
});
