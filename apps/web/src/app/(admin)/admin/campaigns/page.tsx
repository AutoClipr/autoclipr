import type { Metadata } from "next";
import { Suspense } from "react";
import { CampaignsDashboard } from "@/components/admin/campaigns-dashboard";

export const metadata: Metadata = { title: "Campaigns" };

export default function CampaignsPage() {
  return (
    <Suspense fallback={null}>
      <CampaignsDashboard />
    </Suspense>
  );
}
