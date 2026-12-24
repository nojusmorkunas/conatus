import { eq } from "drizzle-orm";

import { invalid, unauthorized } from "@/lib/api/responses";
import { signIn } from "@/auth";
import { requireSessionUser } from "@/lib/auth/session";
import { revokeSessions } from "@/lib/auth/session-version";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { passwordChangeSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const sessionUser = await requireSessionUser();
  if (!sessionUser) return unauthorized();

  const parsed = passwordChangeSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return invalid(parsed.error);
  }

  const [user] = await db
    .select({ username: users.username, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, sessionUser.id))
    .limit(1);

  if (!user) return unauthorized();

  if (
    user.passwordHash !== null &&
    (!parsed.data.currentPassword ||
      !(await verifyPassword(parsed.data.currentPassword, user.passwordHash)))
  ) {
    return Response.json(
      { error: "Current password is incorrect" },
      { status: 400 },
    );
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, sessionUser.id));
    await revokeSessions(tx, sessionUser.id);
  });

  // This browser stays signed in, on a new cookie. If that fails the password
  // has still changed, and the next page asks for it.
  await signIn("credentials", {
    username: user.username,
    password: parsed.data.newPassword,
    redirect: false,
  }).catch((error) => console.error("sign-in after password change failed", error));

  return Response.json({ ok: true });
}
