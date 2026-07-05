import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { billCreateSchema, parseBody } from "@/lib/validation";
import { parseDollarsToCents, formatCents } from "@/lib/utils";

describe("bill validation + money helpers", () => {
  it("rejects a zero or negative amount", () => {
    const r = parseBody(billCreateSchema, { householdId: randomUUID(), title: "Gas", amountCents: 0 });
    expect(r.success).toBe(false);
  });

  it("rejects a non-integer (float) amount", () => {
    const r = parseBody(billCreateSchema, { householdId: randomUUID(), title: "Gas", amountCents: 12.5 });
    expect(r.success).toBe(false);
  });

  it("accepts a valid bill", () => {
    const r = parseBody(billCreateSchema, { householdId: randomUUID(), title: "Internet", amountCents: 4200 });
    expect(r.success).toBe(true);
  });

  it("parses dollars to integer cents without float drift", () => {
    expect(parseDollarsToCents("42.50")).toBe(4250);
    expect(parseDollarsToCents("0.1")).toBe(10);
    expect(parseDollarsToCents("abc")).toBeNull();
    expect(parseDollarsToCents("1.234")).toBeNull();
  });

  it("formats cents as currency", () => {
    expect(formatCents(4250)).toBe("$42.50");
  });
});

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("bills read model", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("orders unpaid bills before paid ones", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { listBills } = await import("@/lib/bills");

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`b-${uid}@test.dev`}, ${"Payer"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Bill House"}, ${uid}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${uid}, ${"admin"})`;

    await sql`insert into bills (household_id, title, amount_cents, paid, created_by) values (${hh.id}, ${"Paid bill"}, ${1000}, ${true}, ${uid})`;
    await sql`insert into bills (household_id, title, amount_cents, paid, created_by) values (${hh.id}, ${"Unpaid bill"}, ${2000}, ${false}, ${uid})`;

    const list = await listBills(hh.id);
    expect(list).toHaveLength(2);
    expect(list[0].paid).toBe(false); // unpaid first
    expect(list[0].title).toBe("Unpaid bill");
  });
});
