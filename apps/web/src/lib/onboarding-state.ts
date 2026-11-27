/**
 * "Has this user seen onboarding?" — shared by middleware, server pages and
 * client code. Stored on the Supabase account (user_metadata) so it follows the
 * user to every device; the cookie is a fast local copy.
 */
export const ONBOARDING_COOKIE = "autoclipr_onboarding_complete";
export const ONBOARDING_META_KEY = "onboarding_seen_at";

type MaybeUser = { user_metadata?: Record<string, unknown> | null } | null | undefined;

export function isOnboardedUser(user: MaybeUser): boolean {
  return !!user?.user_metadata?.[ONBOARDING_META_KEY];
}
