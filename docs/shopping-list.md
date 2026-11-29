# Household shopping list

Each household (see [households](households.md)) has one persistent list at `/shopping`, shared by its members. Every procedure takes an optional `householdId` (omitted = the caller's "Just me") and verifies membership. Items record `addedBy`. Ingredients can be added from the recipe picker, collection selection, or recipe detail, from any recipe the caller can access.

Ingredients retain their original text, recipe title and yield. List edits do not change recipes, and recipe updates or deletion do not change copied ingredients. Duplicate ingredient lines are kept separately. Headings such as "For the sauce:" are not added. A recipe cannot be added again while any of its items remain on the list. Clearing or removing all of its items makes it available again.

Items have three states: needed, bought and owned. Tapping a row ticks it bought (olive). Swiping a row left marks it owned (Have it); a Have it button does the same with a mouse, keyboard or screen reader. Need this returns owned items to needed. Needed items are grouped by aisle or by recipe; bought and owned items collapse into their own sections. Quick add sits at the bottom of the screen. The row menu opens a sheet to edit or remove the item. Ticks, Have it, removals, Clear bought items and Clear the whole list act immediately with an Undo toast; removals are only sent when the toast closes.

## Moving items between aisles

Aisles come from `categoriseGrocery` unless someone has chosen one. The item sheet has an aisle picker (the automatic aisle is labelled Auto). Choosing an aisle moves only that line (`shopping_item.category`). Ticking "Always put … here for this household" saves a household rule (`shopping_aisle_rule`) for the ingredient instead. Rules are keyed by the parsed ingredient name (`aisleKey`), so "400 g tin butter beans" and "2 cans butter beans" share one, and they apply to lines added later. A line's own choice beats the rule, and the rule beats the automatic aisle. "Use the automatic aisle" clears both the line's choice and the rule.

On touch devices, long-pressing a row in By aisle lifts it and an aisle dock slides up; dropping on a tile moves that row, every line of a combined row included. Desktop has no drag; it uses the sheet. Every move is applied immediately with an Undo toast. Within an aisle, rows stay sorted by name.

A current generated trip is regrouped in the same transaction, so it always matches the list. A stale trip picks up the aisles when it is regenerated.

Writes are household-scoped and serialized by a household lock. Recipe additions check current access and run transactionally; simultaneous additions of the same recipe do not duplicate its ingredients. A list holds up to 1,000 items, with up to 100 recipes per addition. Miscellaneous groceries use a request ID so retrying a save does not duplicate them. Unfinished text is stored locally by account and item, while saved items persist in PostgreSQL.

## Database setup

The versioned schema includes `shopping_item`, `shopping_plan` and `shopping_aisle_rule` (migration 0018 adds it and `shopping_item.category`). From the repository root, with the direct migration credential injected as `DATABASE_URL`, run these before starting the candidate web and worker image:

```sh
pnpm db:migrate
pnpm db:verify
```

Stop web and worker before migration and restore runtime credentials before startup. An unversioned installation requires a backup, restored-copy rehearsal and explicitly reviewed `pnpm db:adopt`, followed by verification. Follow the [deployment runbook](deployment.md); do not push the schema of a deployed database.

## Verification

```sh
pnpm build:release
pnpm check-types
pnpm test packages/api/src/shopping.integration.test.ts packages/api/src/shopping/set-aisle.integration.test.ts
```

The build generates web routes before type checking on a clean checkout. The `pnpm test` wrapper provisions and removes a disposable PostgreSQL 18 database; never invoke Vitest directly or use the development/production database. The integration tests create isolated fixture accounts and clean them up afterwards. They cover authentication, personal versus shared recipe access, list privacy, concurrent duplicate additions, ingredient snapshots, item edits, owned/bought restoration, clear and reset.

## Generated shopping trip

Generate shopping list opens `/shopping/generated` and saves one generated view per household. It includes only items still needed, groups them by supermarket category, and preserves every original item and its recipe attribution. Ticking a combined item marks all of its source ingredients bought; unticking restores them to needed.

Grouping runs entirely in code, using each item's parsed ingredient (see [ingredient parsing](ingredient-parsing.md)). Matching items with compatible units are combined whatever their preparation, including grams/kilograms/ounces/pounds, millilitres/litres and garlic cloves. Cups, tablespoons and teaspoons remain separate because measurement standards vary. Different ingredient types, pack sizes, ranges, alternatives, optional lines and ambiguous amounts remain separate. Unrecognised products go into Other. Category rules and totals live in `packages/db/src/shopping-plan.ts` and are covered by its unit tests. Aisles chosen by hand or by household rule win over the automatic category.

Adding, removing or editing ingredients, or marking a generated ingredient owned, makes the generated view stale. Checking off a stale list is rejected by the API until it is regenerated. Bought status changes stay synchronised without making the list stale. Resetting the preparation list also removes the generated view.

Sharing, multiple named lists, serving adjustment and offline synchronisation are outside this version.
