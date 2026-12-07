"use client";

/**
 * Google One Tap ("Sign in to autoclipr.com with google.com") for signed-out
 * visitors on the public pages. Signs in through Supabase with the Google ID
 * token, so it creates the same session as the "Continue with Google" button.
 *
 * Needs NEXT_PUBLIC_GOOGLE_CLIENT_ID: the Google OAuth *web* client ID that is
 * also listed in Supabase → Auth → Providers → Google (Client IDs). Without it
 * this renders nothing.
 */

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";

type CredentialResponse = { credential?: string };
type GoogleId = {
  initialize: (config: Record<string, unknown>) => void;
  prompt: () => void;
  cancel: () => void;
};
type GoogleWindow = Window & { google?: { accounts?: { id?: GoogleId } } };

const SCRIPT_SRC = "https://accounts.google.com/gsi/client";
const RAW_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim();
// Only a real web client ID turns One Tap on. A missing build arg can bake in
// placeholder text such as "$(NEXT_PUBLIC_GOOGLE_CLIENT_ID)", which Google
// rejects with "OAuth client was not found".
const CLIENT_ID = RAW_CLIENT_ID?.endsWith(".apps.googleusercontent.com") ? RAW_CLIENT_ID : undefined;

function loadScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as GoogleWindow).google?.accounts?.id) return resolve();
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
    const script = existing ?? document.createElement("script");
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error("gsi load failed")), { once: true });
    if (!existing) {
      script.src = SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
  });
}

/** Raw nonce for Supabase, SHA-256 hex of it for Google (Supabase verifies the pair). */
async function makeNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const hashed = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { raw, hashed };
}

export function GoogleOneTap({ redirectTo = "/dashboard" }: { redirectTo?: string }) {
  useEffect(() => {
    if (!CLIENT_ID) return;
    let cancelled = false;
    const supabase = createClient();

    (async () => {
      // Signed in already → nothing to offer.
      const { data } = await supabase.auth.getSession();
      if (cancelled || data.session) return;

      const [{ raw, hashed }] = await Promise.all([makeNonce(), loadScript()]);
      const gid = (window as GoogleWindow).google?.accounts?.id;
      if (cancelled || !gid) return;

      gid.initialize({
        client_id: CLIENT_ID,
        nonce: hashed,
        // FedCM: the browser-native prompt Chrome now requires; works with our COOP header.
        use_fedcm_for_prompt: true,
        auto_select: false,
        cancel_on_tap_outside: true,
        itp_support: true,
        context: "signin",
        callback: async ({ credential }: CredentialResponse) => {
          if (!credential) return;
          const { error } = await supabase.auth.signInWithIdToken({ provider: "google", token: credential, nonce: raw });
          if (error) {
            console.warn("Google One Tap sign-in failed:", error.message);
            return;
          }
          // Full navigation so server components pick up the new session cookie.
          window.location.assign(redirectTo);
        },
      });
      gid.prompt();
    })().catch(() => undefined);

    return () => {
      cancelled = true;
      (window as GoogleWindow).google?.accounts?.id?.cancel();
    };
  }, [redirectTo]);

  return null;
}
