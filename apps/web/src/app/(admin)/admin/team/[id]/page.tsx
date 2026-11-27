import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminMemberDetail } from "@/components/admin/admin-member-detail";

export const metadata: Metadata = { title: "Admin details" };

export default async function AdminMemberPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <AdminMemberDetail id={id} />
    </Suspense>
  );
}
