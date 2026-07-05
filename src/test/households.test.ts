import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { generateInviteCode } from "@/lib/household";

describe("generateInviteCode", () => {
  it("produces an 8-char code from the unambiguous alphabet", () => {
    const code = generateInviteCode();
    expect(code).toHaveLength(8);
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]+$/); // no 0/O/1/I
  });
  it("is effectively unique across calls", () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateInviteCode()));
    expect(codes.size).toBe(200);
  });
});

// Integration: runs locally (where .env.local provides DATABASE_URL); skips in CI.
const hasDb = !!process.env.DATABASE_URL;
const createdProfiles: string[] = [];
const createdHouseholds: string[] = [];

describe.skipIf(!hasDb)("household DB flow", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (createdHouseholds.length) await sql`delete from households where id in ${sql(createdHouseholds)}`;
    if (createdProfiles.length) await sql`delete from profiles where id in ${sql(createdProfiles)}`;
  });

  it("create → context → join → roles", async () => {
    const { sql } = await import("@/db");
    const { getHouseholdContext, listMembers, isAdmin } = await import("@/lib/household");

    const adminId = randomUUID();
    const memberId = randomUUID();
    createdProfiles.push(adminId, memberId);

    await sql`
      insert into profiles (id, email, name) values
      (${adminId}, ${`admin-${adminId}@test.dev`}, ${"Admin"}),
      (${memberId}, ${`member-${memberId}@test.dev`}, ${"Member"})
    `;

    // Admin creates a household.
    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Test House"}, ${adminId}, ${generateInviteCode()})
      returning *
    `;
    createdHouseholds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${adminId}, ${"admin"})`;

    // Admin's context reflects the household and admin role.
    const ctx = await getHouseholdContext(adminId);
    expect(ctx?.household.id).toBe(hh.id);
    expect(ctx?.role).toBe("admin");
    expect(await isAdmin(adminId, hh.id)).toBe(true);

    // A member joins.
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${memberId}, ${"member"})`;
    expect(await isAdmin(memberId, hh.id)).toBe(false);

    const members = await listMembers(hh.id);
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "member"]);
  });
});
