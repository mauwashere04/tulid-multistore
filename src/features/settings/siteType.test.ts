import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { siteTypeSwitchResult } from './siteType';

describe('site type switch', () => {
  it('returns 400 for a bad target and 501 for business without writing site_type', () => {
    expect(siteTypeSwitchResult('nope')).toEqual({
      ok: false,
      status: 400,
      error: 'targetType must be store or business.',
    });
    const guarded = siteTypeSwitchResult('business');
    expect(guarded.status).toBe(501);
    expect(guarded).toMatchObject({ ok: false, code: 'BUSINESS_ADMIN_NOT_READY' });
    const route = readFileSync(new URL('../../pages/app/api/site-type.ts', import.meta.url), 'utf8');
    expect(route).not.toMatch(/UPDATE/i);
    expect(route).not.toMatch(/site_type/);
  });
});
