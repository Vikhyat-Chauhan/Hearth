// PATCH /api/shopping/[id] — check/uncheck an item.
// DELETE /api/shopping/[id] — remove an item.
// Any member of the item's household may do either.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { shoppingItemUpdateSchema, parseBody } from "@/lib/validation";
import { isMember } from "@/lib/household";
import { ok, badRequest, unauthorized, forbidden, notFound, withErrorHandling, idFromUrl } from "@/lib/api";

async function loadItem(id: string) {
  const [row] = await sql<{ id: string; householdId: string }[]>`
    select id, household_id from shopping_items where id = ${id} limit 1
  `;
  return row ?? null;
}

export const PATCH = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);
  const result = parseBody(shoppingItemUpdateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);

  const item = await loadItem(id);
  if (!item) return notFound("Item not found");
  if (!(await isMember(user.id, item.householdId))) {
    return forbidden("Only household members can change this item");
  }

  const { checked } = result.data;
  const [updated] = await sql`
    update shopping_items
    set checked = ${checked}, checked_by = ${checked ? user.id : null}
    where id = ${id}
    returning *
  `;

  return ok(updated);
});

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);
  const item = await loadItem(id);
  if (!item) return notFound("Item not found");
  if (!(await isMember(user.id, item.householdId))) {
    return forbidden("Only household members can remove this item");
  }

  await sql`delete from shopping_items where id = ${id}`;
  return ok({ id, deleted: true });
});
