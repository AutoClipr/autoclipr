import { createClient } from "@/lib/supabase/client";
import { ONBOARDING_COOKIE, ONBOARDING_META_KEY } from "@/lib/onboarding-state";

const ONBOARDING_KEY = ONBOARDING_COOKIE;

/**
 * Remember that this user has seen onboarding: locally (cookie + storage) and
 * on their account, so a new device or browser goes straight to the dashboard.
 */
export function markOnboardingComplete() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(ONBOARDING_KEY, "1");
  } catch {
    /* private mode */
  }
  document.cookie = `${ONBOARDING_KEY}=1; path=/; max-age=31536000; SameSite=Lax`;
  void (async () => {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user && !user.user_metadata?.[ONBOARDING_META_KEY]) {
      await supabase.auth.updateUser({ data: { [ONBOARDING_META_KEY]: new Date().toISOString() } });
    }
  })().catch(() => {});
}

export function isOnboardingComplete(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (localStorage.getItem(ONBOARDING_KEY) === "1") return true;
  } catch {
    /* private mode */
  }
  return document.cookie.includes(`${ONBOARDING_KEY}=1`);
}

export const TRIAL_SETUP_PATH = "/setup/platforms";
export const DASHBOARD_CHANNEL_PATH = "/channels";
export const DASHBOARD_PLATFORM_PATH = "/setup/platforms?from=dashboard";
