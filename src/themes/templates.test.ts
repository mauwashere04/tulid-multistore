import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { THEMES } from './registry';

/**
 * Every theme's home template, rendered. Protects against an unclosed `---` frontmatter fence, which Astro prints as
 * literal text above the sections (seen above the hero in Sari, Court, Bloom and GFG).
 */
describe('home templates', () => {
  it.each(Object.keys(THEMES))('%s renders its sections and no stray frontmatter fence', async (id) => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(THEMES[id].templates.index as never, {
      slots: { default: '<section data-probe="hero">Hero</section>' },
    });
    expect(html).toContain('data-template="index"');
    expect(html).toContain('data-probe="hero"');
    expect(html).not.toMatch(/(^|>|\s)---(\s|<|$)/);
  });
});

describe('gfg hero secondary button', () => {
  const render = async (secondaryHref: string) =>
    (await AstroContainer.create()).renderToString(THEMES.gfg.sections.hero as never, {
      props: {
        model: { heading: 'Train hard.', subheading: '', image: null, buttonLabel: 'Shop', buttonHref: '/products', secondaryLabel: 'Explore Collections', secondaryHref },
      },
    });

  it('never links to /categories, which has no index page and answers 404', async () => {
    // Protects stores that saved the old default: the bare path goes to the catalog instead.
    expect(await render('/categories')).toContain('href="/products"');
    expect(await render('/categories')).not.toContain('href="/categories"');
  });

  it('leaves a real link alone', async () => {
    expect(await render('/categories/shoes')).toContain('href="/categories/shoes"');
  });
});
