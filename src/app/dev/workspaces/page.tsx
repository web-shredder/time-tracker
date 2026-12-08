import { notFound } from "next/navigation";
import { WorkspacesScreen } from "../../workspaces/WorkspacesScreen";

export const metadata = { title: "Workspaces (sample)" };

/**
 * The Workspaces page with invented rows, for checking its layout without belonging to several
 * workspaces. Development only. Saving an order here is refused, which shows the error path.
 */
export default function DevWorkspacesPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <WorkspacesScreen
      email="sam@example.com"
      canCreate
      workspaces={[
        { slug: "northwind", name: "Northwind Studio", role: "owner", logoUrl: null },
        { slug: "harbor-and-pine", name: "Harbor and Pine", role: "admin", logoUrl: null },
        { slug: "a-very-long-workspace-name", name: "A workspace with a very long name that will not fit on a phone", role: "manager", logoUrl: null },
        { slug: "sample", name: "Sample data", role: "member", logoUrl: null },
      ]}
    />
  );
}
