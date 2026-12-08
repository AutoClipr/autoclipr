import { Suspense } from "react";
import { AutoReplyView } from "@/components/auto-reply/auto-reply-view";

export const metadata = { title: "Instagram Auto-Reply" };

/** Comment-to-DM automations for a connected Instagram professional account. */
export default function InstagramAutoReplyPage() {
  return (
    <Suspense>
      <AutoReplyView />
    </Suspense>
  );
}
