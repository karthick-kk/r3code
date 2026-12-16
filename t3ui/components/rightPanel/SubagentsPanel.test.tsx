import { expect, open, test } from "nsh/test";

const size = { width: 1280, height: 800, platform: "macos" } as const;
const fixture = () => open("./SubagentsFixture.tsx", size);

test("A launches a live Subagents tab with nested requests and non-actionable unloaded tasks", async () => {
  const app = await fixture();
  await app.waitFor("label:Subagents");
  await app.keyboard.press("a");
  await app.waitFor("label:Select Subagents");
  await app.waitFor("label:Open Review");
  await app.waitFor("label:Open Tests");
  await app.waitFor("label:Subagents: Needs input");
  expect(app.texts()).toContain("Needs input");
  expect(app.texts()).toContain("Failed");
  expect(app.texts()).toContain("Unloaded");
  expect(app.shows("label:Open Unloaded")).toBe(false);
  expect(app.texts()).not.toContain("Not an agent");
  await app.press("text:Progress update");
  await app.waitFor("text:Checking types");
  expect(app.texts()).not.toContain("Reading changes");
  await app.press("text:Request approval");
  await app.waitFor("label:Subagents: Needs approval");
  await app.waitFor("text:Needs approval");
  await app.press("label:Open Tests");
  await app.waitFor("text:Selected: nested");
  await app.waitFor("label:Select Subagents", { state: "gone" });
  await app.press("text:Return to main");
  await app.waitFor("label:Open Tests");
  await app.waitFor("text:Checking types");
});

test("the launcher and add menu share one tab, and removals clear stale tasks and descendants", async () => {
  const app = await fixture();
  await app.press("label:Subagents");
  await app.waitFor("label:Open Review");
  await app.press("label:Add panel surface");
  await app.waitFor("label:Add Subagents");
  await app.keyboard.press("a");
  await app.waitFor("label:Add Subagents", { state: "gone" });
  expect(app.texts()).toContain("Tabs: subagents");
  await app.press("text:Remove worker");
  await app.waitFor("label:Open Review", { state: "gone" });
  expect(app.shows("label:Open Tests")).toBe(false);
  expect(app.texts()).not.toContain("Worker task");
  await app.press("text:Clear projection");
  await app.waitFor("text:No subagents yet");
  await app.press("label:Close Subagents");
  await app.waitFor("label:Open a surface");
  await app.keyboard.press("a");
  expect(app.shows("label:Select Subagents")).toBe(false);
});

test("adding Subagents beside another tab and reactivating it from the menu preserves both tabs", async () => {
  const app = await fixture();
  await app.press("label:Diff");
  await app.waitFor("label:Select Diff");
  await app.press("label:Add panel surface");
  await app.waitFor("label:Add Subagents");
  await app.press("label:Add Subagents");
  await app.waitFor("label:Open Review");
  await app.press("label:Select Diff");
  await app.waitFor("label:Open Review", { state: "gone" });
  await app.press("label:Add panel surface");
  await app.waitFor("label:Add Subagents");
  await app.keyboard.press("a");
  await app.waitFor("label:Open Review");
  expect(app.texts()).toContain("Tabs: diff,subagents");
});

test("switching between open panels scopes the rows; a folderless server thread can acquire a child", async () => {
  const app = await fixture();
  await app.press("label:Add panel surface");
  await app.press("label:Add Subagents");
  await app.waitFor("label:Open Review");
  await app.press("text:Switch thread");
  await app.waitFor("label:Workspace panel", { state: "gone" });
  await app.press("text:Panel toggle");
  await app.waitFor("label:Subagents");
  await app.keyboard.press("a");
  expect(app.shows("label:Select Subagents")).toBe(false);
  await app.press("text:Add helper");
  await app.keyboard.press("a");
  await app.waitFor("label:Open Second helper");
  expect(app.texts()).not.toContain("Review");
  await app.press("text:Return to main");
  await app.waitFor("label:Open Review");
  expect(app.shows("label:Open Second helper")).toBe(false);
  await app.press("text:Switch thread");
  await app.waitFor("label:Open Second helper");
  await app.press("label:Open Second helper");
  await app.waitFor("text:Selected: second");
});

test("typing does not launch the tab, and drafts have no Subagents action", async () => {
  const app = await fixture();
  await app.type("label:Draft", "dr");
  await app.keyboard.press("a");
  expect(app.value("label:Draft")).toBe("dra");
  expect(app.shows("label:Select Subagents")).toBe(false);
  await app.press("text:New draft");
  await app.waitFor("label:Workspace panel", { state: "gone" });
  await app.press("text:Panel toggle");
  await app.waitFor("label:Open a surface");
  expect(app.shows("label:Subagents")).toBe(false);
  await app.press("label:Add panel surface");
  await app.waitFor("label:Add Files");
  expect(app.shows("label:Add Subagents")).toBe(false);
});

test("a projected remote task never opens the primary thread with the same id", async () => {
  const app = await fixture();
  await app.press("text:Switch thread");
  await app.waitFor("label:Workspace panel", { state: "gone" });
  await app.press("text:Panel toggle");
  await app.waitFor("label:Subagents");
  await app.press("text:Linked task");
  await app.press("label:Add panel surface");
  await app.waitFor("label:Add Subagents");
  await app.keyboard.press("a");
  await app.waitFor("text:Remote build");
  expect(app.texts()).toContain("on Build machine");
  expect(app.shows("label:Open Remote build")).toBe(false);
  expect(app.shows("label:Open Review")).toBe(false);
  expect(app.texts()).toContain("Selected: other");
});

test("the sheet uses the same rows; Escape closes it without losing the tab", async () => {
  const app = await open("./SubagentsFixture.tsx", { ...size, width: 900 });
  await app.waitFor("label:Close right panel sheet");
  await app.keyboard.press("a");
  await app.waitFor("label:Open Review");
  await app.keyboard.press("escape");
  await app.waitFor("label:Close right panel sheet", { state: "gone" });
  await app.press("text:Panel toggle");
  await app.waitFor("label:Open Tests");
});

test("Tab reaches an openable row, then arrows move focus and Enter opens the selected conversation", async () => {
  const app = await fixture();
  await app.press("label:Subagents");
  await app.waitFor("label:Open Review");
  for (let i = 0; i < 30 && !app.shows("id:Subagent focus"); i++) await app.keyboard.press("tab");
  await app.waitFor("id:Subagent focus");
  await app.keyboard.press("home");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("text:Selected: nested");
});
