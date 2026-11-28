import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/auth-shell";
import { ResetPasswordForm } from "@/components/auth/password-reset-forms";
import { PRIVATE_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Reset password",
  robots: PRIVATE_ROBOTS,
  // Keep the token out of Referer headers sent to other sites.
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return (
    <AuthShell>
      <Suspense fallback={<div className="h-96 w-full max-w-md animate-pulse rounded-3xl bg-white/5" />}>
        <ResetPasswordForm />
      </Suspense>
    </AuthShell>
  );
}
