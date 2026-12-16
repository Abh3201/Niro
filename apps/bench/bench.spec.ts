import { appendFileSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { ScenarioResult } from "./src/main";

/**
 * Times the engine on the seeded board and writes the numbers to
 * `bench-results.json`, plus a table to the GitHub job summary in CI. No
 * thresholds: timings on shared CI machines are too noisy to fail a build
 * on, so this records a trend to compare between runs.
 */
test("frame times on a 10,000-shape board", async ({ page }) => {
  await page.goto("/?shapes=10000&seed=1");
  await page.waitForFunction(() => window.niroBench?.ready);
  expect(await page.evaluate(() => window.niroBench.shapes)).toBe(10_000);
  const load = await page.evaluate(() => window.niroBench.load);
  const results: ScenarioResult[] = await page.evaluate(() => window.niroBench.run());

  const rows = results.map(
    (r) => `| ${r.name} | ${r.p50} | ${r.p95} | ${r.max} | ${r.scriptP50} | ${r.drawn} |`,
  );
  const table = [
    "| Scenario | p50 ms | p95 ms | max ms | script p50 ms | shapes drawn |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
  const loadTable = [
    "| Opening the board | ms |",
    "|---|---|",
    ...Object.entries(load)
      .filter(([name]) => name !== "updateKB")
      .map(([name, ms]) => `| ${name} | ${ms} |`),
  ].join("\n");
  console.log(`\n${table}\n\n${loadTable}\n(update: ${load.updateKB} KB)\n`);
  writeFileSync(
    "bench-results.json",
    `${JSON.stringify({ date: new Date().toISOString(), load, results }, null, 2)}\n`,
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Frame times, 10,000 shapes\n\n${table}\n\n${loadTable}\n`,
    );
});

/**
 * The shapes canvas is drawn piece by piece: a pan reuses the last frame
 * and draws the strips it uncovered, an edit draws again only where the
 * shapes were and are. After many of both, it must look exactly as if it
 * had been drawn all at once.
 */
test("drawing piece by piece matches drawing it all", async ({ page }) => {
  await page.goto("/?shapes=3000&seed=2");
  await page.waitForFunction(() => window.niroBench?.ready);
  for (const [zoom, seed] of [
    [1, 1],
    [0.25, 2],
    [0.05, 3],
    [0.6, 4],
  ] as const) {
    const { differ, total } = await page.evaluate(([z, s]) => window.niroBench.verify(z, 150, s), [
      zoom,
      seed,
    ] as const);
    expect(differ, `${differ} of ${total} pixels differ at zoom ${zoom}`).toBe(0);
  }
});
