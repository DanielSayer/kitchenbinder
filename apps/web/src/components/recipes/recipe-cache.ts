import type { QueryClient } from "@tanstack/react-query";
import type { useTRPC } from "@/utils/trpc";

export function refreshAfterRecipeDelete(
  client: QueryClient,
  trpc: ReturnType<typeof useTRPC>,
  id: string,
) {
  // Navigation can leave both queries mounted until the collection renders.
  for (const queryKey of [
    trpc.recipes.get.queryKey({ id }),
    trpc.recipes.cookingHistory.queryKey({ id }),
  ]) {
    client.removeQueries({ queryKey, exact: true });
  }
  return client.invalidateQueries();
}
