/**
 * Words and marks the help pages do not use: filler, sales words, absolutes that are rarely
 * literally true, vague amounts, "ship" and the short form of "website". Shared by the guide test
 * and the API docs test.
 */
export const BANNED = [
  "simply", "just", "easily", "easy", "seamless", "seamlessly", "powerful", "robust", "leverage", "unlock", "streamline",
  "ensure", "dive", "ship", "shipped", "site", "sites", "always", "never", "all", "every", "guarantee", "guaranteed",
  "some", "various", "a few", "please", "successfully", "effortless", "intuitive",
];

/** The banned words a text uses, ignoring case. */
export function bannedIn(text: string): string[] {
  return BANNED.filter((word) => new RegExp(`\\b${word}\\b`, "i").test(text));
}
