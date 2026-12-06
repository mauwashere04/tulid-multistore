import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SETUP_STEPS } from './content.ts';

const root = new URL('../../../', import.meta.url);
const sidebar = ['Home', 'Orders', 'Products', 'Categories', 'Customers', 'Theme', 'Pages', 'Shipping', 'Settings', 'Blog', 'Navigation', 'Announcement', 'Popups', 'SEO', 'Footer', 'Emails', 'Media', 'Stock', 'Users'];

function pageExists(href: string): boolean {
  const path = href.split('#')[0].split('?')[0];
  if (path === '/') return readable(new URL('src/pages/index.astro', root));
  if (!path.startsWith('/app')) return false;
  const rest = path.slice('/app'.length).replace(/\/$/, '') || '/index';
  const file = rest === '/index' ? 'src/pages/app/index.astro' : `src/pages/app${rest}.astro`;
  const index = rest === '/index' ? file : `src/pages/app${rest}/index.astro`;
  return readable(new URL(file, root)) || readable(new URL(index, root));
}

function readable(url: URL): boolean {
  try {
    readFileSync(url, 'utf8');
    return true;
  } catch {
    return false;
  }
}

describe('setup how-to links', () => {
  it('points every line at a real admin screen by its sidebar name', () => {
    expect(SETUP_STEPS).toHaveLength(11);
    for (const step of SETUP_STEPS) {
      const words = step.howTo
        .flatMap((line) => line.map((part) => (typeof part === 'string' ? part : part.label)))
        .join(' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      expect(words.length).toBeLessThanOrEqual(60);
      for (const line of step.howTo) {
        expect(line[0]).toBe('Go to ');
        const link = line.find((part) => typeof part !== 'string');
        expect(link && typeof link !== 'string' ? sidebar.includes(link.label) : false).toBe(true);
        if (link && typeof link !== 'string') expect(pageExists(link.href())).toBe(true);
      }
    }
  });
});
