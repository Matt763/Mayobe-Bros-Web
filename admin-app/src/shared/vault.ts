// Settings > Connections: the server's closed lists of managed names (cms-worker/src/vault.js SECRET_NAMES, PLAIN_NAMES, NEVER), copied
// here for main (the zod schemas of the route table) and the screen (the labels). test/routes.test.ts reads the server file and fails
// when they differ. The root of trust (VAULT_KEPT) is listed only to be shown as "kept on the server": no route takes those names.
export const VAULT_SECRETS = Object.freeze([
  'RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH',
] as const);
export const VAULT_PLAIN = Object.freeze(['CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM'] as const);
export const VAULT_KEPT = Object.freeze(['PEPPER', 'TOTP_KEY', 'GH_APP_ID', 'GH_APP_KEY', 'GH_INSTALLATION_ID'] as const);

export type SecretName = (typeof VAULT_SECRETS)[number];
export type PlainName = (typeof VAULT_PLAIN)[number];
export type KeptName = (typeof VAULT_KEPT)[number];
