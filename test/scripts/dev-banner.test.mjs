import { describe, expect, it } from 'vitest';
import { formatDevBanner } from '../../tools/dev-banner.mjs';

describe('dev start banner', () => {
  it('lists operator, admin, both address forms, and the sign-in link viewer', () => {
    const text = formatDevBanner([
      { slug: 'alpha', name: 'Alpha Store', hostnames: ['alpha.localhost'] },
      { slug: 'plain', name: 'Plain Shop', hostnames: [] },
    ]);
    expect(text).toContain('http://localhost:8787/op');
    expect(text).toContain('http://platform.localhost:8787/op');
    expect(text).toContain('http://localhost:8787/app');
    expect(text).toContain('http://alpha.localhost:8787/');
    expect(text).toContain('http://alpha.localhost:8787/app');
    expect(text).toContain('http://platform.localhost:8787/s/alpha');
    expect(text).toContain('http://platform.localhost:8787/s/plain');
    expect(text).toContain('http://localhost:8787/api/dev-links');
    expect(text).not.toContain('No stores in the local database');
  });

  it('prints the seed hint when the local database is empty or missing', () => {
    for (const text of [formatDevBanner([]), formatDevBanner([], { missing: true })]) {
      expect(text).toContain('No stores in the local database');
      expect(text).toContain('npm run e2e:setup');
      expect(text).toContain('node tools/reset-local-db.mjs');
      expect(text).toContain('npm run db:seed');
    }
  });
});
