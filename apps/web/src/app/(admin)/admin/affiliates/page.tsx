import type { Metadata } from "next";
import { AffiliatesDashboard } from "@/components/admin/affiliates-dashboard";

export const metadata: Metadata = { title: "Affiliates" };

export default function AffiliatesAdminPage() {
  return <AffiliatesDashboard />;
}
