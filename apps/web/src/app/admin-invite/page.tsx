import type { Metadata } from "next";
import { Suspense } from "react";
import { AcceptInvite } from "@/components/admin/accept-invite";

export const metadata: Metadata = { title: "Admin invitation", robots: { index: false, follow: false } };

export default function AdminInvitePage() {
  return (
    <Suspense>
      <AcceptInvite />
    </Suspense>
  );
}
