"use client";

/**
 * Feature availability from Admin → Feature Management (GET /config/features).
 * One shared copy for the whole app: fetched once, refreshed when the window
 * regains focus and every minute, so admin changes show up without a reload.
 * The API enforces every flag; this only decides what to show.
 */

import { useEffect, useSyncExternalStore } from "react";
import { getAccessToken } from "@/lib/auth-token";
import { apiFetch } from "./api";

export type FeatureStatus = "standard" | "beta" | "premium" | "coming_soon";
export type PublicFeature = {
  enabled: boolean;
  status: FeatureStatus;
  credits?: { unit: "minute" | "clip"; amount: number };
  config?: { providers?: Record<UrlProvider, boolean>; languages?: string[] };
};
export type PublicFeatureConfig = { features: Record<string, PublicFeature>; upload: { maxBytes: number } };

export type UrlProvider = "youtube" | "vimeo" | "loom" | "googleDrive" | "directMp4";

/** Label shown by the URL field → provider key in the admin config. */
export const PROVIDER_BY_LABEL: Record<string, UrlProvider> = {
  YouTube: "youtube",
  Vimeo: "vimeo",
  Loom: "loom",
  "Google Drive": "googleDrive",
  "Direct MP4": "directMp4",
};

export const PROVIDER_LABEL: Record<UrlProvider, string> = {
  youtube: "YouTube",
  vimeo: "Vimeo",
  loom: "Loom",
  googleDrive: "Google Drive",
  directMp4: "Direct MP4",
};

/** Publishing platform → its feature key. */
export const PLATFORM_FEATURE: Record<string, string> = {
  youtube: "youtube_publishing",
  instagram: "instagram_publishing",
  facebook: "facebook_publishing",
  tiktok: "tiktok_publishing",
  linkedin: "linkedin_publishing",
  x: "x_publishing",
};

const REFRESH_MS = 60_000;

let current: PublicFeatureConfig | null = null;
let failed = false;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function refreshFeatures(): Promise<void> {
  if (inflight) return inflight;
  // Signed-in only: without a session there's nothing to fetch (features stay "on"; the API still enforces them).
  inflight = getAccessToken()
    .then((token) =>
      token
        ? apiFetch<PublicFeatureConfig>("/api/v1/config/features", { token, skipGlobalLoader: true })
        : { success: false as const, data: undefined },
    )
    .then((res) => {
      if (res.success && res.data) {
        current = res.data;
        failed = false;
      } else if (!current) failed = true;
    })
    .catch(() => {
      if (!current) failed = true;
    })
    .finally(() => {
      inflight = null;
      emit();
    });
  return inflight;
}

let watchers = 0;
let timer: number | null = null;
const onFocus = () => void refreshFeatures();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Shared feature config. `on(key)` is true while loading or if the config
 * couldn't be fetched (the API still refuses anything switched off), so a
 * network blip never hides working features.
 */
export function useFeatures() {
  const config = useSyncExternalStore(subscribe, () => current, () => null);
  const hadError = useSyncExternalStore(subscribe, () => failed, () => false);

  useEffect(() => {
    if (!current) void refreshFeatures();
    if (watchers++ === 0) {
      window.addEventListener("focus", onFocus);
      timer = window.setInterval(onFocus, REFRESH_MS);
    }
    return () => {
      if (--watchers === 0) {
        window.removeEventListener("focus", onFocus);
        if (timer) window.clearInterval(timer);
        timer = null;
      }
    };
  }, []);

  const on = (key: string) => (config ? config.features[key]?.enabled !== false : true);
  return {
    config,
    loading: !config && !hadError,
    on,
    feature: (key: string): PublicFeature | undefined => config?.features[key],
    refresh: refreshFeatures,
  };
}
