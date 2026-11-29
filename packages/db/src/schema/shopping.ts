import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { Ingredient } from "../ingredients";
import { type ShoppingPlan, shoppingCategories } from "../shopping-plan";
import { user } from "./auth";
import { household } from "./household";

export const shoppingItem = pgTable(
  "shopping_item",
  {
    id: uuid("id").primaryKey(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    addedBy: text("added_by").references(() => user.id, {
      onDelete: "set null",
    }),
    text: text("text").notNull(),
    ingredient: jsonb("ingredient").$type<Ingredient>(),
    status: text("status", { enum: ["needed", "bought", "owned"] })
      .notNull()
      .default("needed"),
    // Keep attribution even if the source recipe is deleted.
    recipeId: uuid("recipe_id"),
    recipeTitle: text("recipe_title"),
    servings: text("servings"),
    /** Aisle chosen by hand for this line; null = household rule or automatic. */
    category: text("category", { enum: shoppingCategories }),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("shopping_item_household_idx").on(table.householdId),
    check("shopping_item_category_check", categoryCheck(table.category)),
  ],
);

const categoryList = sql.raw(
  shoppingCategories.map((value) => `'${value}'`).join(", "),
);
function categoryCheck(column: AnyPgColumn) {
  return sql`${column} IS NULL OR ${column} IN (${categoryList})`;
}

/** A household's chosen aisle for one ingredient, applied to every line of it. */
export const shoppingAisleRule = pgTable(
  "shopping_aisle_rule",
  {
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    /** Normalised parsed ingredient name, see `aisleKey`. */
    ingredientKey: text("ingredient_key").notNull(),
    category: text("category", { enum: shoppingCategories }).notNull(),
    updatedBy: text("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.ingredientKey] }),
    check("shopping_aisle_rule_category_check", categoryCheck(table.category)),
  ],
);

export const shoppingPlan = pgTable("shopping_plan", {
  householdId: uuid("household_id")
    .primaryKey()
    .references(() => household.id, { onDelete: "cascade" }),
  id: uuid("id").notNull(),
  content: jsonb("content").$type<ShoppingPlan>().notNull(),
  sources: jsonb("sources")
    .$type<{ id: string; text: string }[]>()
    .notNull()
    .default([]),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull(),
});
