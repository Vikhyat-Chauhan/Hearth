// Chores (server component): two views — "My chores" (the viewer's assigned
// chores with their upcoming occurrences and honor-system done state) and "All
// chores" (every chore in the household). The view switcher lives in <ChoreTabs>.
import { redirect } from "next/navigation";
import { getUser } from "@/lib/supabase/server";
import { getHouseholdContext } from "@/lib/household";
import { getMyChores, getHouseholdChores, getChoreHistory } from "@/lib/chores";
import { viewerToday } from "@/lib/today";
import { NoHouseholdEmptyState } from "@/components/states";
import PageHeader from "@/components/ui/PageHeader";
import LinkButton from "@/components/ui/LinkButton";
import ChoreTabs from "@/components/ChoreTabs";

export default async function ChoresPage() {
  const user = await getUser();
  if (!user) redirect("/");

  const ctx = await getHouseholdContext(user.id);
  if (!ctx) {
    return (
      <NoHouseholdEmptyState
        description="Create or join a household to start seeing your chores."
        icon="✓"
      />
    );
  }

  const isAdmin = ctx.role === "admin";
  const today = await viewerToday();
  const [myChores, allChores, history] = await Promise.all([
    getMyChores(user.id, 5, today),
    getHouseholdChores(user.id, 5, today),
    getChoreHistory(user.id, 14, today),
  ]);

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <PageHeader
        eyebrow="Your tasks"
        icon="✓"
        accent="brand"
        title="Chores"
        action={
          isAdmin ? (
            <LinkButton href="/chores/new" size="sm">
              <span aria-hidden="true">＋</span> New chore
            </LinkButton>
          ) : undefined
        }
      />

      <ChoreTabs
        myChores={myChores}
        allChores={allChores}
        history={history}
        isAdmin={isAdmin}
        today={today}
      />
    </main>
  );
}
