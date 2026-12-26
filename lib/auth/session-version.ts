import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Session } from "next-auth";

import { db } from "@/lib/db";
import { apiTokens, deviceLoginCodes, pushSubscriptions, users } from "@/lib/db/schema";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// A JWT session is trusted by signature alone, so a cookie can outlive the user
// row it names (e.g. after a database reset) or the password it was issued for.
// Returns the user only while the session is still good.
export async function sessionUserId(session: Session | null) {
  if (!session) return null;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, session.user.id), eq(users.sessionVersion, session.version)))
    .limit(1);
  return user?.id ?? null;
}

// Signs the account out of every browser and app. API tokens made in settings
// stay: they are not tied to the password, and they are listed there to revoke.
export async function revokeSessions(tx: Transaction, userId: string) {
  await tx
    .update(users)
    .set({ sessionVersion: sql`${users.sessionVersion} + 1` })
    .where(eq(users.id, userId));
  await tx.delete(deviceLoginCodes).where(eq(deviceLoginCodes.userId, userId));
  const devices = await tx
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), eq(apiTokens.isDevice, true)))
    .returning({ id: apiTokens.id });
  await tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.tokenId, devices.map(({ id }) => id)));
}
