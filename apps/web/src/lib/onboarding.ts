import { createClient } from "@/lib/supabase/client";
import { ONBOARDING_COOKIE, ONBOARDING_META_KEY } from "@/lib/onboarding-state";

function readCookie(): string | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${ONBOARDING_COOKIE}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Record the first time this user saw onboarding: locally (cookie) and on the
 * account, so other devices skip the setup screen. Keeps the original moment
 * if it was already recorded.
 */
export function markOnboardingComplete() {
  if (typeof window === "undefined") return;
  const existing = readCookie();
  const seenAt = existing && existing !== "1" && Number(existing) > 0 ? Number(existing) : existing === "1" ? 0 : Date.now();
  if (!existing) document.cookie = `${ONBOARDING_COOKIE}=${seenAt}; path=/; max-age=31536000; SameSite=Lax`;
  void (async () => {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user && !user.user_metadata?.[ONBOARDING_META_KEY]) {
      await supabase.auth.updateUser({ data: { [ONBOARDING_META_KEY]: new Date(seenAt || Date.now()).toISOString() } });
    }
  })().catch(() => {});
}

export function isOnboardingComplete(): boolean {
  if (typeof window === "undefined") return false;
  return readCookie() !== null;
}

export const TRIAL_SETUP_PATH = "/setup/platforms";
export const DASHBOARD_CHANNEL_PATH = "/channels";
export const DASHBOARD_PLATFORM_PATH = "/setup/platforms?from=dashboard";
