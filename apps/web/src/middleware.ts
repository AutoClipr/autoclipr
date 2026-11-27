import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { ONBOARDING_COOKIE, ONBOARDING_META_KEY, isOnboardedUser } from "@/lib/onboarding-state";
import { NextResponse, type NextRequest } from "next/server";
import { publicOrigin } from "@/lib/public-origin";

const protectedPaths = [
  "/dashboard",
  "/analytics",
  "/upload",
  "/create",
  "/clips",
  "/subscription",
  "/activity",
  "/transactions",
  "/scheduler",
  "/dashboard/affiliate",
  "/settings",
  "/setup",
];

const REF_COOKIE = "autoclipr_ref";

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Admin routes — only check authentication here; the layout handles admin-email gating
  if (request.nextUrl.pathname.startsWith("/admin")) {
    if (!user) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("redirect", request.nextUrl.pathname + request.nextUrl.search);
      return NextResponse.redirect(url);
    }
    return supabaseResponse;
  }

  const isProtected = protectedPaths.some((p) =>
    request.nextUrl.pathname.startsWith(p)
  );

  if (isProtected && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("redirect", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }

  if (
    (request.nextUrl.pathname === "/login" ||
      request.nextUrl.pathname === "/register") &&
    user
  ) {
    const redirectParam = request.nextUrl.searchParams.get("redirect");
    if (redirectParam && redirectParam.startsWith("/")) {
      return NextResponse.redirect(new URL(redirectParam, publicOrigin(request)));
    }
    const onboardingDone =
      request.cookies.get(ONBOARDING_COOKIE)?.value === "1" || isOnboardedUser(user);
    const dest = onboardingDone ? "/dashboard" : "/setup/platforms";
    return NextResponse.redirect(new URL(dest, publicOrigin(request)));
  }

  const cookieOnboarded = request.cookies.get(ONBOARDING_COOKIE)?.value === "1";
  const accountOnboarded = isOnboardedUser(user);
  const onboardingDone = cookieOnboarded || accountOnboarded;

  // Users who finished onboarding before it was saved on the account: save it
  // once, so other devices skip the setup screen too.
  if (user && cookieOnboarded && !accountOnboarded) {
    await supabase.auth.updateUser({ data: { [ONBOARDING_META_KEY]: new Date().toISOString() } }).catch(() => null);
  }

  // Onboarding is shown once. After that, the plain setup URL (used as the
  // default after every sign-in) goes to the dashboard. Links that pass ?from=
  // (Manage platforms, OAuth returns) still open the page.
  if (user && onboardingDone && request.nextUrl.pathname === "/setup/platforms" && !request.nextUrl.searchParams.has("from")) {
    const res = NextResponse.redirect(new URL("/dashboard", publicOrigin(request)));
    supabaseResponse.cookies.getAll().forEach((c) => res.cookies.set(c));
    res.cookies.set(ONBOARDING_COOKIE, "1", { path: "/", maxAge: 31536000, sameSite: "lax" });
    return res;
  }

  // Keep the local copy in sync on a new device.
  if (user && accountOnboarded && !cookieOnboarded) {
    supabaseResponse.cookies.set(ONBOARDING_COOKIE, "1", { path: "/", maxAge: 31536000, sameSite: "lax" });
  }

  const isDashboardArea = [
    "/dashboard",
    "/analytics",
    "/upload",
    "/create",
    "/clips",
    "/subscription",
    "/activity",
    "/transactions",
    "/scheduler",
    "/dashboard/affiliate",
    "/settings",
  ].some((p) => request.nextUrl.pathname.startsWith(p));
  // A link pasted into the landing page's "Get free clips" box goes straight
  // to /create, so the onboarding gate doesn't swallow it.
  const isClipLink =
    request.nextUrl.pathname === "/create" && request.nextUrl.searchParams.has("url");
  if (user && isDashboardArea && !onboardingDone && !isClipLink) {
    return NextResponse.redirect(new URL("/setup/platforms", publicOrigin(request)));
  }

  // Capture affiliate ref code from ?ref= param — store as 90-day cookie
  const refParam = request.nextUrl.searchParams.get("ref");
  if (refParam && /^[a-z0-9_-]{4,32}$/i.test(refParam)) {
    const existing = request.cookies.get(REF_COOKIE)?.value;
    if (!existing) {
      supabaseResponse.cookies.set(REF_COOKIE, refParam, {
        path: "/",
        maxAge: 60 * 60 * 24 * 90, // 90 days
        sameSite: "lax",
        httpOnly: false, // readable by JS so the signup form can send it to the API
      });
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
