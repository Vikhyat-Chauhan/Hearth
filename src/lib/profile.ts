// Small standalone profile lookups shared by the calendar-sync modules and
// routes. Kept separate from src/lib/household.ts to avoid a circular import
// (household.ts already imports from chore-sync.ts).

import { sql } from "@/db";

/** A user's encrypted Google refresh token, or null if they haven't connected
 * Google (or have no profile row yet). */
export async function getGoogleRefreshToken(userId: string): Promise<string | null> {
  const [row] = await sql<{ tok: string | null }[]>`
    select google_refresh_token_enc as tok from profiles where id = ${userId} limit 1
  `;
  return row?.tok ?? null;
}
