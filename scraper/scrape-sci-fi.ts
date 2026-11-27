import { mkdir, writeFile } from "node:fs/promises";
import { launch } from "@e2e-dev/core";
import { createAgent } from "@e2e-dev/core/agent";
import { web } from "@e2e-dev/web/engine";
import { gateway } from "ai";
import { z } from "zod";

const CATEGORY = "Science Fiction";
const OUTPUT = "output/science-fiction.json";

const listingSchema = z.object({
  total: z.number().int().describe("the number of results stated above the grid"),
  urls: z
    .array(z.string())
    .describe("the absolute URL of every book in the product grid, in order"),
  hasNextPage: z.boolean().describe('whether a "next" page link is shown'),
});

const bookSchema = z.object({
  title: z.string(),
  price: z.number().describe("price in GBP, without the £ sign"),
  inStock: z.boolean(),
  upc: z.string(),
  rating: z.number().int().min(1).max(5).describe("star rating shown under the price"),
  stockCount: z
    .number()
    .int()
    .describe('the number in "In stock (N available)", or 0 when out of stock'),
  numberOfReviews: z.number().int(),
  description: z
    .string()
    .nullable()
    .describe("the product description, or null when there is none"),
});

await using host = await launch(web(), {
  app: { url: "https://books.toscrape.com/" },
  headed: process.argv.includes("--headed"),
});
await using session = await host.newSession();
const { screen } = session;
const agent = createAgent(session, {
  model: gateway(process.env.SCRAPER_MODEL ?? "openai/gpt-6-luna-fast"),
  cache: { dir: ".scraper/cache" },
});

// Each act is recorded and replays with no model calls on later runs. The wait after it confirms the recording.
await session.app.open("/");
await agent.act("Open the {category} book category", {
  params: { category: CATEGORY },
  cacheKey: "open-category",
});
await screen.getByRole("heading", CATEGORY, { level: 1 }).waitFor();

const urls: string[] = [];
for (let pageNumber = 1; ; pageNumber++) {
  const page = await agent.extract("the books listed on this page", {
    schema: listingSchema,
    timeout: 60_000,
  });
  urls.push(...page.urls);
  if (!page.hasNextPage) {
    if (urls.length !== page.total)
      throw new Error(`Expected ${page.total} books but found ${urls.length}`);
    break;
  }
  await agent.act("Go to the next page of results", { cacheKey: "next-page" });
  await screen.getByText(new RegExp(`^Page ${pageNumber + 1} of \\d+$`)).waitFor();
}

const books = [];
for (const url of urls) {
  await session.app.open(url);
  const book = await agent.extract("the details of this book", {
    schema: bookSchema,
    vision: true,
  });
  books.push({ ...book, url });
  console.log(`[${books.length}/${urls.length}] ${book.title} (${book.rating}★, £${book.price})`);
}

await mkdir("output", { recursive: true });
await writeFile(
  OUTPUT,
  `${JSON.stringify({ category: CATEGORY, scrapedAt: new Date().toISOString(), books }, null, 2)}\n`,
);
console.log(`Saved ${books.length} books to ${OUTPUT}`);
