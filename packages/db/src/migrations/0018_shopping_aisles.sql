CREATE TABLE "shopping_aisle_rule" (
	"household_id" uuid NOT NULL,
	"ingredient_key" text NOT NULL,
	"category" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopping_aisle_rule_household_id_ingredient_key_pk" PRIMARY KEY("household_id","ingredient_key"),
	CONSTRAINT "shopping_aisle_rule_category_check" CHECK ("shopping_aisle_rule"."category" IS NULL OR "shopping_aisle_rule"."category" IN ('Produce', 'Meat & seafood', 'Dairy & eggs', 'Bakery', 'Pantry', 'Frozen', 'Cleaning & household', 'Other'))
);
--> statement-breakpoint
ALTER TABLE "shopping_item" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "shopping_aisle_rule" ADD CONSTRAINT "shopping_aisle_rule_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_aisle_rule" ADD CONSTRAINT "shopping_aisle_rule_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_item" ADD CONSTRAINT "shopping_item_category_check" CHECK ("shopping_item"."category" IS NULL OR "shopping_item"."category" IN ('Produce', 'Meat & seafood', 'Dairy & eggs', 'Bakery', 'Pantry', 'Frozen', 'Cleaning & household', 'Other'));