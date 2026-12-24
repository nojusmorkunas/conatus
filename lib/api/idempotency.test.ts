import { beforeEach, describe, expect, test, vi } from "vitest";

const queries = vi.hoisted(() => [] as string[]);

// Every insert reserves its key; the queries show what became of it.
vi.mock("@/lib/db", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return {
    db: drizzle(async (sql) => {
      queries.push(sql.split(" ")[0]);
      return { rows: sql.startsWith("insert") ? [["reservation"]] : [] };
    }),
  };
});

import { withIdempotency } from "./idempotency";

beforeEach(() => {
  queries.length = 0;
});

describe("withIdempotency boundary behavior", () => {
  test("passes through requests without a key", async () => {
    const handler = vi.fn(async () => Response.json({ created: true }, { status: 201 }));
    const response = await withIdempotency(
      new Request("https://example.test/api/v1/tasks", { method: "POST", body: "{}" }),
      { userId: "user", tokenId: null, operation: "tasks.create" },
      handler,
    );
    expect(response.status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  test.each(["", "x".repeat(201)])("rejects invalid key %# before mutation", async (key) => {
    const handler = vi.fn(async () => Response.json({ created: true }));
    const response = await withIdempotency(
      new Request("https://example.test/api/v1/tasks", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: "{}",
      }),
      { userId: "user", tokenId: null, operation: "tasks.create" },
      handler,
    );
    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("withIdempotency outcomes", () => {
  const send = (handler: () => Promise<Response>) =>
    withIdempotency(
      new Request("https://example.test/api/v1/tasks", { method: "POST", headers: { "Idempotency-Key": "key" }, body: "{}" }),
      { userId: "user", tokenId: null, operation: "tasks.create" },
      handler,
    );

  test("keeps an answer to replay", async () => {
    await send(async () => Response.json({ created: true }, { status: 201 }));
    expect(queries).toEqual(["delete", "insert", "update"]);
  });

  test("frees the key when the handler throws, so a retry isn't told to wait", async () => {
    await expect(send(async () => { throw new Error("database gone"); })).rejects.toThrow("database gone");
    expect(queries).toEqual(["delete", "insert", "delete"]);
  });

  test("frees the key after a server error", async () => {
    expect((await send(async () => new Response(null, { status: 503 }))).status).toBe(503);
    expect(queries).toEqual(["delete", "insert", "delete"]);
  });
});
