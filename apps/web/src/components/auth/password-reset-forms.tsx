"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, CheckCircle2, Eye, EyeOff, Loader2, Mail, ShieldCheck } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { createClient } from "@/lib/supabase/client";
import { getPasswordValidationRules, validateEmail, validatePassword } from "@/lib/auth-validation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LogoIcon } from "@/components/ui/logo-icon";
import { cn } from "@/lib/utils";

const FIELD =
  "h-12 rounded-xl border-white/10 bg-black/30 px-4 text-[15px] text-white placeholder:text-white/30 transition-colors focus-visible:border-emerald-400/60 focus-visible:bg-black/40 focus-visible:ring-0 focus-visible:ring-offset-0";
const PRIMARY = "h-12 w-full rounded-full bg-white text-[15px] font-semibold text-black hover:bg-white/90";
const RESEND_COOLDOWN_S = 60;

function Card({ children, embedded, showLogo = true }: { children: React.ReactNode; embedded?: boolean; showLogo?: boolean }) {
  if (embedded) {
    return (
      <div className="w-full">
        {showLogo && <div className="mb-5 flex justify-center"><LogoIcon size={40} className="rounded-xl shadow-lg shadow-emerald-500/30" /></div>}
        {children}
      </div>
    );
  }
  return (
    <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.03] p-6 shadow-2xl shadow-black/40 backdrop-blur sm:p-8">
      <div className="mb-6 flex justify-center">
        <LogoIcon size={44} className="rounded-xl shadow-lg shadow-emerald-500/30" />
      </div>
      {children}
    </div>
  );
}

function BackToLogin({ onBack }: { onBack?: () => void }) {
  if (onBack) {
    return (
      <button type="button" onClick={onBack} className="mx-auto mt-6 flex items-center justify-center gap-1.5 text-sm text-white/55 hover:text-white">
        <ArrowLeft className="h-4 w-4" /> Back to login
      </button>
    );
  }
  return (
    <Link href="/login" className="mt-6 flex items-center justify-center gap-1.5 text-sm text-white/55 hover:text-white">
      <ArrowLeft className="h-4 w-4" /> Back to login
    </Link>
  );
}

/* ─────────────────────────── Forgot password ─────────────────────────── */

/**
 * `embedded`: render inside another card (the login card / sign-in popup)
 * and go back with `onBack` instead of navigating to /login.
 */
export function ForgotPasswordForm({ embedded, showLogo, onBack, initialEmail = "" }: {
  embedded?: boolean; showLogo?: boolean; onBack?: () => void; initialEmail?: string;
} = {}) {
  const [email, setEmail] = useState(initialEmail);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function send(address: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch("/api/v1/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email: address }),
        skipGlobalLoader: true,
      });
      if (!res.success) {
        setError(res.error?.code === "HTTP_429" ? "Too many requests. Please wait a few minutes and try again." : "Something went wrong. Please try again.");
        return false;
      }
      setSentTo(address);
      setCooldown(RESEND_COOLDOWN_S);
      return true;
    } catch {
      setError("Couldn't reach AutoClipr. Check your connection and try again.");
      return false;
    } finally {
      setLoading(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = validateEmail(email);
    if (invalid) return setError(invalid);
    await send(email.trim());
  }

  if (sentTo) {
    return (
      <Card embedded={embedded} showLogo={showLogo}>
        <div className="text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-300"><Mail className="h-6 w-6" /></span>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-white">Check your email</h1>
          <p className="mt-2 text-sm text-white/60">We&apos;ve sent password reset instructions if an account exists for this email address.</p>
          <p className="mt-4 truncate rounded-xl border border-white/10 bg-black/30 px-4 py-2.5 text-sm font-medium text-white">{sentTo}</p>
          <p className="mt-3 text-xs text-white/40">The link expires in 15 minutes. Check your spam folder if you don&apos;t see it.</p>
        </div>
        {error && <p role="alert" className="mt-4 text-center text-sm text-red-400">{error}</p>}
        <Button type="button" variant="outline" disabled={loading || cooldown > 0} onClick={() => void send(sentTo)}
          className="mt-6 h-12 w-full rounded-full border-white/15 bg-transparent text-white hover:bg-white/5">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : cooldown > 0 ? `Resend email in ${cooldown}s` : "Resend email"}
        </Button>
        <button type="button" onClick={() => { setSentTo(null); setError(null); }} className="mt-3 w-full text-center text-xs text-white/45 hover:text-white/70">
          Use a different email
        </button>
        <BackToLogin onBack={onBack} />
      </Card>
    );
  }

  return (
    <Card embedded={embedded} showLogo={showLogo}>
      <div className="text-center">
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Forgot your password?</h1>
        <p className="mt-2 text-sm text-white/60">No worries. Enter your email address and we&apos;ll send you a link to reset your password.</p>
      </div>
      <form onSubmit={(e) => void onSubmit(e)} noValidate className="mt-6 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="reset-email">Email</Label>
          <Input id="reset-email" type="email" autoComplete="email" autoFocus value={email}
            onChange={(e) => { setEmail(e.target.value); setError(null); }}
            placeholder="you@example.com" aria-invalid={!!error} aria-describedby={error ? "reset-email-error" : undefined} className={FIELD} />
          {error && <p id="reset-email-error" role="alert" className="text-sm text-red-400">{error}</p>}
        </div>
        <Button type="submit" disabled={loading} className={PRIMARY}>
          {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Sending…</> : "Send reset link"}
        </Button>
      </form>
      <BackToLogin onBack={onBack} />
    </Card>
  );
}

/* ─────────────────────────── Reset password ─────────────────────────── */

