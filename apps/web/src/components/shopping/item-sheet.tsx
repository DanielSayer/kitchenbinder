import {
  automaticAisle,
  type Category,
  shoppingCategories,
} from "@prep-sheet/db/shopping-plan";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useHouseholdScope } from "@/components/households/household-context";
import { Sheet } from "@/components/pantry";
import { useTRPC } from "@/utils/trpc";
import { ErrorNotice } from "../feedback";
import { aisles } from "./aisles";
import { aisleOf, type Item, type Status } from "./shopping-groups";
import type { AisleChange } from "./use-shopping-items";

function useDraft(key: string, initial: string) {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? initial;
    } catch {
      return initial;
    }
  });
  const update = (text: string) => {
    setValue(text);
    try {
      if (text === initial) localStorage.removeItem(key);
      else localStorage.setItem(key, text);
    } catch {
      /* Keep input in memory when storage is unavailable. */
    }
  };
  return [value, update] as const;
}

export function ItemSheet({
  item,
  userId,
  open,
  onClose,
  onStatus,
  onRemove,
  onAisle,
}: {
  item: Item;
  userId: string;
  open: boolean;
  onClose: () => void;
  onStatus: (status: Status) => void;
  onRemove: () => void;
  onAisle: (change: AisleChange, message: string) => void;
}) {
  const trpc = useTRPC();
  const householdId = useHouseholdScope();
  const client = useQueryClient();
  const draftKey = `shopping:${userId}:${item.id}`;
  const [draft, setDraft] = useDraft(draftKey, item.text);
  const auto = automaticAisle(item.text, item.ingredient);
  // The household rule is "on" when it, not the line's own choice, decides.
  const ruleOn = item.aisleRule !== null && item.category === null;
  const [aisle, setAisle] = useState<Category>(() => aisleOf(item));
  const [remember, setRemember] = useState(ruleOn);
  const ingredient = item.ingredient?.item ?? item.text;
  const Ingredient = ingredient.charAt(0).toUpperCase() + ingredient.slice(1);
  /** What Save changes about the aisle, if anything, and its toast. */
  const aisleChange = (): [AisleChange, string] | null => {
    if (remember)
      return ruleOn && aisle === item.aisleRule
        ? null
        : [
            { category: null, rule: aisle },
            `${Ingredient} will always go in ${aisle}`,
          ];
    if (ruleOn)
      return [
        { category: aisle === auto ? null : aisle, rule: null },
        aisle === item.aisleRule
          ? `Forgot the aisle for ${ingredient}`
          : `Moved ${item.text} to ${aisle}`,
      ];
    const category = aisle === (item.aisleRule ?? auto) ? null : aisle;
    return category === item.category
      ? null
      : [{ category }, `Moved ${item.text} to ${aisle}`];
  };
  const chosen = item.category !== null || item.aisleRule !== null;
  const update = useMutation(
    trpc.shopping.updateItem.mutationOptions({
      onSuccess: async () => {
        try {
          localStorage.removeItem(draftKey);
        } catch {
          /* Optional draft storage. */
        }
        await client.invalidateQueries({ queryKey: trpc.shopping.pathKey() });
        onClose();
      },
    }),
  );
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && !update.isPending) onClose();
      }}
      title="Edit item"
      footer={
        <>
          <button
            type="submit"
            form={`shop-edit-${item.id}`}
            className="button button-primary button-block"
            disabled={update.isPending || !draft.trim()}
          >
            {update.isPending ? "Saving..." : "Save"}
          </button>
          <div className="shop-sheet-secondary">
            <button
              type="button"
              className="button button-ghost"
              disabled={update.isPending}
              onClick={() =>
                onStatus(item.status === "needed" ? "owned" : "needed")
              }
            >
              {item.status === "needed" ? "Have it" : "Need this"}
            </button>
            <button
              type="button"
              className="button button-ghost shop-remove"
              disabled={update.isPending}
              onClick={onRemove}
            >
              <Trash2 size={16} aria-hidden="true" />
              Remove
            </button>
          </div>
        </>
      }
    >
      <form
        id={`shop-edit-${item.id}`}
        onSubmit={(event) => {
          event.preventDefault();
          const change = aisleChange();
          const moveAisle = () => change && onAisle(...change);
          if (draft.trim() === item.text) {
            moveAisle();
            onClose();
          } else
            update.mutate(
              { householdId, kind: "text", id: item.id, text: draft },
              { onSuccess: moveAisle },
            );
        }}
      >
        <label className="pick-field">
          <span>Item</span>
          <input
            value={draft}
            maxLength={2000}
            disabled={update.isPending}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        {item.recipeTitle && (
          <p className="meal-sheet-hint shop-sheet-from">
            From {item.recipeTitle}
          </p>
        )}
        <fieldset className="shop-aisle-field" disabled={update.isPending}>
          <legend>Aisle</legend>
          <div className="shop-aisle-options">
            {shoppingCategories.map((category) => {
              const { icon: Icon, tone } = aisles[category];
              return (
                <label
                  key={category}
                  className="shop-aisle-option"
                  data-tone={tone}
                >
                  <input
                    type="radio"
                    name={`aisle-${item.id}`}
                    value={category}
                    checked={aisle === category}
                    onChange={() => setAisle(category)}
                  />
                  <span className="shop-aisle-icon" aria-hidden="true">
                    <Icon size={16} />
                  </span>
                  <span className="shop-aisle-name">{category}</span>
                  {category === auto && (
                    <span className="shop-aisle-auto">
                      Auto
                      <span className="pantry-visually-hidden">matic</span>
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          <label className="shop-aisle-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            <span>
              Always put <b>{ingredient}</b> here for this household
            </span>
          </label>
          {chosen && (
            <button
              type="button"
              className="button button-small button-ghost shop-aisle-reset"
              onClick={() => {
                onAisle(
                  {
                    category: null,
                    ...(item.aisleRule ? { rule: null } : {}),
                  },
                  `${item.text} back in ${auto}`,
                );
                onClose();
              }}
            >
              Use the automatic aisle ({auto})
            </button>
          )}
        </fieldset>
        <ErrorNotice message={update.error?.message} />
      </form>
    </Sheet>
  );
}
