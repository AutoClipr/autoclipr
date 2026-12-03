"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "./api";

export type UrlProvider = "youtube" | "vimeo" | "loom" | "googleDrive" | "directMp4";

export type VideoSourcesAvailability = {
  urlImport: { enabled: boolean; providers: Record<UrlProvider, boolean> };
  localUpload: { enabled: boolean; maxBytes: number };
};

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

const REFRESH_MS = 60_000;

/**
 * Which video inputs the admin has switched on (Admin → Feature Management).
 * Refetched on window focus and every minute, so a change shows up without a
 * reload. The API enforces the same switches, so this is only for display.
 */
export function useVideoSourceAvailability() {
  const [config, setConfig] = useState<VideoSourcesAvailability | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    const res = await apiFetch<{ videoSources: VideoSourcesAvailability }>("/api/v1/config/features", { skipGlobalLoader: true });
    if (res.success && res.data) {
      setConfig(res.data.videoSources);
      setFailed(false);
    } else {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    const t = window.setInterval(refresh, REFRESH_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(t);
    };
  }, [refresh]);

  return { config, loading: !config && !failed, failed, refresh };
}
