/**
 * "When did this user first see onboarding?" — shared by middleware, server
 * pages and client code. Stored on the Supabase account (user_metadata) so it
 * follows the user to every device; the cookie is a fast local copy holding the
 * same moment in epoch ms ("1" = an older cookie, treated as long ago).
 */
export const ONBOARDING_COOKIE = "autoclipr_onboarding_complete";
export const ONBOARDING_META_KEY = "onboarding_seen_at";

/**
 * The setup screen stays open for this long after it is first shown, so a
 * brand-new user isn't bounced away by a reload, an OAuth round trip or the
 * data refresh that saving the flag triggers. After that, sign-ins skip it.
 */
export const ONBOARDING_GRACE_MS = 30 * 60_000;

type MaybeUser = { user_metadata?: Record<string, unknown> | null } | null | undefined;

function fromCookie(value: string | undefined | null): number | null {
  if (!value) return null;
  if (value === "1") return 0;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function fromAccount(user: MaybeUser): number | null {
  const raw = user?.user_metadata?.[ONBOARDING_META_KEY];
  if (!raw) return null;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : 0;
}

/** Earliest known moment the user saw onboarding, or null if never. */
export function onboardingSeenAt(cookieValue: string | undefined | null, user: MaybeUser): number | null {
  const a = fromCookie(cookieValue);
  const b = fromAccount(user);
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/** Seen at all: the dashboard is unlocked. */
export function hasSeenOnboarding(cookieValue: string | undefined | null, user: MaybeUser): boolean {
  return onboardingSeenAt(cookieValue, user) !== null;
}

/** Seen long enough ago that the setup screen should be skipped. */
export function shouldSkipOnboarding(cookieValue: string | undefined | null, user: MaybeUser, now = Date.now()): boolean {
  const t = onboardingSeenAt(cookieValue, user);
  return t !== null && now - t > ONBOARDING_GRACE_MS;
}

export const isOnboardedUser = (user: MaybeUser) => fromAccount(user) !== null;
export const accountSeenAt = fromAccount;
export const cookieSeenAt = fromCookie;
