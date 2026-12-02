import { brand } from "@/brand/config";
import { OG_SIZE, OG_TYPE } from "../../_public/og";
import { apiImage } from "./_image";

// The preview of /docs/api (src/app/_public/og.tsx).
export const alt = `${brand.name} API reference`;
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default function Image() {
  return apiImage(null);
}
