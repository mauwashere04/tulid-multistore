/**
 * Turns two kinds of merchant-written page content into the layouts the Go Fitness Gear design calls for, at render time,
 * from the page's own HTML. Nothing is stored: the page keeps its plain headings and paragraphs, so editing it in the admin
 * and every other theme are unaffected.
 *
 *  - FAQ: a run of `<h2>Question?</h2>` sections becomes native <details>/<summary> accordions (closed, independent, no
 *    heading tag inside <summary>), grouped under "Orders, shipping & returns" and, when the page has a "Product questions"
 *    section of `<h3>Product</h3>` + `<p><strong>Question?</strong> Answer</p>`, under that heading. Two jump pills sit above.
 *  - Contact: a paragraph that is only a mailto link becomes an "Email support" button next to a "Shop best sellers" link.
 *
 * Content that does not look like either is returned unchanged. The input is the already-sanitised page HTML, and the
 * pieces are only moved around, never re-written, so nothing here can introduce markup the page did not already have.
 */

const H2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/gi;
const H3 = /<h3\b[^>]*>([\s\S]*?)<\/h3>/gi;
const TRAILING_LINK = /(<p>\s*<a\b[^>]*>[^<]*<\/a>\s*<\/p>\s*)$/i;
const PRODUCT_QUESTION = /<p>\s*<strong>([\s\S]*?)<\/strong>\s*([\s\S]*?)<\/p>/gi;
const MAILTO_PARAGRAPH = /<p>\s*<a\b[^>]*href="(mailto:[^"]+)"[^>]*>[^<]*<\/a>\s*<\/p>/i;
const SHOP_LINE = /<p>\s*Shop best sellers from the store home\.?\s*<\/p>/i;

export const FAQ_ORDERS_ID = 'faq-orders';
export const FAQ_PRODUCTS_ID = 'faq-products';

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** No heading tag may sit inside a <summary>. */
const noHeadings = (html: string) => html.replace(/<\/?h[1-6]\b[^>]*>/gi, '').trim();

const details = (questionHtml: string, answerHtml: string) =>
  `<details class="gfg-faq-item"><summary>${noHeadings(questionHtml)}</summary><div class="gfg-faq-a">${answerHtml}</div></details>`;

function productGroups(body: string): string {
  const heads = [...body.matchAll(H3)];
  const toDetails = (chunk: string) =>
    chunk.replace(PRODUCT_QUESTION, (_all, question: string, answer: string) => details(question, `<p>${answer.trim()}</p>`));
  if (heads.length === 0) return `<div class="gfg-faq-list">${toDetails(body)}</div>`;
  let out = toDetails(body.slice(0, heads[0]!.index));
  heads.forEach((head, i) => {
    const start = head.index! + head[0].length;
    const end = i + 1 < heads.length ? heads[i + 1]!.index! : body.length;
    out += `<h3 class="gfg-faq-product">${noHeadings(head[1]!)}</h3><div class="gfg-faq-list">${toDetails(body.slice(start, end))}</div>`;
  });
  return out;
}

export function faqAccordions(html: string): string {
  const heads = [...html.matchAll(H2)];
  const questions = heads.filter((head) => plain(head[1]!).endsWith('?'));
  if (questions.length < 2) return html;

  let out = html.slice(0, heads[0]!.index);
  let ordersOpen = false;
  let hasOrders = false;
  let hasProducts = false;
  let tail = '';
  const closeOrders = () => {
    if (ordersOpen) out += `</div>${tail}`;
    ordersOpen = false;
    tail = '';
  };

  heads.forEach((head, i) => {
    const start = head.index! + head[0].length;
    const end = i + 1 < heads.length ? heads[i + 1]!.index! : html.length;
    const title = plain(head[1]!);
    let body = html.slice(start, end);

    if (title.endsWith('?')) {
      if (!ordersOpen) {
        out += `<h2 class="gfg-faq-h" id="${FAQ_ORDERS_ID}">Orders, shipping &amp; returns</h2><div class="gfg-faq-list">`;
        ordersOpen = true;
        hasOrders = true;
      }
      // A closing "Still have a question? Contact us" link belongs under the list, not inside the last answer.
      const trailing = body.match(TRAILING_LINK);
      if (trailing) {
        tail += trailing[1];
        body = body.slice(0, body.length - trailing[1]!.length);
      }
      out += details(head[1]!, body.trim());
      return;
    }

    closeOrders();
    if (/^product questions$/i.test(title)) {
      hasProducts = true;
      out += `<h2 class="gfg-faq-h" id="${FAQ_PRODUCTS_ID}">Product questions</h2>${productGroups(body)}`;
      return;
    }
    out += html.slice(head.index!, end);
  });
  closeOrders();

  const pills = [
    hasOrders && `<a class="gfg-pill" href="#${FAQ_ORDERS_ID}">Orders, shipping &amp; returns</a>`,
    hasProducts && `<a class="gfg-pill" href="#${FAQ_PRODUCTS_ID}">Product questions</a>`,
  ].filter(Boolean);
  const jump = pills.length > 0 ? `<nav class="gfg-faq-jump" aria-label="FAQ sections">${pills.join('')}</nav>` : '';
  const firstHeading = out.indexOf('<h2 class="gfg-faq-h"');
  return firstHeading === -1 ? out : out.slice(0, firstHeading) + jump + out.slice(firstHeading);
}

