import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// these talk to the emulators started by `npm run test:cloud`, never to the real project
const PROJECT = "demo-graph-visualizer";
const AUTH = "http://127.0.0.1:9099";
const FIRESTORE = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
// the Firestore emulator treats this token as an admin and skips the security rules
const ADMIN = { Authorization: "Bearer owner" };

export const CANVAS = "div.relative.h-full.w-full.overflow-hidden.bg-white > div.h-full";

export type User = { uid: string; email: string; password: string };

// a fresh account per test, so tests can run in parallel without clearing the emulator
export async function createUser(request: APIRequestContext): Promise<User> {
  const email = `user-${randomUUID()}@example.com`;
  const password = "password123";
  const res = await request.post(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`, {
    data: { email, password, returnSecureToken: true },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return { uid: (await res.json()).localId, email, password };
}

// fills in the sign-in dialog, which must already be open
export async function fillSignIn(page: Page, user: User): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  await dialog.getByLabel("Email").fill(user.email);
  await dialog.getByLabel("Password").fill(user.password);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: user.email })).toBeVisible();
}

// opens the editor with an empty canvas and signs in
export async function startSignedIn(page: Page, user: User): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator("header").getByRole("button", { name: "Sign in" }).click();
  await fillSignIn(page, user);
}

export async function addPreset(page: Page, label: string): Promise<void> {
  await page.getByRole("button", { name: /^Presets/ }).click();
  await page.getByRole("menuitem", { name: label }).click();
}

export async function setTitle(page: Page, title: string): Promise<void> {
  await page.getByLabel("Graph title").fill(title);
}

export const saveButton = (page: Page) => page.getByRole("button", { name: /^(Save|Saving…|Saved)$/ });

export async function save(page: Page): Promise<void> {
  await saveButton(page).click();
  await expectSaved(page);
}

export async function expectSaved(page: Page): Promise<void> {
  await expect(saveButton(page)).toHaveText("Saved");
  await expect(saveButton(page)).toBeDisabled();
}

export const vertexCount = (page: Page) => page.getByText("Vertex Count:").locator("+ dd");

// the confirm or notice dialog, found by its heading
export const alertDialog = (page: Page, title: string) => page.getByRole("dialog", { name: title });

export type StoredGraph = {
  id: string;
  ownerId: string;
  title: string;
  doc: { nodes: { id: string; label: string; color?: string }[]; edges: unknown[] };
  updatedAt: string;
};

type FirestoreDoc = { name: string; fields: Record<string, { stringValue?: string; timestampValue?: string }> };

function toStored(d: FirestoreDoc): StoredGraph {
  const data = d.fields.data?.stringValue ?? "{}";
  return {
    id: d.name.split("/").pop()!,
    ownerId: d.fields.ownerId?.stringValue ?? "",
    title: d.fields.title?.stringValue ?? "",
    doc: JSON.parse(data),
    updatedAt: d.fields.updatedAt?.timestampValue ?? "",
  };
}

// every graph the user owns, read straight from the emulator
export async function storedGraphs(request: APIRequestContext, uid: string): Promise<StoredGraph[]> {
  const res = await request.get(`${FIRESTORE}/graphs?pageSize=1000`, { headers: ADMIN });
  expect(res.ok(), await res.text()).toBe(true);
  const docs: FirestoreDoc[] = (await res.json()).documents ?? [];
  return docs.map(toStored).filter((g) => g.ownerId === uid);
}

export async function deleteStoredGraph(request: APIRequestContext, id: string): Promise<void> {
  const res = await request.delete(`${FIRESTORE}/graphs/${id}`, { headers: ADMIN });
  expect(res.ok(), await res.text()).toBe(true);
}

// a graph owned by someone else, written past the rules
export async function storeGraphFor(request: APIRequestContext, ownerId: string, title: string): Promise<void> {
  const now = new Date().toISOString();
  const res = await request.post(`${FIRESTORE}/graphs`, {
    headers: ADMIN,
    data: {
      fields: {
        ownerId: { stringValue: ownerId },
        title: { stringValue: title },
        data: { stringValue: '{"version":1}' },
        createdAt: { timestampValue: now },
        updatedAt: { timestampValue: now },
      },
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
}
