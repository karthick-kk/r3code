// The settled row must not be remounted while a child side chat streams shell events: a remount
// replays the row's enter animation, which is the sidebar blink. Rendered through the real chain
// (settledBlinkFixture) on the headless engine.
import { expect, open, test } from "nsh/test";

test("the settled row is not remounted while a side chat streams shell events", async () => {
  const app = await open("./settledBlinkFixture.tsx", {
    width: 400, height: 600, platform: "linux",
    storage: { "sidebar.prefs": JSON.stringify({ settledExpanded: true, snoozedExpanded: false, collapsedProjects: [] }) },
  });
  await expect(app.texts()).toContain("row:1m/0c:settled-1");
  for (let i = 0; i < 5; i++) {
    await app.press("label:fire");
    await expect(app.texts()).toContain("row:1m/0c:settled-1");
  }
});

test("updates to another thread leave the settled row mounted", async () => {
  const app = await open("./settledBlinkFixture.tsx", {
    width: 400, height: 600, platform: "linux",
    storage: { "sidebar.prefs": JSON.stringify({ settledExpanded: true, snoozedExpanded: false, collapsedProjects: [] }) },
  });
  await expect(app.texts()).toContain("row:1m/0c:settled-1");
  for (let i = 0; i < 5; i++) {
    await app.press("label:fire-other");
    await expect(app.texts()).toContain("row:1m/0c:settled-1");
  }
});

test("the working shelf leaving does not remount the settled row", async () => {
  const app = await open("./settledBlinkFixture.tsx", {
    width: 400, height: 600, platform: "linux",
    storage: { "sidebar.prefs": JSON.stringify({ settledExpanded: true, snoozedExpanded: false, collapsedProjects: [] }) },
  });
  await expect(app.texts()).toContain("row:1m/0c:settled-1");
  await app.press("label:fire-stop");
  await expect(app.texts()).toContain("row:1m/0c:settled-1");
});
