import {
  createIntegrationOAuthState,
  type OAuthStateOptions,
  verifyIntegrationOAuthState,
} from "./integration-oauth-state.ts";

const CONTEXT = "notion-oauth-state-v1";
const INVALID = "Invalid Notion OAuth state";

export async function createNotionOAuthState(
  subject: string,
  secret: string,
  options: OAuthStateOptions = {},
): Promise<string> {
  return createIntegrationOAuthState(subject, secret, CONTEXT, INVALID, options);
}

export async function verifyNotionOAuthState(
  state: string,
  subject: string,
  secret: string,
  options: Pick<OAuthStateOptions, "now"> = {},
): Promise<true> {
  return verifyIntegrationOAuthState(state, subject, secret, CONTEXT, INVALID, options);
}
