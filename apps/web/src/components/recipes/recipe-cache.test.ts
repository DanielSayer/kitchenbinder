import type { AppRouter } from "@prep-sheet/api/routers/index";
import {
  QueryClient,
  type QueryKey,
  QueryObserver,
} from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { expect, it, vi } from "vitest";
import { refreshAfterRecipeDelete } from "./recipe-cache";

it("refreshes the collection without refetching a deleted recipe during navigation", async () => {
  const queryClient = new QueryClient();
  const trpc = createTRPCOptionsProxy({
    client: createTRPCClient<AppRouter>({ links: [] }),
    queryClient,
  });
  const id = "deleted";
  const detail = trpc.recipes.get.queryKey({ id });
  const history = trpc.recipes.cookingHistory.queryKey({ id });
  const list = trpc.recipes.list.queryKey();
  const fetch = vi.fn(async (_key: QueryKey) => "updated");
  const unsubscribe = [detail, history, list].map((queryKey) =>
    new QueryObserver(queryClient, {
      queryKey,
      queryFn: () => fetch(queryKey),
      initialData: "cached",
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => {}),
  );
  try {
    await refreshAfterRecipeDelete(queryClient, trpc, id);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(list);
    expect(queryClient.getQueryData(detail)).toBeUndefined();
    expect(queryClient.getQueryData(history)).toBeUndefined();
  } finally {
    for (const stop of unsubscribe) stop();
    queryClient.clear();
  }
});
