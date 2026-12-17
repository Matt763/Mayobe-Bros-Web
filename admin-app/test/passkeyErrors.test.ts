import { describe, it, expect } from 'vitest';
import { serverErrorText, SERVER_TEXT } from '../src/renderer/lib/serverErrors';

describe('passkey and security-alert refusals', () => {
  it('notice_unavailable has the agreed plain sentence', () => {
    const t = serverErrorText({ ok: false, status: 503, error: 'notice_unavailable' } as never);
    expect(t).toBe('The security alert could not be sent, so nothing was changed. Try again later.');
  });
  it('every sentence follows the wording rules', () => {
    for (const t of Object.values(SERVER_TEXT)) expect(t).not.toMatch(/Sorry|Please|!|\bcodes?\b/i);
  });
});
