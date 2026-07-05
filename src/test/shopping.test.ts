import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { shoppingItemCreateSchema, parseBody } from "@/lib/validation";

describe("shopping item validation", () => {
  it("rejects an empty item name", () => {
    const r = parseBody(shoppingItemCreateSchema, { householdId: randomUUID(), name: "" });
    expect(r.success).toBe(false);
  });

  it("accepts a valid item name", () => {
    const r = parseBody(shoppingItemCreateSchema, { householdId: randomUUID(), name: "Milk" });
    expect(r.success).toBe(true);
  });
});

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("shopping list read model", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("orders unchecked items before checked ones", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { listShoppingItems } = await import("@/lib/shopping");

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`s-${uid}@test.dev`}, ${"Shopper"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Cart House"}, ${uid}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${uid}, ${"admin"})`;

    await sql`insert into shopping_items (household_id, name, added_by, checked) values (${hh.id}, ${"Bought"}, ${uid}, ${true})`;
    await sql`insert into shopping_items (household_id, name, added_by, checked) values (${hh.id}, ${"Needed"}, ${uid}, ${false})`;

    const list = await listShoppingItems(hh.id);
    expect(list).toHaveLength(2);
    expect(list[0].checked).toBe(false); // unchecked first
    expect(list[0].name).toBe("Needed");
  });
});
