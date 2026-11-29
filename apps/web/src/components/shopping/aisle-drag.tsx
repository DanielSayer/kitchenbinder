import {
  type Announcements,
  type CollisionDetection,
  DndContext,
  type DraggableSyntheticListeners,
  DragOverlay,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  type Category,
  shoppingCategories,
} from "@prep-sheet/db/shopping-plan";
import { type ReactNode, useState } from "react";
import { swallowNextClick } from "@/lib/swallow-click";
import { aisles } from "./aisles";

/** What a lifted row carries: its lines, name and current aisle. */
export type AisleDragData = { ids: string[]; name: string; aisle: Category };

const dropId = (category: Category) => `aisle:${category}`;

/**
 * The dock tile under the finger. Hit-testing the page, not measured rects,
 * because the dock slides in after the drag starts.
 */
const tileUnderPointer: CollisionDetection = ({ pointerCoordinates }) => {
  if (!pointerCoordinates) return [];
  const tile = document
    .elementFromPoint(pointerCoordinates.x, pointerCoordinates.y)
    ?.closest<HTMLElement>("[data-aisle-drop]");
  const category = tile?.dataset.aisleDrop;
  return category && !tile.hasAttribute("data-origin")
    ? [{ id: `aisle:${category}` }]
    : [];
};

/**
 * Touch only: long-press a row to lift it, then drop it on an aisle in the
 * dock. Desktop has no drag; the item sheet's aisle picker moves items
 * everywhere.
 */
export function AisleDrag({
  onDrop,
  children,
}: {
  onDrop: (data: AisleDragData, category: Category) => void;
  children: ReactNode;
}) {
  const [active, setActive] = useState<AisleDragData | null>(null);
  const [over, setOver] = useState<Category | null>(null);
  const sensors = useSensors(
    useSensor(TouchSensor, {
      activationConstraint: { delay: 300, tolerance: 8 },
    }),
  );
  const named = (data: unknown) => (data as AisleDragData | undefined)?.name;
  const target = (id: unknown) =>
    typeof id === "string" ? id.replace(/^aisle:/, "") : null;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${named(active.data.current)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `Drop to move ${named(active.data.current)} to ${target(over.id)}.`
        : `${named(active.data.current)} is not over an aisle.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Moved ${named(active.data.current)} to ${target(over.id)}.`
        : `${named(active.data.current)} was not moved.`,
    onDragCancel: ({ active }) =>
      `Cancelled. ${named(active.data.current)} was not moved.`,
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={tileUnderPointer}
      autoScroll={false}
      onDragStart={({ active }) => {
        setActive((active.data.current as AisleDragData) ?? null);
        navigator.vibrate?.(10);
      }}
      onDragOver={({ over }) =>
        setOver((target(over?.id) as Category | null) ?? null)
      }
      onDragEnd={({ active, over }) => {
        const data = active.data.current as AisleDragData | undefined;
        const category = target(over?.id) as Category | null;
        setActive(null);
        setOver(null);
        swallowNextClick();
        if (data && category && category !== data.aisle) onDrop(data, category);
      }}
      onDragCancel={() => {
        setActive(null);
        setOver(null);
      }}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            "Long-press and drag to an aisle to move this item, or use the item's actions.",
        },
      }}
    >
      {children}
      <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
        {active ? (
          <div className="shop-drag-overlay">
            <b>{active.name}</b>
            <small data-over={over ? "" : undefined}>
              {over ? `Move to ${over}` : "Drop on an aisle"}
            </small>
          </div>
        ) : null}
      </DragOverlay>
      {active && <AisleDock origin={active.aisle} over={over} />}
    </DndContext>
  );
}

function AisleDock({
  origin,
  over,
}: {
  origin: Category;
  over: Category | null;
}) {
  return (
    <div className="shop-dock" aria-hidden="true">
      <p>Drop on an aisle</p>
      <div className="shop-dock-grid">
        {shoppingCategories.map((category) => (
          <DockTile
            key={category}
            category={category}
            origin={category === origin}
            over={category === over}
          />
        ))}
      </div>
    </div>
  );
}

function DockTile({
  category,
  origin,
  over,
}: {
  category: Category;
  origin: boolean;
  over: boolean;
}) {
  const { setNodeRef } = useDroppable({
    id: dropId(category),
    disabled: origin,
  });
  const { icon: Icon, tone } = aisles[category];
  return (
    <div
      ref={setNodeRef}
      className="shop-dock-tile"
      data-tone={tone}
      data-aisle-drop={category}
      data-origin={origin || undefined}
      data-over={over || undefined}
    >
      <span className="shop-aisle-icon">
        <Icon size={16} />
      </span>
      {category === "Cleaning & household" ? "Household" : category}
    </div>
  );
}

export type RowDrag = {
  ref: (node: HTMLElement | null) => void;
  listeners: DraggableSyntheticListeners;
  lifted: boolean;
};

/** Makes one list row liftable. No keyboard drag: the sheet covers that. */
export function DragRow({
  id,
  data,
  children,
}: {
  id: string;
  data: AisleDragData;
  children: (drag: RowDrag) => ReactNode;
}) {
  const drag = useDraggable({ id, data });
  return children({
    ref: drag.setNodeRef,
    listeners: drag.listeners,
    lifted: drag.isDragging,
  });
}
