import { brand } from "@/brand/config";
import { OG_SIZE, OG_TYPE } from "../../../_public/og";
import { apiImage } from "../_image";

// The preview of each API reference page, with the page's title drawn in (src/app/_public/og.tsx).
export const alt = `A page of the ${brand.name} API reference`;
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return apiImage(slug);
}
