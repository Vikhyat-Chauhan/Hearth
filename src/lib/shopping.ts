// Shopping list read model (server-only): the shared list for a household,
// unchecked items first, each with the name of who added it.

import { sql } from "@/db";

export interface ShoppingItemView {
  id: string;
  name: string;
  checked: boolean;
  addedBy: string;
  addedByName: string | null;
  addedByEmail: string;
  createdAt: Date;
}

/** All shopping items for a household: unchecked first, then newest first. */
export async function listShoppingItems(householdId: string): Promise<ShoppingItemView[]> {
  return sql<ShoppingItemView[]>`
    select
      si.id,
      si.name,
      si.checked,
      si.added_by,
      p.name as added_by_name,
      p.email as added_by_email,
      si.created_at
    from shopping_items si
    inner join profiles p on si.added_by = p.id
    where si.household_id = ${householdId}
    order by si.checked asc, si.created_at desc
  `;
}
