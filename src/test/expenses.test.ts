import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { expenseCreateSchema, settlementCreateSchema, parseBody } from "@/lib/validation";
import { splitEqually } from "@/lib/utils";

describe("expense validation + split math", () => {
  it("rejects splits that don't sum to the total", () => {
    const r = parseBody(expenseCreateSchema, {
      householdId: randomUUID(),
      description: "Pizza",
      amountCents: 1000,
      paidBy: randomUUID(),
      splits: [{ userId: randomUUID(), shareCents: 400 }, { userId: randomUUID(), shareCents: 400 }],
    });
    expect(r.success).toBe(false);
  });

  it("accepts splits that sum to the total", () => {
    const a = randomUUID();
    const b = randomUUID();
    const r = parseBody(expenseCreateSchema, {
      householdId: randomUUID(),
      description: "Pizza",
      amountCents: 1000,
      paidBy: a,
      splits: [{ userId: a, shareCents: 500 }, { userId: b, shareCents: 500 }],
    });
    expect(r.success).toBe(true);
  });

  it("rejects a settlement between the same member", () => {
    const u = randomUUID();
    const r = parseBody(settlementCreateSchema, { householdId: randomUUID(), fromUserId: u, toUserId: u, amountCents: 500 });
    expect(r.success).toBe(false);
  });

  it("splitEqually distributes remainder and sums exactly", () => {
    const shares = splitEqually(1000, 3);
    expect(shares).toEqual([334, 333, 333]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(1000);
  });
});

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("expense balances", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("computes zero-sum balances from an expense and a settlement", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { computeBalances } = await import("@/lib/expenses");

    const a = randomUUID();
    const b = randomUUID();
    profileIds.push(a, b);
    await sql`
      insert into profiles ${sql(
        [
          { id: a, email: `ea-${a}@test.dev`, name: "Ana" },
          { id: b, email: `eb-${b}@test.dev`, name: "Ben" },
        ],
        "id",
        "email",
        "name",
      )}
    `;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Split House"}, ${a}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships ${sql(
        [
          { householdId: hh.id, userId: a, role: "admin" },
          { householdId: hh.id, userId: b, role: "member" },
        ],
        "householdId",
        "userId",
        "role",
      )}
    `;

    // Ana pays $10, split evenly → Ben owes Ana $5.
    const [exp] = await sql<{ id: string }[]>`
      insert into expenses (household_id, description, amount_cents, paid_by, created_by)
      values (${hh.id}, ${"Dinner"}, ${1000}, ${a}, ${a})
      returning id
    `;
    await sql`
      insert into expense_splits ${sql(
        [
          { expenseId: exp.id, userId: a, shareCents: 500 },
          { expenseId: exp.id, userId: b, shareCents: 500 },
        ],
        "expenseId",
        "userId",
        "shareCents",
      )}
    `;

    let balances = await computeBalances(hh.id);
    const netA = balances.find((x) => x.userId === a)!.netCents;
    const netB = balances.find((x) => x.userId === b)!.netCents;
    expect(netA).toBe(500); // Ana is owed $5
    expect(netB).toBe(-500); // Ben owes $5
    expect(netA + netB).toBe(0); // zero-sum

    // Ben pays Ana $5 → all settled.
    await sql`insert into settlements (household_id, from_user_id, to_user_id, amount_cents, created_by) values (${hh.id}, ${b}, ${a}, ${500}, ${b})`;
    balances = await computeBalances(hh.id);
    expect(balances.find((x) => x.userId === a)!.netCents).toBe(0);
    expect(balances.find((x) => x.userId === b)!.netCents).toBe(0);
  });
});
