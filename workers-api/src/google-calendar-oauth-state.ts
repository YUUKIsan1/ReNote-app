import {
  createIntegrationOAuthState,
  type OAuthStateOptions,
  verifyIntegrationOAuthState,
} from "./integration-oauth-state.ts";

const CONTEXT = "google-calendar-oauth-state-v1";
const INVALID = "Invalid Google Calendar OAuth state";

export async function createGoogleCalendarOAuthState(
  subject: string,
  secret: string,
  options: OAuthStateOptions = {},
): Promise<string> {
  return createIntegrationOAuthState(subject, secret, CONTEXT, INVALID, options);
}

export async function verifyGoogleCalendarOAuthState(
  state: string,
  subject: string,
  secret: string,
  options: Pick<OAuthStateOptions, "now"> = {},
): Promise<true> {
  return verifyIntegrationOAuthState(state, subject, secret, CONTEXT, INVALID, options);
}
