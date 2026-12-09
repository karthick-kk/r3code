// nsh branch recreation semantics: why shelf conditionals end in primitive computeds.
import { expect, open, test } from "nsh/test";

test("a primitive-computed condition survives same-value dependency writes; a direct read does not", async () => {
  const app = await open("./branchSemanticsFixture.tsx", { width: 300, height: 200, platform: "linux" });
  await expect(app.texts()).toContain("a:1m/0c");
  await expect(app.texts()).toContain("b:1m/0c");
  for (let i = 0; i < 5; i++) {
    await app.press("label:same");
    await expect(app.texts()).toContain("a:1m/0c");
    await expect(app.texts()).toContain(`b:${i + 2}m/${i + 1}c`);
  }
});
