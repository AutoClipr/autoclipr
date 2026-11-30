import type { Metadata } from "next";
import { Suspense } from "react";
import { UsersDashboard } from "@/components/admin/users-dashboard";

export const metadata: Metadata = { title: "Users" };

export default function UsersPage() {
  return (
    <Suspense>
      <UsersDashboard />
    </Suspense>
  );
}
