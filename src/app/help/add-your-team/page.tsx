import { GuidePage, guideMetadata } from "../guidePage";

export const generateMetadata = () => guideMetadata("add-your-team");

export default function Page() {
  return <GuidePage slug="add-your-team" />;
}
