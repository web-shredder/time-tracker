import "server-only";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { DEMO_HEADER, readDemoHeader } from "./token";

/**
 * The public demo's workspace slug when this request is for the demo (the proxy added its signed
 * header: the browser has the demo cookie and asked for a page or route of that workspace), else
 * null. Outside a request (scripts, jobs) it is null.
 */
export async function demoRequestSlug(): Promise<string | null> {
  let value: string | null;
  try {
    value = (await headers()).get(DEMO_HEADER);
  } catch (error) {
    // Next.js's own signals (prerendering, dynamic rendering) pass through; outside a request there is no demo.
    unstable_rethrow(error);
    return null;
  }
  return readDemoHeader(value);
}

/** True on a request for the public demo. */
export async function isDemoRequest(): Promise<boolean> {
  return (await demoRequestSlug()) !== null;
}

/** What a write in the demo answers. */
export const DEMO_READ_ONLY = "The demo is read-only.";
