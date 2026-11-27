"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { createClient } from "@/lib/supabase/client";

type Preview = { email: string; roleLabel: string; invitedByEmail: string | null; expiresAt: string };

/** Accept an admin invitation with the account you already use (email must match). */
export function AcceptInvite() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") ?? "";
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) return setError("This link is missing its invitation code.");
    void (async () => {
      const res = await apiFetch<Preview>("/api/v1/admin-invitations/preview", { method: "POST", body: JSON.stringify({ token }), skipGlobalLoader: true });
      if (res.success && res.data) setPreview(res.data);
      else setError(res.error?.message ?? "This invitation is invalid or has already been used.");
      const { data } = await createClient().auth.getUser();
      setUserEmail(data.user?.email?.toLowerCase() ?? null);
    })();
  }, [token]);

  const here = `/admin-invite?token=${encodeURIComponent(token)}`;
  const matches = !!preview && userEmail === preview.email.toLowerCase();

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const t = await getAccessToken();
      const res = await apiFetch("/api/v1/admin-invitations/accept", { method: "POST", token: t ?? undefined, body: JSON.stringify({ token }), skipGlobalLoader: true });
      if (!res.success) throw new Error(res.error?.message ?? "Couldn't accept the invitation.");
      setDone(true);
      setTimeout(() => router.push("/admin/security"), 1200);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't accept the invitation.");
    } finally {
      setBusy(false);
    }
  }

  async function switchAccount() {
    await createClient().auth.signOut();
    router.push(`/login?redirect=${encodeURIComponent(here)}`);
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0B1120] px-4 py-16">
      <div className="w-full max-w-md rounded-2xl border border-[#263449] bg-[#141F30] p-8 shadow-[0_40px_100px_-30px_rgba(0,0,0,0.9)]">
        <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#54D045]/10 text-[#54D045]"><ShieldCheck className="h-6 w-6" /></span>
        <h1 className="mt-5 text-xl font-semibold text-[#F8FAFC]">AutoClipr admin invitation</h1>

        {done ? (
          <p className="mt-4 flex items-center gap-2 text-sm text-[#8fe383]"><CheckCircle2 className="h-4 w-4" />You&apos;re in. Next, set up two-factor authentication…</p>
        ) : error && !preview ? (
          <div className="mt-4 flex gap-2 text-sm text-[#FCA5A5]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{error}</span></div>
        ) : !preview || userEmail === undefined ? (
          <p className="mt-4 flex items-center gap-2 text-sm text-[#94A3B8]"><Loader2 className="h-4 w-4 animate-spin" />Checking your invitation…</p>
        ) : (
          <>
            <p className="mt-2 text-sm text-[#94A3B8]">
              {preview.invitedByEmail ?? "An administrator"} invited <span className="text-[#F8FAFC]">{preview.email}</span> to join as{" "}
              <span className="font-semibold text-[#8fe383]">{preview.roleLabel}</span>.
            </p>
            <p className="mt-1 text-xs text-[#64748B]">Expires {new Date(preview.expiresAt).toLocaleString("en-IN")}.</p>

            {userEmail === null ? (
              <div className="mt-6 space-y-2">
                <p className="text-sm text-[#CBD5E1]">Sign in (or create an account) with {preview.email} to accept.</p>
                <Link href={`/login?redirect=${encodeURIComponent(here)}`} className="flex h-10 items-center justify-center rounded-lg bg-[#54D045] text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52]">Sign in</Link>
                <Link href={`/register?redirect=${encodeURIComponent(here)}`} className="flex h-10 items-center justify-center rounded-lg border border-[#263449] text-sm font-medium text-[#F8FAFC] hover:bg-white/[0.04]">Create an account</Link>
              </div>
            ) : !matches ? (
              <div className="mt-6 space-y-3">
                <p className="flex gap-2 text-sm text-[#FDE68A]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />You&apos;re signed in as {userEmail}. This invitation is for {preview.email}.</p>
                <button type="button" onClick={() => void switchAccount()} className="flex h-10 w-full items-center justify-center rounded-lg border border-[#263449] text-sm font-medium text-[#F8FAFC] hover:bg-white/[0.04]">Switch account</button>
              </div>
            ) : (
              <div className="mt-6 space-y-3">
                <button type="button" onClick={() => void accept()} disabled={busy}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#54D045] text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52] disabled:opacity-60">
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}Accept invitation
                </button>
                {error && <p role="alert" className="text-sm text-[#F87171]">{error}</p>}
                <p className="text-[11px] text-[#64748B]">After accepting you&apos;ll set up two-factor authentication for your admin access.</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
