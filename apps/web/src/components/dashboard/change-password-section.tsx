"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const MIN_LENGTH = 8;

/**
 * Change (or, for Google-only accounts, set) the sign-in password.
 * Supabase's updateUser acts on the current session, so no old password is
 * needed; a recently signed-in session is what authorises it.
 */
export function ChangePasswordSection({ hasPassword }: { hasPassword: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Arriving via the "Change password" link (#password) opens the form.
  useEffect(() => {
    const sync = () => { if (window.location.hash === "#password") setOpen(true); };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const title = hasPassword ? "Change password" : "Set a password";

  function reset() {
    setOpen(false);
    setPassword("");
    setConfirm("");
    setShow(false);
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_LENGTH) return setError(`Use at least ${MIN_LENGTH} characters.`);
    if (password !== confirm) return setError("The passwords don't match.");

    setSaving(true);
    const { error: err } = await createClient().auth.updateUser({ password });
    setSaving(false);

    if (err) {
      const msg = err.message.toLowerCase();
      if (msg.includes("different from the old")) setError("Choose a password different from your current one.");
      else if (msg.includes("reauth") || msg.includes("recent")) setError("For security, sign out and sign in again, then change your password.");
      else setError(err.message);
      return;
    }
    toast.success(hasPassword ? "Password changed" : "Password set. You can now sign in with your email and password.");
    reset();
  }

  return (
    <div id="password" className="scroll-mt-24 rounded-xl border border-[#253244] bg-[#0B1220]/40 p-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-medium text-[#F8FAFC]">{title}</p>
          <p className="text-xs text-[#94A3B8]">
            {hasPassword
              ? "Update the password you use to sign in with your email."
              : "You sign in with Google. Add a password to also sign in with your email."}
          </p>
        </div>
        {!open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-[#253244] px-3 text-xs font-medium text-[#F8FAFC] transition-colors hover:border-[#35445a] hover:bg-white/[0.04]"
          >
            {title}
          </button>
        )}
      </div>

      {open && (
        <form onSubmit={submit} className="mt-4 space-y-3 border-t border-[#253244] pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-password" className="text-xs text-[#94A3B8]">New password</Label>
              <div className="relative">
                <Input
                  id="new-password"
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-10 border-[#253244] bg-[#0B1220] pr-10"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShow((v) => !v)}
                  aria-label={show ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[#94A3B8] hover:text-[#F8FAFC]"
                >
                  {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-password" className="text-xs text-[#94A3B8]">Confirm new password</Label>
              <Input
                id="confirm-password"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="h-10 border-[#253244] bg-[#0B1220]"
              />
            </div>
          </div>
          <p className="text-xs text-[#94A3B8]">At least {MIN_LENGTH} characters.</p>
          {error && <p className="text-xs text-[#f87171]" role="alert">{error}</p>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={saving || !password || !confirm}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-xs font-semibold text-[#0a0a14] transition-colors hover:bg-[#62dc52] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {saving ? "Saving…" : "Update password"}
            </button>
            <button
              type="button"
              onClick={reset}
              disabled={saving}
              className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
