import { randomUUID } from "node:crypto";
import { db } from "@prep-sheet/db";
import { user } from "@prep-sheet/db/schema/auth";
import { household } from "@prep-sheet/db/schema/household";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Context } from "../context";
import { appRouter } from "../routers";

const ownerId = randomUUID();
const otherId = randomUUID();
function caller(id: string) {
  const now = new Date();
  const session: Context["session"] = {
    user: {
      id,
      name: "Aisle test",
      email: `${id}@example.test`,
      emailVerified: false,
      image: null,
      createdAt: now,
      updatedAt: now,
    },
    session: {
      id: randomUUID(),
      token: randomUUID(),
      userId: id,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: now,
      updatedAt: now,
      ipAddress: null,
      userAgent: null,
    },
  };
  return appRouter.createCaller({ auth: null, session }).shopping;
}
const owner = caller(ownerId);
const other = caller(otherId);
const line = (text: string) => ({ id: randomUUID(), text });
const byText = async (text: string) => {
  const found = (await owner.list()).find((item) => item.text === text);
  if (!found) throw new Error(`Missing ${text}`);
  return found;
};

describe("shopping.setAisle with PostgreSQL", () => {
  beforeAll(async () => {
    await db.insert(user).values(
      [ownerId, otherId].map((id) => ({
        id,
        name: "Aisle test",
        email: `${id}@example.test`,
      })),
    );
  });
  beforeEach(async () => {
    await db
      .delete(household)
      .where(inArray(household.ownerId, [ownerId, otherId]));
  });
  afterAll(async () => {
    await db
      .delete(household)
      .where(inArray(household.ownerId, [ownerId, otherId]));
    await db.delete(user).where(inArray(user.id, [ownerId, otherId]));
    await db.$client.end();
  });

  it("moves only the chosen line and regroups a current trip to match", async () => {
    const lines = ["400 g butter beans", "200 g butter beans", "50 g butter"];
    await owner.addLines({ lines: lines.map(line) });
    await owner.generate();
    const before = await owner.generated();
    const moved = await byText("400 g butter beans");
    await owner.setAisle({ ids: [moved.id], category: "Pantry" });
    expect(await byText("400 g butter beans")).toMatchObject({
      category: "Pantry",
      aisleRule: null,
    });
    expect(await byText("200 g butter beans")).toMatchObject({
      category: null,
      aisleRule: null,
    });
    const trip = await owner.generated();
    expect(trip?.stale).toBe(false);
    expect(trip?.id).not.toBe(before?.id);
    expect(
      trip?.content.groups.find((group) => group.itemIds.includes(moved.id)),
    ).toMatchObject({ category: "Pantry", itemIds: [moved.id] });

    await owner.setAisle({ ids: [moved.id], category: null });
    expect(await byText("400 g butter beans")).toMatchObject({
      category: null,
    });
  });

  it("remembers an aisle for the ingredient across the household until forgotten", async () => {
    await owner.addLines({
      lines: ["400 g tin butter beans, drained", "2 cans butter beans"].map(
        line,
      ),
    });
    await other.addLines({ lines: [line("1 can butter beans")] });
    const first = await byText("400 g tin butter beans, drained");
    await owner.setAisle({
      ids: [first.id],
      category: null,
      rule: "Pantry",
    });
    await owner.addLines({ lines: [line("Butter beans")] });
    expect(
      (await owner.list()).map(({ category, aisleRule }) => ({
        category,
        aisleRule,
      })),
    ).toEqual(Array(3).fill({ category: null, aisleRule: "Pantry" }));
    expect((await other.list())[0]?.aisleRule).toBeNull();

    // A line's own choice is kept alongside the rule; changing the rule
    // updates it in place.
    await owner.setAisle({
      ids: [first.id],
      category: "Other",
      rule: "Frozen",
    });
    expect(await byText("2 cans butter beans")).toMatchObject({
      aisleRule: "Frozen",
    });
    expect(await byText("400 g tin butter beans, drained")).toMatchObject({
      category: "Other",
      aisleRule: "Frozen",
    });

    await owner.setAisle({ ids: [first.id], category: null, rule: null });
    expect((await owner.list()).every((item) => item.aisleRule === null)).toBe(
      true,
    );
  });

  it("rejects other households' lines and unknown aisles", async () => {
    await other.addLines({ lines: [line("Tofu")] });
    const [tofu] = await other.list();
    if (!tofu) throw new Error("Missing fixture");
    await expect(
      owner.setAisle({ ids: [tofu.id], category: "Produce" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      other.setAisle({
        ids: [tofu.id],
        category: "Snacks" as "Produce",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await other.list())[0]?.category).toBeNull();
  });
});