function strength(pw: string): { score: number; label: string; color: string } {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (!pw) return { score: 0, label: "", color: "bg-white/10" };
  if (score <= 2) return { score, label: "Weak", color: "bg-red-500" };
  if (score === 3) return { score, label: "Fair", color: "bg-amber-400" };
  if (score === 4) return { score, label: "Good", color: "bg-emerald-400" };
  return { score, label: "Strong", color: "bg-emerald-500" };
}

function PasswordField({ id, label, value, onChange, show, onToggle, describedBy, invalid, autoFocus }: {
  id: string; label: string; value: string; onChange: (v: string) => void; show: boolean; onToggle: () => void;
  describedBy?: string; invalid?: boolean; autoFocus?: boolean;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input id={id} type={show ? "text" : "password"} autoComplete="new-password" autoFocus={autoFocus} value={value}
          onChange={(e) => onChange(e.target.value)} placeholder="••••••••" aria-invalid={invalid} aria-describedby={describedBy}
          className={cn(FIELD, "pr-12")} />
        <button type="button" onClick={onToggle} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}
          className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-white/45 hover:bg-white/5 hover:text-white">
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

type ResetState = "checking" | "invalid" | "form" | "done";

export function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [state, setState] = useState<ResetState>(token ? "checking" : "invalid");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!token) return;
    void (async () => {
      try {
        const res = await apiFetch<{ valid: boolean }>("/api/v1/auth/reset-password/check", {
          method: "POST", body: JSON.stringify({ token }), skipGlobalLoader: true,
        });
        setState(res.success && res.data?.valid === false ? "invalid" : "form");
      } catch {
        // Can't verify right now (offline/API down): show the form; the reset call validates again.
        setState("form");
      }
    })();
  }, [token]);

  const rules = getPasswordValidationRules(password, confirm);
  const meter = strength(password);
  const policy = validatePassword(password);
  const mismatch = confirm.length > 0 && password !== confirm;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (!policy.valid) return setError(`Password must include: ${policy.errors.join(", ").toLowerCase()}.`);
    if (password !== confirm) return setError("Passwords don't match.");
    setLoading(true);
    try {
      const res = await apiFetch("/api/v1/auth/reset-password", {
        method: "POST", body: JSON.stringify({ token, password }), skipGlobalLoader: true,
      });
      if (!res.success) {
        const msg = res.error?.message ?? "";
        if (/invalid or has expired/i.test(msg)) return setState("invalid");
        return setError(res.error?.code === "HTTP_429" ? "Too many attempts. Please wait a few minutes." : msg || "Couldn't reset your password. Please try again.");
      }
      // Every session was ended on the server; clear this browser's copy too.
      await createClient().auth.signOut({ scope: "local" }).catch(() => {});
      setState("done");
    } catch {
      setError("Couldn't reach AutoClipr. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  if (state === "checking") {
    return (
      <Card>
        <p className="flex items-center justify-center gap-2 py-8 text-sm text-white/60"><Loader2 className="h-4 w-4 animate-spin" /> Checking your reset link…</p>
      </Card>
    );
  }

  if (state === "invalid") {
    return (
      <Card>
        <div className="text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-300"><AlertTriangle className="h-6 w-6" /></span>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-white">This link has expired</h1>
          <p className="mt-2 text-sm text-white/60">Reset links work once and expire after 15 minutes. Request a new one to continue.</p>
        </div>
        <Button asChild className={cn(PRIMARY, "mt-6")}><Link href="/forgot-password">Request a new link</Link></Button>
        <BackToLogin />
      </Card>
    );
  }

  if (state === "done") {
    return (
      <Card>
        <div className="text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-300"><CheckCircle2 className="h-6 w-6" /></span>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-white">Password updated successfully</h1>
          <p className="mt-2 text-sm text-white/60">Your password has been changed. You can now sign in using your new password.</p>
        </div>
        <Button asChild className={cn(PRIMARY, "mt-6")}><Link href="/login">Go to login</Link></Button>
      </Card>
    );
  }

  return (
    <Card>
      <div className="text-center">
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Create a new password</h1>
        <p className="mt-2 text-sm text-white/60">Choose a strong password to secure your AutoClipr account.</p>
      </div>
      <form onSubmit={(e) => void onSubmit(e)} noValidate className="mt-6 space-y-4">
        <PasswordField id="new-password" label="New password" value={password} onChange={(v) => { setPassword(v); setError(null); }}
          show={show} onToggle={() => setShow((s) => !s)} describedBy="password-rules" invalid={touched && !policy.valid} autoFocus />

        {password && (
          <div aria-live="polite">
            <div className="flex gap-1.5" aria-hidden>
              {[1, 2, 3, 4, 5].map((i) => <span key={i} className={cn("h-1.5 flex-1 rounded-full", i <= meter.score ? meter.color : "bg-white/10")} />)}
            </div>
            <p className="mt-1.5 text-xs text-white/55">Strength: <span className="font-medium text-white">{meter.label}</span></p>
          </div>
        )}

        <PasswordField id="confirm-password" label="Confirm password" value={confirm} onChange={(v) => { setConfirm(v); setError(null); }}
          show={show} onToggle={() => setShow((s) => !s)} describedBy="password-rules" invalid={mismatch} />

        <ul id="password-rules" className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          {rules.map((r) => (
            <li key={r.label} className={cn("flex items-center gap-1.5", r.ok ? "text-emerald-400" : touched ? "text-red-400" : "text-white/45")}>
              {r.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <span className="flex h-3.5 w-3.5 items-center justify-center">○</span>}
              {r.label}
            </li>
          ))}
        </ul>

        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

        <Button type="submit" disabled={loading} className={PRIMARY}>
          {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Updating…</> : <><ShieldCheck className="h-4 w-4" /> Reset password</>}
        </Button>
      </form>
      <BackToLogin />
    </Card>
  );
}
