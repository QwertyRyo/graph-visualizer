import { expect, test } from "@playwright/test";
import {
  addPreset,
  alertDialog,
  createUser,
  deleteStoredGraph,
  expectSaved,
  fillSignIn,
  save,
  saveButton,
  setTitle,
  startSignedIn,
  storedGraphs,
  vertexCount,
  type User,
} from "./helpers";

let user: User;

test.beforeEach(async ({ request }) => {
  user = await createUser(request);
});

test("saving while signed out asks you to sign in, then finishes the save", async ({ page, request }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await addPreset(page, "Line of 3");

  await saveButton(page).click();
  await fillSignIn(page, user);

  await expectSaved(page);
  expect(await storedGraphs(request, user.uid)).toHaveLength(1);
});

test("closing the sign-in dialog drops the save", async ({ page, request }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await addPreset(page, "Line of 3");

  await saveButton(page).click();
  await page.getByRole("dialog", { name: "Sign in" }).getByRole("button", { name: "Close" }).click();
  // signing in later from the header must not save on its own
  await page.locator("header").getByRole("button", { name: "Sign in" }).click();
  await fillSignIn(page, user);

  await expect(saveButton(page)).toHaveText("Save");
  expect(await storedGraphs(request, user.uid)).toHaveLength(0);
});

test("Save stores the graph under your account", async ({ page, request }) => {
  await startSignedIn(page, user);
  await setTitle(page, "Line plan");
  await addPreset(page, "Line of 3");

  await save(page);

  await expect(saveButton(page)).toHaveAttribute("title", "No unsaved changes");
  const [graph] = await storedGraphs(request, user.uid);
  expect(graph.title).toBe("Line plan");
  expect(graph.doc.nodes).toHaveLength(3);
  expect(graph.doc.edges).toHaveLength(2);
});

test("⌘S or Ctrl+S saves, even from the title box", async ({ page, request }) => {
  await startSignedIn(page, user);
  await addPreset(page, "Line of 3");
  await setTitle(page, "Shortcut");

  await page.getByLabel("Graph title").press("ControlOrMeta+s");

  await expectSaved(page);
  const [graph] = await storedGraphs(request, user.uid);
  expect(graph.title).toBe("Shortcut");
});

test("an edit after saving makes Save available again", async ({ page }) => {
  await startSignedIn(page, user);
  await addPreset(page, "Line of 3");
  await save(page);

  await setTitle(page, "Renamed");

  await expect(saveButton(page)).toHaveText("Save");
  await expect(saveButton(page)).toBeEnabled();
});

test("saving again updates the same graph instead of adding one", async ({ page, request }) => {
  await startSignedIn(page, user);
  await setTitle(page, "First");
  await addPreset(page, "Line of 3");
  await save(page);
  const [first] = await storedGraphs(request, user.uid);

  await setTitle(page, "Second");
  await addPreset(page, "Line of 3");
  await save(page);

  const graphs = await storedGraphs(request, user.uid);
  expect(graphs).toHaveLength(1);
  expect(graphs[0].id).toBe(first.id);
  expect(graphs[0].title).toBe("Second");
  expect(graphs[0].doc.nodes).toHaveLength(6);
  expect(Date.parse(graphs[0].updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
});

for (const [typed, stored] of [
  ["", "Untitled graph"],
  ["   ", "Untitled graph"],
  ["  Padded  ", "Padded"],
] as const) {
  test(`a title of ${JSON.stringify(typed)} is saved as ${JSON.stringify(stored)}`, async ({ page, request }) => {
    await startSignedIn(page, user);
    await addPreset(page, "Line of 3");
    await setTitle(page, typed);

    await save(page);

    const [graph] = await storedGraphs(request, user.uid);
    expect(graph.title).toBe(stored);
  });
}

test("the title box stops at 120 characters", async ({ page, request }) => {
  await startSignedIn(page, user);
  await addPreset(page, "Line of 3");
  await setTitle(page, "x".repeat(150));

  await save(page);

  const [graph] = await storedGraphs(request, user.uid);
  expect(graph.title).toBe("x".repeat(120));
});

test.describe("New graph", () => {
  test("warns that unsaved changes will be lost, and Cancel keeps them", async ({ page }) => {
    await startSignedIn(page, user);
    await addPreset(page, "Line of 3");

    await page.getByRole("button", { name: "New graph" }).click();
    const confirm = alertDialog(page, "Start a new graph?");
    await expect(confirm).toContainText("your unsaved changes will be lost");
    await confirm.getByRole("button", { name: "Cancel" }).click();

    await expect(vertexCount(page)).toHaveText("3");
  });

  test("after a save, says the graph stays in My graphs, and the next Save adds a second graph", async ({ page, request }) => {
    await startSignedIn(page, user);
    await setTitle(page, "One");
    await addPreset(page, "Line of 3");
    await save(page);

    await page.getByRole("button", { name: "New graph" }).click();
    const confirm = alertDialog(page, "Start a new graph?");
    await expect(confirm).toContainText("Your saved graph stays in My graphs.");
    await confirm.getByRole("button", { name: "New graph" }).click();

    await expect(vertexCount(page)).toHaveText("0");
    await expect(saveButton(page)).toHaveText("Save");
    await setTitle(page, "Two");
    await addPreset(page, "Cycle of 6");
    await save(page);

    const titles = (await storedGraphs(request, user.uid)).map((g) => g.title).sort();
    expect(titles).toEqual(["One", "Two"]);
  });
});

test("a graph deleted elsewhere is saved as a new graph", async ({ page, request }) => {
  await startSignedIn(page, user);
  await addPreset(page, "Line of 3");
  await save(page);
  const [original] = await storedGraphs(request, user.uid);
  await deleteStoredGraph(request, original.id);

  await addPreset(page, "Line of 3");
  await save(page);

  const graphs = await storedGraphs(request, user.uid);
  expect(graphs).toHaveLength(1);
  expect(graphs[0].id).not.toBe(original.id);
  expect(graphs[0].doc.nodes).toHaveLength(6);
});

test("offline, Save is refused with a notice, and works again once back online", async ({ page, context, request }) => {
  await startSignedIn(page, user);
  await addPreset(page, "Line of 3");
  await context.setOffline(true);

  await saveButton(page).click();

  const notice = alertDialog(page, "Couldn't save");
  await expect(notice).toContainText("online connection required");
  await notice.getByRole("button", { name: "OK" }).click();
  await expect(saveButton(page)).toHaveText("Save");
  expect(await storedGraphs(request, user.uid)).toHaveLength(0);

  await context.setOffline(false);
  await save(page);
  expect(await storedGraphs(request, user.uid)).toHaveLength(1);
});

test("the saved state survives a reload", async ({ page }) => {
  await startSignedIn(page, user);
  await setTitle(page, "Kept");
  await addPreset(page, "Line of 3");
  await save(page);

  await page.reload();

  await expect(page.getByLabel("Graph title")).toHaveValue("Kept");
  await expect(vertexCount(page)).toHaveText("3");
  await expectSaved(page);
});
