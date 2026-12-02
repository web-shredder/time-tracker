import type { Metadata } from "next";
import { allowPublicRequest, publicDocument } from "@/server/documents/load";
import { DocumentUnavailable, PublicDocument } from "../../_documents/PublicDocument";

// The public estimate page: no sign-in; the random token in the address is the only key. Not indexed,
// no referrer sent onward, 60 requests a minute per address. An unknown token, a draft, the
// module turned off or a workspace being deleted all show the same page.

export const metadata: Metadata = {
  title: "Estimate",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
};

export const instant = false;

export default async function PublicEstimatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!(await allowPublicRequest())) return <DocumentUnavailable />;
  const d = await publicDocument("estimate", token, true);
  if (!d) return <DocumentUnavailable />;
  return <PublicDocument d={d} />;
}
