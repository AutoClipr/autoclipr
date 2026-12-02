import type { Metadata } from "next";
import { CouponManager } from "@/components/admin/coupon-manager";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Coupons" };

export default function CouponsPage() {
  return <CouponManager />;
}
