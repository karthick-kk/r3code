import { expect, open, test } from "nsh/test";

test("issue detail resizes, Escape cancels a title edit, and only modified Return sends a comment", async () => {
  const app = await open("../../pages/IssuesFixture.tsx", { width: 1200, height: 820, platform: "macos" });
  await app.press("label:Open issue ENG-101: Native Linear sync");
  await app.waitFor("label:Add a comment");
  await app.drag("label:Resize issue detail pane", { x: -80 });
  expect(app.storage()["t3code:issue-panel-width"]).toBe("680");
  expect(app.shows("label:Resizing panel")).toBe(false);

  await app.press("label:Edit issue title");
  await app.type("label:Edit issue title", " - discarded");
  await app.keyboard.press("escape");
  expect(app.shows("label:Save title")).toBe(false);
  await app.press("label:Edit issue title");
  expect(app.value("label:Edit issue title")).toBe("Native Linear sync");
  await app.submit("label:Edit issue title");
  expect(app.shows("label:Save title")).toBe(false);

  await app.type("label:Add a comment", "Shortcut comment");
  await app.keyboard.press("enter");
  expect(app.value("label:Add a comment")).toBe("Shortcut comment\n");
  await app.keyboard.press("mod+enter");
  await app.waitFor("text:Shortcut comment");
  expect(app.value("label:Add a comment")).toBe("");
});

test("Return saves the named issue view", async () => {
  const app = await open("../../pages/IssuesFixture.tsx", { width: 1200, height: 820 });
  await app.press("label:Saved issue views");
  await app.press("label:Save current view");
  await app.type("label:View name", "Team issues");
  await app.submit("label:View name");
  await app.waitFor("label:Saved issue views >> text:Team issues");
  expect(app.shows("label:View name")).toBe(false);
});
