import { and, asc, count, eq, isNull, ne, sql } from "drizzle-orm";

import { invalid, unauthorized } from "@/lib/api/responses";
import { normalizeUsername, REGISTRATION_LOCK_ID } from "@/lib/auth/registration";
import { requireSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { projectCollaborators, projects, users } from "@/lib/db/schema";
import { notifyDevices } from "@/lib/push";
import { accountDeleteSchema, registerSchema } from "@/lib/validation";

export async function PATCH(request: Request) {
  const sessionUser = await requireSessionUser();
  if (!sessionUser) return unauthorized();

  const parsed = registerSchema
    .pick({ username: true })
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalid(parsed.error);

  const { username } = parsed.data;
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, username), ne(users.id, sessionUser.id)))
    .limit(1);
  if (taken) {
    return Response.json({ error: "That username is already taken." }, { status: 409 });
  }

  await db
    .update(users)
    .set({ username, updatedAt: new Date() })
    .where(eq(users.id, sessionUser.id));

  notifyDevices(sessionUser);

  return Response.json({ ok: true, username });
}

export async function DELETE(request: Request) {
  const sessionUser = await requireSessionUser();
  if (!sessionUser) return unauthorized();

  const parsed = accountDeleteSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json({ error: "Username does not match" }, { status: 400 });
  }

  // Owned projects go with the account. In a shared one that would take other
  // people's work with it, so the owner has to say what happens to it first.
  const shared = await db
    .selectDistinct({ id: projects.id, name: projects.name })
    .from(projects)
    .innerJoin(projectCollaborators, eq(projectCollaborators.projectId, projects.id))
    .where(and(eq(projects.userId, sessionUser.id), isNull(projects.deletedAt)))
    .orderBy(asc(projects.name));
  if (shared.length) {
    return Response.json(
      {
        error: `Other people still use ${shared.map((project) => `"${project.name}"`).join(", ")}. Remove them from the project or delete it first.`,
      },
      { status: 409 },
    );
  }

  // Keep the instance-admin invariant intact. The sole remaining account may
  // delete itself, which intentionally reopens first-user bootstrap.
  const deleted = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${REGISTRATION_LOCK_ID})`);
    const [[account], [totals]] = await Promise.all([
      tx
        .select({ role: users.instanceRole })
        .from(users)
        .where(eq(users.id, sessionUser.id))
        .limit(1),
      tx.select({ count: count() }).from(users),
    ]);
    if (account?.role === "admin" && totals.count > 1) return [];

    return tx
      .delete(users)
      .where(
        and(
          eq(users.id, sessionUser.id),
          eq(users.username, normalizeUsername(parsed.data.username)),
        ),
      )
      .returning({ id: users.id });
  });

  if (deleted.length === 0) {
    return Response.json(
      {
        error:
          "Username does not match, or another administrator must be appointed before deleting this account.",
      },
      { status: 400 },
    );
  }

  return Response.json({ ok: true });
}
