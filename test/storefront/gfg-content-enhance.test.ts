import { describe, expect, it } from 'vitest';
import { contactActions, enhanceContentHtml, faqAccordions } from '../../src/themes/gfg/contentEnhance';

// The shape the Go Fitness Gear FAQ page renders to (markdown -> HTML), trimmed.
const FAQ = [
  '<p>Quick answers about shipping.</p>',
  '<h2>Do you offer free shipping?</h2><p>Yes, over $75.</p>',
  '<h2>What is your return policy?</h2><p>30 days.</p><p>Email <a href="mailto:support@gofitnessgear.com">support@gofitnessgear.com</a> to start.</p>',
  '<h2>What payment methods do you accept?</h2><p>PayPal only.</p><p><a href="/pages/contact">Still have a question? Contact us</a></p>',
  '<h2>Product questions</h2>',
  '<h3>U-Shaped Arm Trainer</h3>',
  '<p><strong>Which muscles does it work?</strong> Mainly the chest.</p>',
  '<p><strong>Is it for beginners?</strong> Yes.</p>',
  '<h3>Counting Jump Rope</h3>',
  '<p><strong>Does it need a battery?</strong> Yes, a coin cell.</p>',
].join('');

describe('faqAccordions', () => {
  const out = faqAccordions(FAQ);

  it('makes every store and product question a closed <details> with a plain <summary>', () => {
    expect(out.match(/<details class="gfg-faq-item">/g)).toHaveLength(6);
    expect(out).not.toMatch(/<details[^>]*\bopen\b/);
    // Protects the accessibility rule: no heading tag inside a summary.
    for (const summary of out.matchAll(/<summary>([^]*?)<\/summary>/g)) expect(summary[1]).not.toMatch(/<h[1-6][\s>]/);
    expect(out).toContain('<summary>Do you offer free shipping?</summary>');
    expect(out).toContain('<summary>Which muscles does it work?</summary><div class="gfg-faq-a"><p>Mainly the chest.</p></div>');
  });

  it('groups them and puts two jump pills before the first group', () => {
    expect(out).toContain('id="faq-orders">Orders, shipping &amp; returns</h2>');
    expect(out).toContain('id="faq-products">Product questions</h2>');
    expect(out.indexOf('class="gfg-faq-jump"')).toBeLessThan(out.indexOf('id="faq-orders"'));
    expect(out.match(/class="gfg-pill"/g)).toHaveLength(2);
    expect(out).toContain('href="#faq-orders"');
    expect(out).toContain('href="#faq-products"');
  });

  it('keeps the intro, the product names, and the closing contact link outside the accordions', () => {
    expect(out.startsWith('<p>Quick answers about shipping.</p>')).toBe(true);
    expect(out).toContain('<h3 class="gfg-faq-product">U-Shaped Arm Trainer</h3>');
    const contact = out.indexOf('Still have a question? Contact us');
    expect(contact).toBeGreaterThan(out.indexOf('PayPal only.'));
    expect(out.slice(out.indexOf('PayPal only.'), contact)).toContain('</details></div>');
  });

  it('leaves a page without at least two questions untouched', () => {
    const plainPage = '<h2>About us</h2><p>We make gear.</p><h2>Why?</h2><p>Because.</p>';
    expect(faqAccordions(plainPage)).toBe(plainPage);
    expect(faqAccordions('<p>No headings.</p>')).toBe('<p>No headings.</p>');
  });
});

describe('contactActions', () => {
  const contact =
    '<p>Ask about products.</p><p><a href="mailto:support@gofitnessgear.com">support@gofitnessgear.com</a></p><p>Shop best sellers from the store home.</p>';

  it('turns a lone mailto line into an Email support button and a Shop best sellers link', () => {
    const out = contactActions(contact);
    expect(out).toContain('class="gfg-btn gfg-btn-secondary" href="mailto:support@gofitnessgear.com"');
    expect(out).toContain('>Email support</a>');
    expect(out).toContain('<a href="/products">Shop best sellers</a>');
    expect(out).not.toContain('from the store home');
  });

  it('does not touch a mailto link that sits inside a sentence', () => {
    const inline = '<p>Email <a href="mailto:a@b.co">a@b.co</a> to start a return.</p>';
    expect(contactActions(inline)).toBe(inline);
  });

  it('runs both transforms through enhanceContentHtml', () => {
    expect(enhanceContentHtml(FAQ)).toContain('gfg-faq-item');
    expect(enhanceContentHtml(contact)).toContain('gfg-contact-actions');
  });
});
