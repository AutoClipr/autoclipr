"use client";

/**
 * Loads the chat assistant and the sign-in popup after first paint, so their
 * JavaScript (chat UI, auth form, Supabase client) doesn't compete with the
 * page's own content. They load when the browser is idle or on the visitor's
 * first interaction, whichever comes first. Until then, "Sign in" links simply
 * open the full /login page, which works the same.
 */

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";

const AssistantWidget = dynamic(() => import("@/components/assistant/assistant-widget").then((m) => m.AssistantWidget), { ssr: false });
const GoogleOneTap = dynamic(() => import("@/components/auth/google-one-tap").then((m) => m.GoogleOneTap), { ssr: false });
const AuthModal = dynamic(() => import("@/components/auth/auth-modal").then((m) => m.AuthModal), { ssr: false });

export function DeferredWidgets() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      setReady(true);
    };
    const events = ["pointerdown", "keydown", "touchstart", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, go, { once: true, passive: true }));
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    const useIdle = typeof w.requestIdleCallback === "function";
    const idle = useIdle ? w.requestIdleCallback!(go, { timeout: 2500 }) : window.setTimeout(go, 1500);
    return () => {
      events.forEach((e) => window.removeEventListener(e, go));
      if (useIdle) w.cancelIdleCallback?.(idle);
      else window.clearTimeout(idle);
    };
  }, []);

  if (!ready) return null;
  return (
    <>
      <AssistantWidget />
      <AuthModal />
      {/* Signed-out visitors only; no-op without NEXT_PUBLIC_GOOGLE_CLIENT_ID. */}
      <GoogleOneTap />
    </>
  );
}
