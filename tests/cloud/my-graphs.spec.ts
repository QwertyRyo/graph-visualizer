import { expect, test, type Page } from "@playwright/test";
import {
  addPreset,
  alertDialog,
  CANVAS,
  createUser,
  deleteStoredGraph,
  expectSaved,
  save,
  saveButton,
  setTitle,
  startSignedIn,
  storedGraphs,
  storeGraphFor,
  vertexCount,
  type User,
} from "./helpers";

let user: User;

test.beforeEach(async ({ request }) => {
  user = await createUser(request);
});

const rows = (page: Page) => page.getByRole("listitem");
// exact, or "Delete <title>" matches too
const openRow = (page: Page, title: string) => rows(page).getByRole("button", { name: title, exact: true }).click();

async function openMyGraphs(page: Page): Promise<void> {
  await page.locator("header").getByRole("link", { name: "My graphs" }).click();
  await expect(page).toHaveURL(/\/graphs$/);
  await expect(page.getByText("Loading your graphs…")).toBeHidden();
}

// saves a graph with this title, then starts a blank one
async function saveGraphNamed(page: Page, title: string, preset = "Line of 3"): Promise<void> {
  await setTitle(page, title);
  await addPreset(page, preset);
  await save(page);
  await page.getByRole("button", { name: "New graph" }).click();
  await alertDialog(page, "Start a new graph?").getByRole("button", { name: "New graph" }).click();
  await expect(vertexCount(page)).toHaveText("0");
}

test("signed out, the page asks you to sign in", async ({ page }) => {
  await page.goto("/graphs");

  await expect(page.getByText("Sign in to see the graphs you've saved.")).toBeVisible();
});

test("with nothing saved, the page says so", async ({ page }) => {
  await startSignedIn(page, user);

  await openMyGraphs(page);

  await expect(page.getByText("No saved graphs yet.")).toBeVisible();
});

test("lists only your own graphs, newest first", async ({ page, request }) => {
  const other = await createUser(request);
  await storeGraphFor(request, other.uid, "Someone else's");
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Older");
  await saveGraphNamed(page, "Newer");

  await openMyGraphs(page);

  await expect(rows(page)).toHaveText(["Newer", "Older"]);
});

test("opening a graph asks first, and Cancel stays on the list", async ({ page }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Keep me here");
  await openMyGraphs(page);

  await openRow(page, "Keep me here");
  const confirm = alertDialog(page, "Load this graph?");
  await expect(confirm).toContainText("It will overwrite your current canvas.");
  await confirm.getByRole("button", { name: "Cancel" }).click();

  await expect(page).toHaveURL(/\/graphs$/);
});

