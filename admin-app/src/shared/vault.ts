// Settings > Connections: the server's closed lists of managed names (cms-worker/src/vault.js SECRET_NAMES, PLAIN_NAMES, NEVER), copied
// here for main (the zod schemas of the route table) and the screen (the labels). test/routes.test.ts reads the server file and fails
// when they differ. The root of trust (VAULT_KEPT) is listed only to be shown as "kept on the server": no route takes those names.
export const VAULT_SECRETS = Object.freeze([
  'RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN',
] as const);
export const VAULT_PLAIN = Object.freeze(['CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM', 'AI_CLAUDE_MODEL', 'AI_OPENAI_MODEL', 'AI_IMAGE_MODEL', 'AI_ACCESS'] as const);
export const VAULT_KEPT = Object.freeze(['PEPPER', 'TOTP_KEY', 'GH_APP_ID', 'GH_APP_KEY', 'GH_INSTALLATION_ID'] as const);

export type SecretName = (typeof VAULT_SECRETS)[number];
export type PlainName = (typeof VAULT_PLAIN)[number];
export type KeptName = (typeof VAULT_KEPT)[number];

// The AI tools (vault.js AI_CLAUDE_MODELS, AI_ACCESS_VALUES and the PLAIN checks; the same test keeps them equal): Claude writes
// with one of a closed list of models, the OpenAI and Gemini model names are checked only for their shape, and three answers say
// who may use the tools. The default of each comes from the server with the row (`default`), never from here.
export const AI_CLAUDE_MODELS = Object.freeze(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'] as const);
export const AI_ACCESS_VALUES = Object.freeze(['owner', 'admins', 'team'] as const);
export const AI_MODEL_SHAPE: Readonly<Partial<Record<PlainName, RegExp>>> = Object.freeze({
  AI_OPENAI_MODEL: /^[a-z0-9][a-z0-9.-]{1,60}$/,
  AI_IMAGE_MODEL: /^[a-z0-9][a-z0-9.-]{1,80}$/,
});
/** The values a plain setting may take when it is a choice, or null when it is free text. */
export function plainChoices(name: PlainName): readonly string[] | null {
  if (name === 'AI_CLAUDE_MODEL') return AI_CLAUDE_MODELS;
  if (name === 'AI_ACCESS') return AI_ACCESS_VALUES;
  return null;
}
/** Whether the server would take this value for an AI setting (the other settings are checked by the server alone: true here). */
export function plainValueOk(name: PlainName, value: string): boolean {
  const v = value.trim();
  const choices = plainChoices(name);
  if (choices) return choices.includes(v);
  const shape = AI_MODEL_SHAPE[name];
  return shape ? shape.test(v) : true;
}
