import {
  shoppingAisleRule,
  shoppingItem,
} from "@prep-sheet/db/schema/shopping";
import { aisleKey, shoppingCategories } from "@prep-sheet/db/shopping-plan";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { type Database, resolveHousehold } from "../households/access";
import { refreshAisleList } from "./trip";

const category = z.enum(shoppingCategories);

export const setAisleInput = z.object({
  // Omitted householdId = the caller's personal household.
  householdId: z.uuid().optional(),
  ids: z
    .array(z.uuid())
    .min(1)
    .max(100)
    .transform((ids) => [...new Set(ids)]),
  /** These lines' own aisle; null = follow the household rule or automatic. */
  category: category.nullable(),
  /**
   * The household rule for these lines' ingredients: an aisle to always use,
   * null to forget it, omitted to leave it alone.
   */
  rule: category.nullable().optional(),
});

/**
 * Moves lines to an aisle, and optionally remembers or forgets that aisle for
 * their ingredient across the household. A current combined trip is regrouped
 * to match.
 */
export async function setAisle(
  tx: Database,
  userId: string,
  input: z.output<typeof setAisleInput>,
) {
  const householdId = await resolveHousehold(tx, userId, input.householdId, {
    lock: true,
  });
  const items = await tx
    .update(shoppingItem)
    .set({ category: input.category })
    .where(
      and(
        eq(shoppingItem.householdId, householdId),
        inArray(shoppingItem.id, input.ids),
      ),
    )
    .returning({
      text: shoppingItem.text,
      ingredient: shoppingItem.ingredient,
    });
  if (items.length !== input.ids.length)
    throw new TRPCError({
      code: "NOT_FOUND",
      message:
        "This item is no longer on your list. Refresh the list to continue.",
    });
  const { rule } = input;
  if (rule !== undefined) {
    const keys = [
      ...new Set(items.map((item) => aisleKey(item.text, item.ingredient))),
    ];
    if (rule === null)
      await tx
        .delete(shoppingAisleRule)
        .where(
          and(
            eq(shoppingAisleRule.householdId, householdId),
            inArray(shoppingAisleRule.ingredientKey, keys),
          ),
        );
    else
      await tx
        .insert(shoppingAisleRule)
        .values(
          keys.map((ingredientKey) => ({
            householdId,
            ingredientKey,
            category: rule,
            updatedBy: userId,
          })),
        )
        .onConflictDoUpdate({
          target: [
            shoppingAisleRule.householdId,
            shoppingAisleRule.ingredientKey,
          ],
          set: {
            category: sql`excluded.category`,
            updatedBy: sql`excluded.updated_by`,
            updatedAt: sql`now()`,
          },
        });
  }
  await refreshAisleList(tx, householdId);
}
