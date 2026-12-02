import { OG_SIZE, OG_TYPE } from "../_public/og";
import { DOCS_ALT, docsImage } from "./_image";

// The preview of /docs (src/app/docs/_image.tsx).
export const alt = DOCS_ALT;
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default function Image() {
  return docsImage();
}
