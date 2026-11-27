/**
 * Origin the browser should be sent back to.
 *
 * Behind the cluster ingress, a Next.js standalone server builds `request.url`
 * from its own bind address (the pod hostname), not from the public Host header.
 * Redirects built from `request.url` therefore point at the pod. Prefer the
 * configured public app URL, and fall back to the request origin for local dev.
 */
export function publicOrigin(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return new URL(request.url).origin;
}
