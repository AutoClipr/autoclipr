import type { Metadata } from "next";
import { CouponWizard } from "@/components/admin/coupon-wizard";

export const metadata: Metadata = { title: "Create coupon" };

export default function NewCouponPage() {
  return <CouponWizard />;
}
