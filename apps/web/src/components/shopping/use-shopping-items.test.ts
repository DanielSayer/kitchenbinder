// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Item } from "./shopping-groups";
import { useShoppingItems } from "./use-shopping-items";

const { addItem, updateItem, setAisle, undo, serverItems } = vi.hoisted(() => ({
  addItem: vi.fn<(input: { id: string; text: string }) => Promise<void>>(),
  updateItem: vi.fn<() => Promise<void>>(),
  setAisle: vi.fn<(input: object) => Promise<void>>(),
  undo: vi.fn(),
  serverItems: { current: [] as Item[] },
}));
vi.mock("@/components/households/household-context", () => ({
  useHouseholdScope: () => undefined,
}));
vi.mock("@/components/pantry", () => ({ undoToast: undo }));
vi.mock("@/utils/trpc", () => ({
  useTRPCClient: () => ({}),
  useTRPC: () => ({
    planner: { pathKey: () => ["planner"] },
    shopping: {
      pathKey: () => ["shopping"],
      list: {
        queryKey: () => ["shopping", "list"],
        queryOptions: () => ({
          queryKey: ["shopping", "list"],
          queryFn: async (): Promise<Item[]> => serverItems.current,
          staleTime: Number.POSITIVE_INFINITY,
        }),
      },
      addItem: {
        mutationOptions: (options: object) => ({
          mutationFn: addItem,
          ...options,
        }),
      },
      updateItem: { mutationOptions: () => ({ mutationFn: updateItem }) },
      setAisle: { mutationOptions: () => ({ mutationFn: setAisle }) },
    },
  }),
}));

function mount() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const hook = renderHook(() => useShoppingItems("user-a"), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
  return { ...hook, client };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  serverItems.current = [];
});

it("restores failed quick entry with the original retry ID", async () => {
  addItem.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce();
  const { result } = mount();
  act(() => result.current.setText("Milk"));
  act(() => result.current.submit());
  expect(result.current.text).toBe("");
  await waitFor(() => expect(result.current.text).toBe("Milk"));
  expect(localStorage.getItem("shopping:user-a:new")).toBe("Milk");
  const first = addItem.mock.calls[0]?.[0];
  await waitFor(() => expect(result.current.add.isPending).toBe(false));
  act(() => result.current.submit());
  await waitFor(() => expect(addItem).toHaveBeenCalledTimes(2));
  expect(addItem.mock.calls[1]?.[0]).toEqual(first);
  await waitFor(() => expect(result.current.add.isPending).toBe(false));
  expect(result.current.text).toBe("");
  expect(localStorage.getItem("shopping:user-a:new")).toBeNull();
});

it("uses a new ID when failed entry is edited before retrying", async () => {
  addItem.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce();
  const { result } = mount();
  act(() => result.current.setText("Milk"));
  act(() => result.current.submit());
  await waitFor(() => expect(result.current.text).toBe("Milk"));
  await waitFor(() => expect(result.current.add.isPending).toBe(false));
  act(() => result.current.setText("Oat milk"));
  act(() => result.current.submit());
  await waitFor(() => expect(addItem).toHaveBeenCalledTimes(2));
  expect(addItem.mock.calls[1]?.[0]).toMatchObject({ text: "Oat milk" });
  expect(addItem.mock.calls[1]?.[0].id).not.toBe(addItem.mock.calls[0]?.[0].id);
});

it.each(["success", "failure"])(
  "keeps newer text when an earlier add ends in %s",
  async (outcome) => {
    let resolve = () => {};
    let reject = (_error: Error) => {};
    const promise = new Promise<void>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    addItem.mockReturnValueOnce(promise);
    const { result } = mount();
    act(() => result.current.setText("Milk"));
    act(() => result.current.submit());
    await waitFor(() => expect(addItem).toHaveBeenCalledOnce());
    act(() => result.current.setText("Bread"));
    await act(async () => {
      if (outcome === "success") resolve();
      else reject(new Error("Offline"));
    });
    await waitFor(() => expect(result.current.add.isPending).toBe(false));
    expect(result.current.text).toBe("Bread");
    expect(localStorage.getItem("shopping:user-a:new")).toBe("Bread");
  },
);

function line(fields: Partial<Item> & Pick<Item, "id" | "text">): Item {
  return {
    householdId: "household",
    addedBy: "user-a",
    ingredient: null,
    status: "needed",
    recipeId: null,
    recipeTitle: null,
    servings: null,
    category: null,
    position: 0,
    createdAt: new Date(0),
    plannedMealId: null,
    aisleRule: null,
    ...fields,
  } as Item;
}

it("moves lines at once and undo restores each line and the rule", async () => {
  const a = line({ id: "a", text: "200 g butter beans" });
  const b = line({ id: "b", text: "1 can butter beans", category: "Other" });
  const c = line({ id: "c", text: "Butter beans" });
  serverItems.current = [a, b, c];
  setAisle.mockResolvedValue();
  const { result, client } = mount();
  await waitFor(() => expect(result.current.items).toHaveLength(3));
  let pending: Promise<void> | undefined;
  act(() => {
    pending = result.current.moveAisle(
      [a, b],
      { category: null, rule: "Pantry" },
      "Butter beans will always go in Pantry",
    );
  });
  expect(
    client
      .getQueryData<Item[]>(["shopping", "list"])
      ?.map(({ category, aisleRule }) => ({ category, aisleRule })),
  ).toEqual(Array(3).fill({ category: null, aisleRule: "Pantry" }));
  await act(() => pending);
  expect(setAisle.mock.calls[0]?.[0]).toEqual({
    householdId: undefined,
    ids: ["a", "b"],
    category: null,
    rule: "Pantry",
  });
  const onUndo = (undo.mock.calls[0]?.[1] as { onUndo?: () => void })?.onUndo;
  expect(onUndo).toBeTypeOf("function");
  setAisle.mockClear();
  act(() => onUndo?.());
  await waitFor(() => expect(setAisle).toHaveBeenCalledTimes(2));
  expect(setAisle.mock.calls.map(([input]) => input)).toEqual([
    { householdId: undefined, ids: ["a"], category: null, rule: null },
    { householdId: undefined, ids: ["b"], category: "Other" },
  ]);
});