export function contactActions(html: string): string {
  const found = html.match(MAILTO_PARAGRAPH);
  if (!found) return html;
  const href = found[1]!;
  const address = href.replace(/^mailto:/i, '').split('?')[0]!;
  const actions =
    `<p class="gfg-contact-actions">` +
    `<a class="gfg-btn gfg-btn-secondary" href="${href}" aria-label="Email support at ${address}">Email support</a>` +
    `<a href="/products">Shop best sellers</a>` +
    `<span class="gfg-contact-addr">${address}</span></p>`;
  return html.replace(MAILTO_PARAGRAPH, actions).replace(SHOP_LINE, '');
}

export function enhanceContentHtml(html: string): string {
  return contactActions(faqAccordions(html));
}

/** Pages with their own GFG layout, picked by the saved page slug. Any other page (or no slug): null. */
export type GfgPageKind = 'about' | 'contact' | 'policy';
const POLICY_SLUGS = new Set(['refunds-returns', 'privacy-policy', 'shipping-policy', 'faq']);

export function gfgPage(pageSlug: string | undefined): { slug: string; kind: GfgPageKind | null } {
  const slug = (pageSlug ?? '').toLowerCase();
  const kind: GfgPageKind | null =
    slug === 'about-us' ? 'about' : slug === 'contact' ? 'contact' : POLICY_SLUGS.has(slug) ? 'policy' : null;
  return { slug, kind };
}

/** The first support address the page links to (mailto), if any. */
export function pageEmail(html: string): string | null {
  const found = html.match(/href="mailto:([^"?]+)/i);
  return found ? found[1]! : null;
}

/** A paragraph that only repeats the reply time the Contact hero already states. */
const REPLY_LINE = /<p>\s*(?:we\s+)?usually\s+repl(?:y|ies)\s+within\s+(?:1|one)\s+business\s+day\.?\s*<\/p>/i;

/**
 * The Contact page's own text minus what the Contact layout already shows (the lone email line, "Shop best sellers",
 * and a "usually replies within 1 business day" line that the hero subline already carries).
 */
export function contactExtraHtml(html: string): string {
  const rest = html.replace(MAILTO_PARAGRAPH, '').replace(SHOP_LINE, '').replace(REPLY_LINE, '');
  return plain(rest) ? rest : '';
}

export interface PolicySection {
  id: string;
  title: string;
  html: string;
}

/**
 * Splits a policy page at its `<h2>` headings into numbered sections, each heading with an id (an existing id is kept,
 * so the FAQ jump pills still land). The text is not changed, only grouped.
 */
export function policySections(html: string): { intro: string; sections: PolicySection[] } {
  const heads = [...html.matchAll(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/gi)];
  if (heads.length === 0) return { intro: html, sections: [] };
  const used = new Set<string>();
  const sections = heads.map((head, i) => {
    const end = i + 1 < heads.length ? heads[i + 1]!.index! : html.length;
    const title = plain(head[2]!);
    const existing = head[1]!.match(/\bid="([^"]+)"/i)?.[1];
    let id =
      existing ??
      `sec-${title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')}`;
    while (used.has(id)) id += '-2';
    used.add(id);
    const attrs = existing ? head[1]! : `${head[1]!} id="${id}"`;
    const body = html.slice(head.index! + head[0].length, end);
    return { id, title, html: `<h2${attrs}>${head[2]!}</h2>${body}` };
  });
  return { intro: html.slice(0, heads[0]!.index), sections };
}
