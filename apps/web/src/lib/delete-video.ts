"use client";

import { apiFetch } from "@/lib/api";
import { getAccessToken } from "@/lib/auth-token";
import { toast } from "sonner";

export async function deleteVideoRequest(videoId: string): Promise<string | null> {
  const token = await getAccessToken();
  if (!token) return "Session expired. Please sign in again.";

  const res = await apiFetch<{ deleted: boolean; id: string }>(
    "/api/v1/videos/delete",
    {
      method: "POST",
      token,
      body: JSON.stringify({ video_id: videoId }),
    },
  );

  if (!res.success) {
    return res.error?.message ?? "Failed to delete video.";
  }

  return null;
}

/** Delete with loading + success/error toasts. Returns true when deleted. */
export async function deleteVideoWithToast(videoId: string): Promise<boolean> {
  const toastId = toast.loading("Deleting video…");

  const error = await deleteVideoRequest(videoId);
  if (error) {
    toast.error(error, { id: toastId });
    return false;
  }

  toast.success("Successfully deleted", { id: toastId });
  return true;
}

/**
 * Fire-and-forget delete that survives the page closing (fetch keepalive).
 * Used for uploads the user leaves without generating clips. The token must be
 * read beforehand: nothing async can run while the page is unloading.
 */
export function deleteVideoOnLeave(videoId: string, token: string) {
  const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";
  try {
    void fetch(`${base}/api/v1/videos/delete`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ video_id: videoId }),
    }).catch(() => {});
  } catch {
    // The server-side cleanup job removes it later.
  }
}
