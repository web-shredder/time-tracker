"use client";

// Receipt files in the browser: a large photo is redrawn at most 2400px on its longest edge as a
// JPEG before upload, the file goes to the one-time signed upload URL the server made for the
// expense, and the server then checks and links it. Opening a receipt asks for a 5-minute link.

import { createBrowserSupabase } from "@/lib/supabase/browser";
import { attachReceiptAction, receiptUploadAction, receiptUrlAction } from "@/server/invoicing/actions";
import { MAX_RECEIPT_BYTES, RECEIPT_ACCEPT, scaledSize, shouldDownscale } from "./expenseMath";

type Result = { ok: true } | { ok: false; error: string };

const TYPES = RECEIPT_ACCEPT.split(",");
const TYPE_ERROR = "Attach a photo (PNG, JPEG, WebP or GIF) or a PDF.";
const SIZE_ERROR = "The receipt is over 10 MB. Choose a smaller file.";

/** Checks the file before anything is saved: its type and its size after any downscale. */
export function receiptProblem(file: File): string | null {
  if (!TYPES.includes(file.type)) return TYPE_ERROR;
  if (file.size > MAX_RECEIPT_BYTES && !shouldDownscale(file.type, file.size)) return SIZE_ERROR;
  return null;
}

async function downscale(file: File): Promise<File> {
  if (!shouldDownscale(file.type, file.size) || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const size = scaledSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    // A transparent PNG turns black as a JPEG without a ground.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]*$/, "") || "receipt";
    return new File([blob], `${name}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** Uploads a receipt and links it to the expense, replacing any earlier one. */
export async function uploadReceipt(slug: string, expenseId: string, original: File): Promise<Result> {
  const problem = receiptProblem(original);
  if (problem) return { ok: false, error: problem };
  const file = await downscale(original);
  if (file.size > MAX_RECEIPT_BYTES) return { ok: false, error: SIZE_ERROR };
  try {
    const target = await receiptUploadAction(slug, expenseId, { type: file.type, size: file.size });
    if (!target.ok) return target;
    const { error } = await createBrowserSupabase().storage.from("receipts").uploadToSignedUrl(target.path, target.token, file, { contentType: file.type });
    if (error) return { ok: false, error: "The receipt did not upload. Try again." };
    return await attachReceiptAction(slug, expenseId, target.path, file.name);
  } catch {
    return { ok: false, error: "Could not reach the server. Try again." };
  }
}

/**
 * Opens the receipt in a new tab. The tab opens during the click, so the browser allows it, and
 * goes to the signed link once the server returns it.
 */
export async function openReceipt(slug: string, expenseId: string): Promise<Result> {
  const tab = window.open("", "_blank");
  try {
    const r = await receiptUrlAction(slug, expenseId);
    if (!r.ok) {
      tab?.close();
      return r;
    }
    if (tab) {
      tab.opener = null;
      tab.location.href = r.url;
    } else {
      window.location.href = r.url;
    }
    return { ok: true };
  } catch {
    tab?.close();
    return { ok: false, error: "Could not reach the server. Try again." };
  }
}
