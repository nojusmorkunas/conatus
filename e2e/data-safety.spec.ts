import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { registerAndLogin, testPassword } from "./helpers";

type Task = { id: string; content: string; description: string | null; labels: { name: string }[] };

const inboxId = async (page: Page) =>
  (await page.getByRole("link", { name: "Inbox" }).getAttribute("href"))!.split("/").at(-1)!;

async function created<T extends { id: string }>(page: Page, path: string, data: object) {
  const response = await page.request.post(path, { data });
  expect(response.status(), path).toBe(201);
  return (await response.json()) as T;
}

/** Two signed-in people and a project the first one shares with the second. */
async function sharedProject(owner: Page, member: Page) {
  const stamp = Date.now();
  await registerAndLogin(owner, `e2e-${stamp}-own`);
  await registerAndLogin(member, `e2e-${stamp}-mem`);
  const project = await created<{ id: string }>(owner, "/api/projects", { name: "Shared" });
  const shared = await owner.request.post(`/api/projects/${project.id}/collaborators`, { data: { username: `e2e-${stamp}-mem` } });
  expect(shared.ok()).toBe(true);
  return { projectId: project.id, ownerName: `e2e-${stamp}-own`, memberName: `e2e-${stamp}-mem` };
}

test("labels belong to the person who set them", async ({ browser }) => {
  const [owner, member] = [await (await browser.newContext()).newPage(), await (await browser.newContext()).newPage()];
  const { projectId } = await sharedProject(owner, member);
  const task = await created<Task>(owner, "/api/tasks", { projectId, content: "Labelled by two" });
  const mine = await created<{ id: string }>(owner, "/api/labels", { name: "mine" });
  const theirs = await created<{ id: string }>(member, "/api/labels", { name: "theirs" });
  const labelsFor = async (page: Page) =>
    ((await (await page.request.get("/api/v1/tasks?limit=100")).json()) as { items: Task[] }).items
      .find(({ id }) => id === task.id)!.labels.map(({ name }) => name);

  expect((await owner.request.patch(`/api/tasks/${task.id}`, { data: { labelIds: [mine.id] } })).ok()).toBe(true);
  expect((await member.request.patch(`/api/tasks/${task.id}`, { data: { labelIds: [theirs.id] } })).ok()).toBe(true);
  expect(await labelsFor(owner)).toEqual(["mine"]);
  expect(await labelsFor(member)).toEqual(["theirs"]);

  expect((await member.request.patch(`/api/tasks/${task.id}`, { data: { labelIds: [] } })).ok()).toBe(true);
  expect(await labelsFor(owner)).toEqual(["mine"]);
  expect(await labelsFor(member)).toEqual([]);
});

