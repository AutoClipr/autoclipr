import type { Metadata } from "next";
import { SubscriptionsDashboard } from "@/components/admin/subscriptions-dashboard";

export const metadata: Metadata = { title: "Subscriptions" };

export default function SubscriptionsPage() {
  return <SubscriptionsDashboard />;
}
