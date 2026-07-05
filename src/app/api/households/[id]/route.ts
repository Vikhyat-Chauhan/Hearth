// PATCH /api/households/[id] — admin renames the household.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { householdCreateSchema, parseBody } from "@/lib/validation";
import { isAdmin } from "@/lib/household";
import { ok, badRequest, unauthorized, forbidden, notFound, withErrorHandling, idFromUrl } from "@/lib/api";

async function loadHousehold(id: string) {
  const [row] = await sql`select * from households where id = ${id} limit 1`;
  return row ?? null;
}

export const PATCH = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);
  const household = await loadHousehold(id);
  if (!household) return notFound("Household not found");
  if (!(await isAdmin(user.id, id))) {
    return forbidden("Only the household admin can rename the household");
  }

  const result = parseBody(householdCreateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);

  const [updated] = await sql`
    update households set name = ${result.data.name} where id = ${id} returning *
  `;

  return ok(updated);
});