test("opening a graph loads it into the editor as saved", async ({ page }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Hexagon", "Cycle of 6");
  await setTitle(page, "Scratch work");
  await addPreset(page, "Line of 3");
  await openMyGraphs(page);

  await openRow(page, "Hexagon");
  await alertDialog(page, "Load this graph?").getByRole("button", { name: "Load" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Graph title")).toHaveValue("Hexagon");
  await expect(vertexCount(page)).toHaveText("6");
  await expectSaved(page);
});

test("a vertex colour survives saving and opening", async ({ page }) => {
  const RED = "#f87171";
  await startSignedIn(page, user);
  await setTitle(page, "Coloured");
  await addPreset(page, "Line of 3");
  await page.evaluate((sel) => {
    const host = document.querySelector(sel) as unknown as { _cyreg: { cy: import("cytoscape").Core } };
    host._cyreg.cy.nodes()[0].select();
  }, CANVAS);
  await page.getByRole("button", { name: `Color ${RED}` }).click();
  await save(page);
  await page.getByRole("button", { name: "New graph" }).click();
  await alertDialog(page, "Start a new graph?").getByRole("button", { name: "New graph" }).click();
  await openMyGraphs(page);

  await openRow(page, "Coloured");
  await alertDialog(page, "Load this graph?").getByRole("button", { name: "Load" }).click();

  await expect(vertexCount(page)).toHaveText("3");
  const colors = await page.evaluate((sel) => {
    const host = document.querySelector(sel) as unknown as { _cyreg: { cy: import("cytoscape").Core } };
    return host._cyreg.cy.nodes().map((n) => n.data("color") as string);
  }, CANVAS);
  expect(colors.filter((c) => c === RED)).toHaveLength(1);
});

test("deleting a graph asks first, and Cancel keeps it", async ({ page, request }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Survivor");
  await openMyGraphs(page);

  await page.getByRole("button", { name: "Delete Survivor" }).click();
  const confirm = alertDialog(page, "Delete this graph?");
  await expect(confirm).toContainText('"Survivor" will be permanently deleted.');
  await confirm.getByRole("button", { name: "Cancel" }).click();

  await expect(rows(page)).toHaveText(["Survivor"]);
  expect(await storedGraphs(request, user.uid)).toHaveLength(1);
});

test("deleting a graph removes it from the list and from your account", async ({ page, request }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Keep");
  await saveGraphNamed(page, "Bin");
  await openMyGraphs(page);

  await page.getByRole("button", { name: "Delete Bin" }).click();
  await alertDialog(page, "Delete this graph?").getByRole("button", { name: "Delete" }).click();

  await expect(rows(page)).toHaveText(["Keep"]);
  expect((await storedGraphs(request, user.uid)).map((g) => g.title)).toEqual(["Keep"]);
  await page.reload();
  await expect(rows(page)).toHaveText(["Keep"]);
});

test("deleting the graph open in the editor keeps the canvas, and the next Save adds a new graph", async ({ page, request }) => {
  await startSignedIn(page, user);
  await setTitle(page, "Open one");
  await addPreset(page, "Line of 3");
  await save(page);
  const [original] = await storedGraphs(request, user.uid);
  await openMyGraphs(page);

  await page.getByRole("button", { name: "Delete Open one" }).click();
  await alertDialog(page, "Delete this graph?").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No saved graphs yet.")).toBeVisible();
  await page.locator("header").getByRole("link", { name: "Graph Visualizer" }).click();

  await expect(vertexCount(page)).toHaveText("3");
  await expect(saveButton(page)).toHaveText("Save");
  await save(page);
  const graphs = await storedGraphs(request, user.uid);
  expect(graphs).toHaveLength(1);
  expect(graphs[0].id).not.toBe(original.id);
});

test("opening a graph deleted elsewhere says it can't be found", async ({ page, request }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Gone soon");
  await openMyGraphs(page);
  const [graph] = await storedGraphs(request, user.uid);
  await deleteStoredGraph(request, graph.id);

  await openRow(page, "Gone soon");
  await alertDialog(page, "Load this graph?").getByRole("button", { name: "Load" }).click();

  const notice = alertDialog(page, "Couldn't open graph");
  await expect(notice).toContainText("This graph doesn't exist, or it belongs to someone else.");
  await notice.getByRole("button", { name: "OK" }).click();
  await expect(page).toHaveURL(/\/graphs$/);
});

test("offline, opening a graph is refused with a notice", async ({ page, context }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Stay put");
  await openMyGraphs(page);
  await context.setOffline(true);

  await openRow(page, "Stay put");
  await alertDialog(page, "Load this graph?").getByRole("button", { name: "Load" }).click();

  await expect(alertDialog(page, "Couldn't open graph")).toContainText("online connection required");
  await expect(page).toHaveURL(/\/graphs$/);
});

test("offline, deleting a graph is refused with a notice", async ({ page, context, request }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Not yet");
  await openMyGraphs(page);
  await context.setOffline(true);

  await page.getByRole("button", { name: "Delete Not yet" }).click();
  await alertDialog(page, "Delete this graph?").getByRole("button", { name: "Delete" }).click();

  await expect(alertDialog(page, "Couldn't delete graph")).toContainText("online connection required");
  await expect(rows(page)).toHaveText(["Not yet"]);
  expect(await storedGraphs(request, user.uid)).toHaveLength(1);
});

test("signing out hides your graphs", async ({ page }) => {
  await startSignedIn(page, user);
  await saveGraphNamed(page, "Private");
  await openMyGraphs(page);
  await expect(rows(page)).toHaveText(["Private"]);

  await page.getByRole("button", { name: user.email }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();

  await expect(page.getByText("Sign in to see the graphs you've saved.")).toBeVisible();
  await expect(page.getByText("Private")).toBeHidden();
});
