"use client";

import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";

/** A report that failed while rendering: say so and offer a reload of the same view. */
export default function ReportsError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert">
      <EmptyState
        title="The report did not load"
        description="Something failed while the report was built. Try again; the filters in the address are kept."
        action={
          <Button variant="primary" onClick={() => reset()}>
            Try again
          </Button>
        }
      />
    </div>
  );
}
