import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { withCustomDomains } from '../../scripts/render-routes.mjs';

const template = readFileSync('wrangler.template.jsonc', 'utf8');
const EOL = template.includes('\r\n') ? '\r\n' : '\n';

describe('withCustomDomains', () => {
  it('leaves the config unchanged with no hosts', () => {
    expect(withCustomDomains(template, [])).toBe(template);
  });

  it('adds the routes right after workers_dev, which stays on (config snapshot)', () => {
    const out = withCustomDomains(template, ['gofitnessgear.com', 'www.gofitnessgear.com']);
    const block = [
      '  "routes": [',
      '    { "pattern": "gofitnessgear.com", "custom_domain": true },',
      '    { "pattern": "www.gofitnessgear.com", "custom_domain": true }',
      '  ],',
    ];
    expect(out).toContain(['  "workers_dev": true,', ...block].join(EOL));
    expect(out.split('"workers_dev": true').length - 1).toBe(1);
    // Taking the block back out gives the template exactly: nothing else changed.
    expect(out.replace(block.join(EOL) + EOL, '')).toBe(template);
  });

  it('drops duplicate hosts', () => {
    const out = withCustomDomains(template, ['a.example.com', 'a.example.com']);
    expect(out.split('"pattern": "a.example.com"').length - 1).toBe(1);
  });

  it.each([
    'https://gofitnessgear.com',
    'gofitnessgear.com/',
    'GoFitnessGear.com',
    '*.gofitnessgear.com',
    'gofitnessgear.com:443',
    'localhost',
    '',
  ])('rejects %j', (host) => {
    expect(() => withCustomDomains(template, [host])).toThrow(/lowercase hostname only/);
  });

  it('refuses a config without the workers_dev line, or one that already has routes', () => {
    expect(() => withCustomDomains('{\n  "name": "x"\n}\n', ['a.example.com'])).toThrow();
    const routed = withCustomDomains(template, ['a.example.com']);
    expect(() => withCustomDomains(routed, ['b.example.com'])).toThrow();
  });
});
