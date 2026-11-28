import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "@/components/auth/password-reset-forms";
import { PRIVATE_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = { title: "Forgot password", robots: PRIVATE_ROBOTS };

export default function ForgotPasswordPage() {
  return (
    <AuthShell>
      <Suspense fallback={<div className="h-96 w-full max-w-md animate-pulse rounded-3xl bg-white/5" />}>
        <ForgotPasswordForm />
      </Suspense>
    </AuthShell>
  );
}
