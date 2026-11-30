"use client";

import { useEffect } from "react";
import { getAccessToken } from "@/lib/auth-token";

const API = `${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080"}/api/v1`;
const INTERVAL_MS = 60_000;
const COUNTRY_SENT_KEY = "autoclipr_country_sent";

/** Visitor's country (ISO-2) once per browser session; null if already sent or unknown. */
async function countryOnce(): Promise<string | null> {
  try {
    if (sessionStorage.getItem(COUNTRY_SENT_KEY)) return null;
    const iso2 = (c: unknown) => (typeof c === "string" && /^[A-Z]{2}$/.test(c) ? c : null);
    const data = await fetch("/api/geo")
      .then((r) => r.json())
      .catch(() => null);
    const fromServer = data?.countryName !== "Unknown" ? iso2(data?.country) : null;
    if (fromServer) return fromServer;
    // The server couldn't tell (localhost, proxy hides the client IP, or the
    // geo service rate-limited it). Ask from the browser, which has the real IP.
    const direct = await fetch("https://api.country.is/", { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    return iso2(direct?.country);
  } catch {
    return null;
  }
}

/**
 * Marks the user as online for the admin "online now" figure, and on the
 * first ping of a session reports their country (IP-based, approximate) so
 * the admin user list can show it.
 *
 * Reads the token per ping rather than taking one as a prop. The token used to
 * be captured server-side when the shell rendered and reused forever, so once
 * that access token expired — an hour later — every ping 401'd, once a minute,
 * for as long as the tab stayed open. getAccessToken refreshes the session
 * when needed.
 */
export function Heartbeat() {
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;

    async function ping() {
      if (stopped) return;

      // Signed out, or the refresh failed: nothing useful to report.
      const token = await getAccessToken();
      if (!token || stopped) return;

      try {
        // The first ping of a session also carries the country (saved once per account).
        const country = await countryOnce();
        const res = await fetch(`${API}/users/me/heartbeat`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, ...(country ? { "Content-Type": "application/json" } : {}) },
          ...(country ? { body: JSON.stringify({ country }) } : {}),
        });

        // Mark the country as sent only once the API accepted it, so a failed
        // ping (API not yet deployed, offline) retries on the next tick.
        if (country && res.ok) {
          try {
            sessionStorage.setItem(COUNTRY_SENT_KEY, "1");
          } catch {
            /* storage blocked: harmless, the API ignores repeats */
          }
        }

        // A rejection with a token this fresh means the session is genuinely
        // gone. Stop rather than retrying every minute until the tab closes.
        if (res.status === 401 || res.status === 403) {
          stopped = true;
          if (timer) window.clearInterval(timer);
        }
      } catch {
        // Offline or the API is down — the next tick tries again.
      }
    }

    void ping();
    timer = window.setInterval(ping, INTERVAL_MS);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  return null;
}
