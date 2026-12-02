import { DemoReadOnly } from "../_demo/DemoContext";

/** Settings and its pages. In the public demo every control here is disabled, with the reason on hover. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <DemoReadOnly>{children}</DemoReadOnly>;
}