test("deleting an account keeps what it added to other people's projects", async ({ browser }) => {
  const [owner, member] = [await (await browser.newContext()).newPage(), await (await browser.newContext()).newPage()];
  const { projectId, ownerName, memberName } = await sharedProject(owner, member);
  const task = await created<Task>(member, "/api/tasks", { projectId, content: "Added by the member" });
  await created(owner, "/api/tasks", { projectId, content: "The owner's subtask", parentId: task.id });
  await created(member, "/api/comments", { taskId: task.id, content: "Member's comment" });
  const upload = await member.request.post("/api/attachments", {
    multipart: { taskId: task.id, file: { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("kept") } },
  });
  expect(upload.ok()).toBe(true);
  const attachment = (await upload.json()) as { id: string };

  // The owner can't take the member's work along by accident.
  const refused = await owner.request.delete("/api/account", { data: { username: ownerName } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain('"Shared"');

  expect((await member.request.delete("/api/account", { data: { username: memberName } })).ok()).toBe(true);
  const tasks = ((await (await owner.request.get(`/api/v1/tasks?projectId=${projectId}`)).json()) as { items: Task[] }).items;
  expect(tasks.map(({ content }) => content).sort()).toEqual(["Added by the member", "The owner's subtask"]);
  const comments = (await (await owner.request.get(`/api/comments?taskId=${task.id}`)).json()) as { content: string }[];
  expect(comments.map(({ content }) => content)).toEqual(["Member's comment"]);
  expect(await (await owner.request.get(`/api/attachments/${attachment.id}`)).text()).toBe("kept");
});

test("a password change signs out every other device", async ({ page, browser, request }) => {
  const username = `e2e-${Date.now()}-pw`;
  await registerAndLogin(page, username);
  const other = await (await browser.newContext()).newPage();
  await other.goto("/login");
  await other.getByLabel("Username").fill(username);
  await other.getByLabel("Password").fill(testPassword);
  await other.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(other).toHaveURL(/\/today/);
  const phone = (await (await request.post("/api/v1/auth/device-token", { data: { username, password: testPassword, deviceName: "Phone" } })).json()) as { token: string };
  const script = await created<{ id: string; token: string }>(page, "/api/tokens", { name: "Script" });
  const status = async (token: string) => (await request.get("/api/v1/context", { headers: { Authorization: `Bearer ${token}` } })).status();
  expect(await status(phone.token)).toBe(200);

  await page.goto("/settings");
  await page.getByLabel("Current password").fill(testPassword);
  await page.getByLabel("New password", { exact: true }).fill("another-long-password");
  await page.getByLabel("Confirm new password").fill("another-long-password");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password updated. Your other devices were signed out.")).toBeVisible();

  expect(await status(phone.token)).toBe(401);
  expect(await status(script.token)).toBe(200);
  expect((await other.request.get("/api/labels")).status()).toBe(401);
  await other.goto("/today");
  await expect(other).toHaveURL(/\/login/);
  await page.goto("/today");
  await expect(page.getByRole("link", { name: "Inbox" })).toBeVisible();
});

test("syncing in pages returns every task made in the same instant", async ({ page }) => {
  await registerAndLogin(page, `e2e-${Date.now()}-pages`);
  const contents = Array.from({ length: 25 }, (_, index) => `Imported ${index}`);
  const project = { id: randomUUID(), name: "Imported", color: "gray", order: "a0", isFavorite: false, isArchived: false, isInbox: false };
  // An import writes all its tasks in one transaction, so they share a timestamp.
  const tasks = contents.map((content, index) => ({
    id: randomUUID(), projectId: project.id, sectionId: null, parentId: null, content, description: null, priority: 4,
    dueDate: null, dueTime: null, recurrence: null, isCompleted: false, completedAt: null, order: `a${String.fromCharCode(97 + index)}`,
  }));
  const imported = await page.request.post("/api/import", {
    data: { version: 1, exportedAt: new Date().toISOString(), projects: [project], sections: [], tasks, labels: [], taskLabels: [] },
  });
  expect(imported.ok(), await imported.text()).toBe(true);

  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const body = (await (await page.request.get(`/api/v1/tasks?limit=10${cursor ? `&cursor=${cursor}` : ""}`)).json()) as { items: Task[]; nextCursor: string | null };
    seen.push(...body.items.map(({ content }) => content));
    cursor = body.nextCursor;
  } while (cursor);
  expect(seen.sort()).toEqual(contents.sort());
});

test("Escape keeps what was being typed in a task", async ({ page }) => {
  await registerAndLogin(page, `e2e-${Date.now()}-esc`);
  const projectId = await inboxId(page);
  await created(page, "/api/tasks", { projectId, content: "Plan the trip" });
  await page.goto(`/projects/${projectId}`);
  const dialog = page.getByRole("dialog");
  const open = async (content: string) => {
    await page.locator(`[data-task-content="${content}"]`).getByText(content, { exact: true }).click();
    await expect(dialog).toBeVisible();
  };

  await open("Plan the trip");
  await dialog.getByPlaceholder("Comment").fill("Not sent yet");
  await dialog.getByText("Description", { exact: true }).click();
  await dialog.getByRole("textbox").first().fill("Trains, then the ferry");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await open("Plan the trip");
  await expect(dialog.getByText("Trains, then the ferry")).toBeVisible();
  await expect(dialog.getByPlaceholder("Comment")).toHaveValue("Not sent yet");
  await dialog.locator("#task-dialog-title").click();
  await dialog.locator("input#task-dialog-title").fill("Plan the summer trip");
  await page.keyboard.press("Escape");
  await open("Plan the summer trip");
});
