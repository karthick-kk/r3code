import { expect, open, test } from "nsh/test";

const fixture = () => open("./ThreadGroupsFixture.tsx", { width: 940, height: 820, platform: "macos" as const });

test("join and remove use the thread menu; only an incoming shell update changes the row", async () => {
  const app = await fixture();
  await app.rightClick("label:Plan, One");
  await app.press("label:Add to group…");
  await app.press("label:Join Release");
  await expect(app.texts()).toContain("a: none → Release");
  await expect(app.shows("label:Plan, One")).toBe(true);
  await app.press("label:Receive group");
  await app.rightClick("label:Plan, One, Release");
  await app.press("label:Remove from group");
  await expect(app.texts()).toContain("a: Release → none");
  await expect(app.shows("label:Plan, One, Release")).toBe(true);
});

test("create by name handles rejected requests without losing the input", async () => {
  const app = await fixture();
  await app.press("label:Reject");
  await app.rightClick("label:Plan, One");
  await app.press("label:Add to group…");
  await app.type("label:Group name", "  Launch  ");
  await app.press("label:Create group");
  await expect(app.texts()).toContain("a: none → Launch");
  await expect(app.texts()).toContain("Group changed on the server");
  await expect(app.value("label:Group name")).toBe("  Launch  ");
  await app.press("label:Cancel");
  await expect(app.shows("label:Plan, One")).toBe(true);
});

test("the group badge navigates across projects and starts a grouped draft", async () => {
  const app = await fixture();
  await app.press("label:Show group Release >> nth=0");
  await expect(app.shows("label:Pin group")).toBe(true);
  await app.press("label:Open Ship · Two · My Mac");
  await expect(app.texts()).toContain("Open: Ship · Release");
  await app.press("label:Show group Release >> nth=0");
  await app.press("label:New thread in group");
  await expect(app.texts()).toContain("Open: New thread · Release");
});

test("turning off the beta hides group controls without rewriting shell data", async () => {
  const app = await fixture();
  await expect(app.shows("label:Code, One, Release")).toBe(true);
  await app.press("label:Disable beta");
  await expect(app.shows("label:Show group Release")).toBe(false);
  await app.rightClick("label:Code, One");
  await expect(app.shows("label:Move to group…")).toBe(false);
  await expect(app.shows("label:Add to group…")).toBe(false);
  await expect(app.shows("label:Rename thread")).toBe(true);
});

test("Enter creates a group, or joins the existing one by case-insensitive name", async () => {
  const app = await fixture();
  await app.rightClick("label:Plan, One");
  await app.press("label:Add to group…");
  await app.type("label:Group name", "launch");
  await app.submit("label:Group name");
  await expect(app.texts()).toContain("a: none → launch");
  await expect(app.shows("label:Group name")).toBe(false);
  await app.rightClick("label:Plan, One");
  await app.press("label:Add to group…");
  await app.type("label:Group name", "release");
  await app.submit("label:Group name");
  await expect(app.texts()).toContain("a: none → Release");
});

test("group pin dispatches for both projects, with no pin badge until a shell update", async () => {
  const app = await fixture();
  await app.press("label:Show group Release >> nth=0");
  await app.press("label:Pin group");
  await expect(app.texts()).toContain("Pinned requests: c, b");
  await expect(app.shows("label:Unpin thread")).toBe(false);
});
