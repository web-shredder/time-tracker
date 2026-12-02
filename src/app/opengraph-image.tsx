import { DEFAULT_ALT, defaultImage, OG_SIZE, OG_TYPE } from "./_public/og";

// The preview of every page without an image of its own: the default image (src/app/_public/og.tsx).
export const alt = DEFAULT_ALT;
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default function Image() {
  return defaultImage();
}
