import "server-only";
import { checkImage, MAX_ICON_BYTES } from "./icons";
import type { LogoFile } from "./store";

/** Reads the "file" field of an upload form: PNG, JPEG or WebP, up to 1 MB. */
export async function readLogoUpload(formData: unknown): Promise<{ ok: true; file: LogoFile } | { ok: false; error: string }> {
  if (!(formData instanceof FormData)) return { ok: false, error: "Choose an image to upload." };
  const value = formData.get("file");
  if (!(value instanceof Blob) || value.size === 0) return { ok: false, error: "Choose an image to upload." };
  if (value.size > MAX_ICON_BYTES) return { ok: false, error: "The image is over 1 MB. Choose a smaller file." };
  const bytes = new Uint8Array(await value.arrayBuffer());
  const check = checkImage(bytes, ["png", "jpeg", "webp"]);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true, file: { bytes, contentType: check.contentType, ext: check.ext } };
}
