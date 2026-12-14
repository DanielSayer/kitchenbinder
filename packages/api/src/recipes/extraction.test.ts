import { recipeContentSchema } from "@prep-sheet/db/recipe-content";
import { describe, expect, it } from "vitest";
import { extractPage } from "./extract-page";
import { fetchPage, isPublicAddress, recipeUrl } from "./fetch-page";
import { sampleRecipe } from "./fixtures";

describe("recipe extraction", () => {
  it("finds Recipe JSON-LD within a graph", () => {
    const data = {
      "@graph": [
        { "@type": "WebPage" },
        {
          "@type": ["Thing", "Recipe"],
          name: "Lemon pasta",
          recipeIngredient: ["200 g pasta"],
        },
      ],
    };
    expect(
      JSON.parse(
        extractPage(
          `<script type="application/ld+json">${JSON.stringify(data)}</script>`,
        ),
      ).name,
    ).toBe("Lemon pasta");
  });
  it("keeps the visible page with Recipe JSON-LD, whose amounts can differ", () => {
    // taste.com.au's metadata says "10.00 gm" where its page says "1 tbsp".
    const data = {
      "@type": "Recipe",
      name: "Gingerbread men",
      recipeIngredient: ["10.00 gm ground ginger"],
    };
    const content = extractPage(
      `<script type="application/ld+json">${JSON.stringify(data)}</script><nav>Subscribe</nav><main><li>1 tbsp ground ginger</li></main>`,
    );
    expect(content).toBe(
      `Recipe metadata:\n${JSON.stringify(data)}\n\nVisible page text:\n1 tbsp ground ginger`,
    );
  });
  it("falls back to readable article text when metadata is broken", () => {
    expect(
      extractPage(
        '<script type="application/ld+json">{broken}</script><nav>Subscribe</nav><main>Mix flour &amp; water. <script>bad()</script>Bake.</main>',
      ),
    ).toBe("Mix flour & water. Bake.");
  });
  it("rejects incomplete stored recipes and negative times", () => {
    expect(
      recipeContentSchema.safeParse({ ...sampleRecipe, ingredients: [] })
        .success,
    ).toBe(false);
    expect(
      recipeContentSchema.safeParse({ ...sampleRecipe, prepMinutes: -1 })
        .success,
    ).toBe(false);
    expect(
      recipeContentSchema.safeParse({ ...sampleRecipe, totalMinutes: -1 })
        .success,
    ).toBe(false);
  });
});

describe("URL import boundaries", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "0.0.0.0",
  ])("blocks non-public address %s", (address) =>
    expect(isPublicAddress(address)).toBe(false),
  );
  it("accepts public IPs", () => expect(isPublicAddress("8.8.8.8")).toBe(true));
  it.each([
    "file:///etc/passwd",
    "https://user:password@example.com",
    "http://example.com:8080",
  ])("rejects unsafe URL %s", (url) => expect(() => recipeUrl(url)).toThrow());
  it("rejects a loopback page before making a request", async () => {
    await expect(fetchPage("http://127.0.0.1/")).rejects.toThrow(
      "Paste the recipe text",
    );
  });
});
