import type { Ingredient } from "@prep-sheet/db/ingredients";
import { shoppingAisleRule } from "@prep-sheet/db/schema/shopping";
import { aisleKey, type Category } from "@prep-sheet/db/shopping-plan";
import { eq } from "drizzle-orm";
import type { Database } from "../households/access";

export type AisleRules = ReadonlyMap<string, Category>;

/** A household's aisle rules, by ingredient key. */
export async function aisleRules(
  database: Database,
  householdId: string,
): Promise<AisleRules> {
  const rows = await database
    .select({
      key: shoppingAisleRule.ingredientKey,
      category: shoppingAisleRule.category,
    })
    .from(shoppingAisleRule)
    .where(eq(shoppingAisleRule.householdId, householdId));
  return new Map(rows.map((row) => [row.key, row.category]));
}

type Line = {
  text: string;
  ingredient?: Ingredient | null;
  category?: Category | null;
};

/** The household rule for a line's ingredient, if any. */
export function ruleFor(line: Line, rules: AisleRules) {
  return rules.get(aisleKey(line.text, line.ingredient)) ?? null;
}

/** A line's aisle chosen by hand: its own choice first, then the household rule. */
export function chosenAisle(line: Line, rules: AisleRules) {
  return line.category ?? ruleFor(line, rules);
}
