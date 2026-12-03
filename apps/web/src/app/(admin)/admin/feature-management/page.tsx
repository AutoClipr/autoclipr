import type { Metadata } from "next";
import { FeatureManagementDashboard } from "@/components/admin/feature-management-dashboard";

export const metadata: Metadata = { title: "Feature Management" };

export default function FeatureManagementPage() {
  return <FeatureManagementDashboard />;
}
