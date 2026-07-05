import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Mock only auth; the handler runs against the real DB.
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

describe.skipIf(!hasDb)("household rename: admin-only PATCH name", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  // Seed an admin + one member. Returns ids.
  async function seedHousehold(name: string) {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const admin = randomUUID();
    const m1 = randomUUID();
    profileIds.push(admin, m1);
    await sql`
      insert into profiles (id, email, name) values
      (${admin}, ${`a-${admin}@t.dev`}, ${"Admin"}),
      (${m1}, ${`m1-${m1}@t.dev`}, ${"Mem One"})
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
      (${hh.id}, ${m1}, ${"member"})
    `;
    return { admin, m1, hh };
  }

  async function nameOf(id: string) {
    const { sql } = await import("@/db");
    const [row] = await sql<{ name: string }[]>`select * from households where id = ${id} limit 1`;
    return row?.name;
  }

  it("admin renames the household; rejects empty name and non-admins", async () => {
    const { getUser } = await import("@/lib/supabase/server");
    const { PATCH } = await import("@/app/api/households/[id]/route");
    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;
    const { admin, m1, hh } = await seedHousehold("Old Name");
    const url = `http://t/api/households/${hh.id}`;

    // A member can't rename → 403, name unchanged.
    mocked.mockResolvedValue({ id: m1 });
    expect((await PATCH(req(url, "PATCH", { name: "Hijacked" }))).status).toBe(403);
    expect(await nameOf(hh.id)).toBe("Old Name");

    // Admin with an empty name → 400, name unchanged.
    mocked.mockResolvedValue({ id: admin });
    expect((await PATCH(req(url, "PATCH", { name: "   " }))).status).toBe(400);
    expect(await nameOf(hh.id)).toBe("Old Name");

    // Admin renames → 200 and the new name persists.
    expect((await PATCH(req(url, "PATCH", { name: "New Name" }))).status).toBe(200);
    expect(await nameOf(hh.id)).toBe("New Name");
  });
});
