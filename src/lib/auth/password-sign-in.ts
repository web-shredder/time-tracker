/**
 * Password sign-in exists only for local development and end-to-end tests, never in a
 * production build, and only when ALLOW_PASSWORD_SIGN_IN=1. Checked by the page that shows
 * the form and again by the server action behind it.
 */
export function passwordSignInAllowed(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ALLOW_PASSWORD_SIGN_IN === "1";
}
