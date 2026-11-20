import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import EmailWordingForm from './EmailWordingForm.astro';
import { EMAIL_KINDS, EMAIL_SPECS, EMPTY_WORDING, WORDING_FIELDS, type EmailKind, type WordingErrors, type WordingValues } from './wording';

/** One email's editor on Admin → Emails, rendered for real (the page's script is not run: this is the no-JavaScript baseline). */

const render = async (kind: EmailKind, values: Partial<WordingValues> = {}, errors: WordingErrors = {}) =>
  (await AstroContainer.create()).renderToString(EmailWordingForm as never, {
    props: { spec: EMAIL_SPECS[kind], values: { ...EMPTY_WORDING, ...values }, errors, storeName: 'Acme', action: '/app/api/emails' },
  });

describe('<EmailWordingForm>', () => {
  it.each(EMAIL_KINDS)('%s: posts to the Emails API with its kind, and Save comes before every reset', async (kind) => {
    const html = await render(kind);
    expect(html).toContain('method="POST"');
    expect(html).toContain('action="/app/api/emails"');
    expect(html).toContain(`name="kind" value="${kind}"`);
    expect(html).toContain(`id="${kind}"`);
    // Enter in a field submits the first submit button: a hidden Save, never a reset.
    const firstSubmit = html.indexOf('type="submit"');
    expect(html.slice(firstSubmit, firstSubmit + 120)).toContain('sr-only');
    expect(html.indexOf('>Save</button>')).toBeLessThan(html.indexOf('name="_reset"'));
  });

  it.each(EMAIL_KINDS)('%s: has the five parts, a reset for each, and its own tags', async (kind) => {
    const spec = EMAIL_SPECS[kind];
    const html = await render(kind);
    for (const name of ['subject', 'heading', 'intro', 'button_label', 'footer_note']) expect(html, name).toContain(`name="${name}"`);
    // The intro and the note are multi-line; the others are one line.
    expect(html).toMatch(/<textarea[^>]*name="intro"/);
    expect(html).toMatch(/<textarea[^>]*name="footer_note"/);
    expect(html).toMatch(/<input[^>]*name="subject"/);
    for (const field of WORDING_FIELDS) expect(html, field).toMatch(new RegExp(`name="_reset"[^>]*value="${field}"|value="${field}"[^>]*name="_reset"`));
    expect(html.match(/Reset to default/g)).toHaveLength(5);
    for (const tag of spec.tags) {
      expect(html, tag.name).toContain(`data-tag="{{${tag.name}}}"`);
    }
  });

  it('shows the built-in text as the placeholder, so an empty field is visibly "use the default"', async () => {
    const html = await render('order_confirmation');
    expect(html).toContain('placeholder="Your {{store_name}} order #{{order_number}}"');
    expect(html).toContain('placeholder="Thanks for your order"');
  });

  it('shows what is saved, and a preview of it with sample values', async () => {
    const html = await render('order_confirmation', { subject: 'Thanks {{customer_name}}!', heading: 'Hello there', footerNote: 'Line 1\nLine 2' });
    expect(html).toContain('value="Thanks {{customer_name}}!"');
    expect(html).toContain('>Line 1\nLine 2</textarea>');
    // The preview: the store's subject with the sample name, the store's heading, the built-in text for the rest.
    expect(html).toContain('data-preview="subject"');
    expect(html).toContain('Thanks Alex Rivera!');
    expect(html).toContain('Hello there');
    expect(html).toContain('View your order');
    expect(html).toContain('Acme');
  });

  it('previews the built-in text with sample values when nothing is saved', async () => {
    const html = await render('order_shipped');
    expect(html).toContain('Your Acme order #1042 has shipped');
    expect(html).toContain('Your order is on its way');
    expect(html).toContain('Track your package');
  });

  it('shows an error under its field, marks the field invalid, and keeps what was typed', async () => {
    const message = 'Subject can be up to 150 characters. This is 160.';
    const html = await render('order_shipped', { subject: 'x'.repeat(160) }, { subject: message });
    expect(html).toContain(message);
    expect(html).toMatch(/<input[^>]*name="subject"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*name="subject"/);
    expect(html).toContain('x'.repeat(160));
    expect(html).toContain('border-red-400');
  });

  it('counts characters against each limit', async () => {
    const html = await render('order_shipped', { heading: 'Hello' });
    expect(html).toContain('5/100');
    expect(html).toContain('0/150');
  });

  it('cannot be made to inject markup by what is saved', async () => {
    const html = await render('order_confirmation', {
      subject: '"><script>alert(1)</script>',
      intro: '</textarea><script>alert(2)</script>',
    });
    // A "<script>" inside a quoted attribute value is inert; what matters is that the quote is escaped
    // (so the value cannot close) and that the textarea cannot be closed from inside.
    expect(html).toContain('value="&quot;>');
    expect(html).not.toContain('value=""><script>');
    expect(html).not.toContain('</textarea><script>');
    expect(html).toContain('&lt;/textarea&gt;&lt;script&gt;alert(2)');
  });
});
