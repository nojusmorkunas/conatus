import { eq } from "drizzle-orm";
import { headers } from "next/headers";

import { auth } from "@/auth";
import { hashToken } from "@/lib/auth/api-token";
import { sessionUserId } from "@/lib/auth/session-version";
import { db } from "@/lib/db";
import { apiTokens, users } from "@/lib/db/schema";

export type AuthenticatedActor = {
  id: string;
  tokenId: string | null;
  projectIds: string[] | null;
  scopes: string[];
  authType: "session" | "token";
};

export async function requireSessionUser() {
  const id = await sessionUserId(await auth());
  return id ? { id, projectIds: null } : null;
}

export async function requireApiActor(
  requiredScope?: string,
): Promise<AuthenticatedActor | null> {
  const sessionUser = await requireSessionUser();
  if (sessionUser) {
    return {
      id: sessionUser.id,
      tokenId: null,
      projectIds: null,
      scopes: ["*"],
      authType: "session",
    };
  }

  const authorization = (await headers()).get("authorization");
  const match = authorization?.match(
    /^Bearer ((?:tdc|tdm)_[A-Za-z0-9_-]{32})$/,
  );
  if (!match) return null;

  const [result] = await db
    .select({
      id: users.id,
      tokenId: apiTokens.id,
      scopes: apiTokens.scopes,
      projectIds: apiTokens.projectIds,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(eq(apiTokens.tokenHash, hashToken(match[1])))
    .limit(1);

  if (!result) return null;
  if (result.revokedAt || (result.expiresAt && result.expiresAt <= new Date())) {
    return null;
  }
  if (
    requiredScope &&
    !result.scopes.includes("*") &&
    !result.scopes.includes(requiredScope)
  ) {
    return null;
  }

  void db
    .update(apiTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiTokens.id, result.tokenId))
    .catch(() => undefined);

  return {
    id: result.id,
    tokenId: result.tokenId,
    projectIds: result.projectIds ?? null,
    scopes: result.scopes,
    authType: "token",
  };
}

export async function requireUser(requiredScope = "legacy:full") {
  const actor = await requireApiActor(requiredScope);
  return actor ? { id: actor.id, projectIds: actor.projectIds, tokenId: actor.tokenId } : null;
}
