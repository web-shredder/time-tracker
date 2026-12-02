import { brand } from "@/brand/config";
import { GUIDES } from "../help/_content/guides";
import { ListPicture, shareImage } from "../_public/og";

/** The preview of /docs and each guide: the list of guides (src/app/_public/og.tsx). */
export function docsImage() {
  return shareImage({
    headline: "Guides and API reference",
    line: "Step-by-step, with screenshots.",
    headlineSize: 76,
    picture: <ListPicture title="Guides" rows={GUIDES.slice(0, 6).map((g, i) => ({ label: g.title, current: i === 0 }))} />,
  });
}

export const DOCS_ALT = `${brand.name} docs: the list of step-by-step guides`;
