import { brand } from "@/brand/config";
import { OG_SIZE, OG_TYPE, shareImage, WeekPicture } from "../_public/og";

// The /demo preview: the Time screen's week with a running timer (src/app/_public/og.tsx).
export const alt = `${brand.name} demo: a week of time entries on the calendar, with a timer running`;
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default function Image() {
  return shareImage({ headline: "Explore the demo", line: "Sample data. No account needed.", picture: <WeekPicture />, textWidth: 552 });
}
