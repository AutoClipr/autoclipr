"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { can, useAdminMe } from "./admin-context";
import { Panel, Skeleton } from "./ui";
import { adminApi, fmtDate } from "./team-api";
import { ConfirmAction } from "./team-ui";

type Factor = { id: string; friendly_name?: string; factor_type: string; status: string; created_at: string };
type Enrolling = { id: string; qr: string; secret: string };

/** Admin's own 2FA (Supabase TOTP) plus the org-wide "require 2FA" switch. */
export function SecuritySettings() {
  const me = useAdminMe();
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const [factors, setFactors] = useState<Factor[] | null>(null);
  const [level, setLevel] = useState<{ current: string | null; next: string | null }>({ current: null, next: null });
  const [enrolling, setEnrolling] = useState<Enrolling | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Factor | null>(null);
  const [require2fa, setRequire2fa] = useState(me?.require2fa ?? false);

  const load = useCallback(async () => {
    const [{ data: f }, { data: aal }] = await Promise.all([supabase.auth.mfa.listFactors(), supabase.auth.mfa.getAuthenticatorAssuranceLevel()]);
    setFactors(((f?.all ?? []) as Factor[]).filter((x) => x.status === "verified"));
    setLevel({ current: aal?.currentLevel ?? null, next: aal?.nextLevel ?? null });
  }, [supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  const verified = factors?.[0];
  const needsStepUp = !!verified && level.current !== "aal2";

  async function startEnroll() {
    setBusy("enroll");
    try {
      // Clear abandoned, unverified attempts first (Supabase rejects duplicates).
      const { data } = await supabase.auth.mfa.listFactors();
      for (const f of (data?.all ?? []) as Factor[]) if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data: en, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `AutoClipr admin ${new Date().toISOString().slice(0, 10)}` });
      if (error || !en) throw error ?? new Error("Couldn't start setup.");
      setEnrolling({ id: en.id, qr: en.totp.qr_code, secret: en.totp.secret });
      setCode("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start setup. Is MFA enabled in Supabase Auth?");
    } finally {
      setBusy(null);
    }
  }

  async function verify(factorId: string) {
    if (!/^\d{6}$/.test(code)) return toast.error("Enter the 6-digit code from your authenticator app.");
    setBusy("verify");
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
      if (error) throw error;
      toast.success("Two-factor authentication verified");
      setEnrolling(null);
      setCode("");
      await load();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That code didn't work. Try the newest one.");
    } finally {
      setBusy(null);
    }
  }

  async function remove(f: Factor) {
    setBusy("remove");
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
      if (error) throw error;
      toast.success("Authenticator removed");
      setRemoving(null);
      await load();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't remove it. Verify your code first, then try again.");
    } finally {
      setBusy(null);
    }
  }

  async function toggleRequire(next: boolean) {
    setBusy("require");
    try {
      await adminApi("/admin/team/security", { method: "PUT", body: { require2fa: next } });
      setRequire2fa(next);
      toast.success(next ? "2FA is now required for every admin" : "2FA is no longer required");
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't change the setting.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-12">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#F8FAFC]">Security</h1>
        <p className="mt-1 text-sm text-[#94A3B8]">Protect your admin account with an authenticator app.</p>
      </div>

      <Panel title="Two-factor authentication" subtitle="Google Authenticator, 1Password, Authy or any TOTP app">
        {factors === null ? <Skeleton className="h-24" /> : enrolling ? (
          <div className="grid gap-6 sm:grid-cols-[180px_1fr]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enrolling.qr} alt="QR code for your authenticator app" className="h-[180px] w-[180px] rounded-xl bg-white p-2" />
            <div className="space-y-3 text-sm">
              <p className="text-[#CBD5E1]">1. Scan the QR code with your authenticator app.</p>
              <p className="text-[#94A3B8]">Can&apos;t scan? Enter this key: <code className="break-all rounded bg-[#0F192A] px-1.5 py-0.5 font-mono text-xs text-[#F8FAFC]">{enrolling.secret}</code></p>
              <p className="text-[#CBD5E1]">2. Enter the 6-digit code it shows.</p>
              <CodeInput code={code} setCode={setCode} onSubmit={() => void verify(enrolling.id)} busy={busy === "verify"} label="Verify and turn on" />
              <button type="button" onClick={() => setEnrolling(null)} className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">Cancel</button>
            </div>
          </div>
        ) : verified ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-[#263449] bg-[#0F192A] p-4">
              <Smartphone className="h-5 w-5 text-[#54D045]" />
              <div className="flex-1">
                <p className="text-sm font-medium text-[#F8FAFC]">{verified.friendly_name ?? "Authenticator app"}</p>
                <p className="text-xs text-[#64748B]">Added {fmtDate(verified.created_at)}</p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8fe383]"><ShieldCheck className="h-4 w-4" />On</span>
              <button type="button" onClick={() => setRemoving(verified)} aria-label="Remove authenticator" className="rounded-lg p-2 text-[#94A3B8] hover:bg-[#F87171]/10 hover:text-[#F87171]"><Trash2 className="h-4 w-4" /></button>
            </div>
            {needsStepUp ? (
              <div className="rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/[0.06] p-4">
                <p className="flex items-center gap-2 text-sm font-medium text-[#FDE68A]"><AlertTriangle className="h-4 w-4" />Verify this session</p>
                <p className="mt-1 text-xs text-[#94A3B8]">Enter a code to confirm it&apos;s you on this device.</p>
                <div className="mt-3"><CodeInput code={code} setCode={setCode} onSubmit={() => void verify(verified.id)} busy={busy === "verify"} label="Verify" /></div>
              </div>
            ) : (
              <p className="flex items-center gap-2 text-xs text-[#8fe383]"><CheckCircle2 className="h-4 w-4" />This session is verified with 2FA.</p>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <p className="flex-1 text-sm text-[#94A3B8]">2FA isn&apos;t set up. You&apos;ll be asked for a code from your phone when you sign in to the admin panel.</p>
            <button type="button" onClick={() => void startEnroll()} disabled={busy === "enroll"}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52] disabled:opacity-50">
              {busy === "enroll" ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Set up 2FA
            </button>
          </div>
        )}
      </Panel>

      {can(me, "security.manage") && (
        <Panel title="Require 2FA for all admins" subtitle="Admins without a verified 2FA session can't use the admin panel or API">
          <div className="flex items-center gap-4">
            <p className="flex-1 text-sm text-[#94A3B8]">
              {level.current === "aal2" ? "You're verified, so you can turn this on safely." : "Set up and verify 2FA on your own account first, so you don't lock yourself out."}
            </p>
            <button type="button" role="switch" aria-checked={require2fa} aria-label="Require 2FA for all admins"
              disabled={busy === "require" || (!require2fa && level.current !== "aal2")} onClick={() => void toggleRequire(!require2fa)}
              className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40", require2fa ? "bg-[#54D045]" : "bg-[#263449]")}>
              <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all", require2fa ? "left-[22px]" : "left-0.5")} />
            </button>
          </div>
        </Panel>
      )}

      {removing && (
        <ConfirmAction title="Remove authenticator?" danger busy={busy === "remove"} confirm="Remove"
          text={require2fa ? "2FA is required for admins, so you'll lose admin access until you set it up again." : "Your admin account will only be protected by your password."}
          onConfirm={() => void remove(removing)} onClose={() => setRemoving(null)} />
      )}
    </div>
  );
}

function CodeInput({ code, setCode, onSubmit, busy, label }: { code: string; setCode: (v: string) => void; onSubmit: () => void; busy: boolean; label: string }) {
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="flex gap-2">
      <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" aria-label="6-digit code"
        className="h-10 w-32 rounded-lg border border-[#263449] bg-[#0F192A] px-3 text-center font-mono text-base tracking-[0.3em] text-[#F8FAFC] focus:border-[#54D045]/60 focus:outline-none" />
      <button type="submit" disabled={busy || code.length !== 6} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#0B1120] hover:bg-[#62dc52] disabled:opacity-50">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}{label}
      </button>
    </form>
  );
}
