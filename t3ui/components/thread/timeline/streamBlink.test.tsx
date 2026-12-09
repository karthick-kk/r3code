// The streaming-flicker fix holds under headless probes. See streamBlinkFixture.tsx.
import { expect, open, test } from "nsh/test";

test("streaming writes keep the branches mounted and play the fade only on insert", async () => {
  const app = await open("./streamBlinkFixture.tsx", { width: 900, height: 800, platform: "linux" });
  await app.waitFor("text:thought:first thought");
  // Initial: row mounted, last block faded in once, content not expanded.
  await expect(app.texts()).toContain("counts r:1/0 c:0/0 f:1 t:0");
  await app.press("label:expand");
  await app.waitFor("text:content:1m/0c");
  await expect(app.texts()).toContain("counts r:1/0 c:1/0 f:1 t:1");
  // M2: five same-id row replacements must NOT recreate the expanded content.
  for (let i = 0; i < 5; i++) await app.press("label:thought");
  await app.waitFor("text:thought:first thought x x x x x");
  await expect(app.texts()).toContain("counts r:1/0 c:1/0 f:1 t:6");
  // M1: five tokens extending the last block must NOT replay the fade.
  for (let i = 0; i < 5; i++) await app.press("label:token");
  await app.waitFor("text:streaming paragraph, part one more more more more more");
  await expect(app.texts()).toContain("counts r:1/0 c:1/0 f:1 t:11");
  // M1: a genuinely inserted block plays the fade exactly once.
  await app.press("label:insert");
  await app.waitFor("text:a new block");
  await expect(app.texts()).toContain("counts r:1/0 c:1/0 f:2 t:12");
});
