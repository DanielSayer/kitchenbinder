import type { AppRouter } from "@prep-sheet/api/routers/index";
import {
  aisleGroups,
  automaticAisle,
  shoppingCategories,
} from "@prep-sheet/db/shopping-plan";
import type { MeasurePreferences } from "@prep-sheet/db/units";
import type { inferRouterOutputs } from "@trpc/server";

export type Item = inferRouterOutputs<AppRouter>["shopping"]["list"][number];
export type Status = Item["status"];
export type Mode = "aisle" | "recipe";
/** A list row: one line, or lines of one item that add up, with their total. */
export type Entry =
  | { item: Item }
  | { key: string; name: string; quantity: string | null; items: Item[] };

/** Aisle chosen by hand: the line's own, then the household rule. */
export function chosenAisle(item: Item) {
  return item.category ?? item.aisleRule;
}

/** Where a line shows when grouped by aisle. */
export function aisleOf(item: Item) {
  return chosenAisle(item) ?? automaticAisle(item.text, item.ingredient);
}

export function shoppingGroups(
  needed: Item[],
  mode: Mode,
  measures: MeasurePreferences,
) {
  if (mode === "aisle") {
    const groups = aisleGroups(
      needed.map((item) => ({ ...item, aisle: chosenAisle(item) })),
      measures,
    );
    return shoppingCategories.flatMap((category) => {
      const entries = groups.flatMap(
        ({ category: aisle, ...group }): Entry[] =>
          aisle !== category
            ? []
            : group.items.length > 1
              ? [group]
              : group.items.map((item) => ({ item })),
      );
      return entries.length
        ? [{ key: category, title: category, category, entries }]
        : [];
    });
  }
  return [
    ...needed
      .reduce((map, item) => {
        const key = item.plannedMealId ?? item.recipeId ?? "other";
        map.set(key, [...(map.get(key) ?? []), item]);
        return map;
      }, new Map<string, Item[]>())
      .entries(),
  ].map(([key, entries]) => ({
    key,
    title: entries[0]?.recipeTitle ?? "Other groceries",
    category: undefined,
    entries: entries.map((item): Entry => ({ item })),
  }));
}
