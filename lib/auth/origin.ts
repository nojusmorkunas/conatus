// The address the server was configured with. Links that carry a secret go to
// someone else by email, so they must never be built from the request: its
// headers let anyone point the link at a site of their own.
export function configuredOrigin() {
  const url = process.env.PUBLIC_BASE_URL || process.env.AUTH_URL;
  return url ? new URL(url).origin : undefined;
}

export function getRequestOrigin(request: Request) {
  const configured = configuredOrigin();
  if (configured) return configured;
  const proto = request.headers.get("x-forwarded-proto");
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!host) return undefined;
  return `${proto ?? new URL(request.url).protocol.replace(":", "")}://${host}`;
}
