import { describe, expect, it } from 'vitest';
import {
  DESCRIPTION_INPUT_LIMIT,
  DESCRIPTION_LIMIT,
  IMAGE_ALT_MAX,
  categoryImageWarnings,
  categoryTileImageKey,
  descriptionMetaText,
  descriptionPlainText,
  effectiveAlt,
  parseCategoryContent,
  safeLinkHref,
  sanitizeDescription,
} from './content';

const clean = (input: string) => sanitizeDescription(input).html;

/** Every tag in cleaned output is one of the seven allowed, an <a> carries only href, rel and target, and no stray "<" is left. */
const ALLOWED = new Set(['p', 'br', 'strong', 'em', 'a', 'ul', 'li']);
function expectOnlyAllowedMarkup(html: string): void {
  for (const match of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/gi)) {
    const [, slash, name, attrs] = match;
    expect(ALLOWED.has(name.toLowerCase()), `tag <${name}> in ${html}`).toBe(true);
    if (slash) continue;
    if (name === 'a') expect(attrs, html).toMatch(/^ href="[^"<>]*" rel="noopener noreferrer"( target="_blank")?$/);
    else expect(attrs, html).toBe('');
  }
  expect(html.replace(/<\/?(?:p|br|strong|em|a|ul|li)\b[^>]*>/g, ''), html).not.toContain('<');
}

describe('sanitizeDescription: what is kept', () => {
  it('keeps paragraphs, bold and italic', () => {
    expect(clean('<p>Hello <strong>world</strong></p>')).toBe('<p>Hello <strong>world</strong></p>');
    expect(clean('<p><em>soft</em> and <strong>loud</strong></p>')).toBe('<p><em>soft</em> and <strong>loud</strong></p>');
  });

  it('writes b and i as strong and em', () => {
    expect(clean('<b>x</b><i>y</i>')).toBe('<p><strong>x</strong><em>y</em></p>');
    expect(clean('<b><i>both</i></b>')).toBe('<p><strong><em>both</em></strong></p>');
  });

  it('keeps bullet lists, and writes an ordered list as bullets', () => {
    expect(clean('<ul><li>One</li><li>Two <b>bold</b></li></ul>')).toBe('<ul><li>One</li><li>Two <strong>bold</strong></li></ul>');
    expect(clean('<ol><li>a</li><li>b</li></ol>')).toBe('<ul><li>a</li><li>b</li></ul>');
  });

  it('keeps a same-site link and an http(s) link, adding rel and (for another site) target', () => {
    expect(clean('<a href="/sale" onclick="x()">Sale</a>')).toBe('<p><a href="/sale" rel="noopener noreferrer">Sale</a></p>');
    expect(clean('<a href="https://example.com/a?b=1&amp;c=2">x</a>')).toBe(
      '<p><a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer" target="_blank">x</a></p>',
    );
    expect(clean('<a href="http://example.com/">x</a>')).toContain('target="_blank"');
  });

  it('wraps bare text in a paragraph, and splits paragraphs on a blank line', () => {
    expect(clean('Hello world')).toBe('<p>Hello world</p>');
    expect(clean('Line one\n\nLine two')).toBe('<p>Line one</p><p>Line two</p>');
    expect(clean('a\nb')).toBe('<p>a b</p>');
  });

  it('keeps a line break, and reads two in a row as a new paragraph', () => {
    expect(clean('one<br>two')).toBe('<p>one<br>two</p>');
    expect(clean('one<br><br>two')).toBe('<p>one</p><p>two</p>');
  });

  it('closes what was left open, and drops empty blocks', () => {
    expect(clean('<p>x <b>y')).toBe('<p>x <strong>y</strong></p>');
    expect(clean('<p></p><p>   </p><p><b> </b></p>')).toBe('');
    expect(clean('')).toBe('');
  });

  it('turns other block elements into paragraphs and unwraps unknown ones, keeping their text', () => {
    expect(clean('<h2>Title</h2><p>Body</p>')).toBe('<p>Title</p><p>Body</p>');
    expect(clean('<div><span>hi</span></div>')).toBe('<p>hi</p>');
    expect(clean('<img src=x onerror=alert(1)>hello')).toBe('<p>hello</p>');
  });

  it('shows text as text: entities are decoded once, then escaped again', () => {
    expect(clean('<p>Fish &amp; chips &lt;3</p>')).toBe('<p>Fish &amp; chips &lt;3</p>');
    expect(clean('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    expect(clean('&#60;script&#62;alert(1)&#60;/script&#62;')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    expect(clean('a < b and c > d')).toBe('<p>a &lt; b and c &gt; d</p>');
  });

  it('is stable: cleaning clean output changes nothing', () => {
    for (const input of [
      '<p>Hello <strong>world</strong> and <em>you</em></p>',
      '<ul><li>One</li><li>Two</li></ul><p>After</p>',
      '<p>See <a href="https://example.com/a?b=1&c=2">this</a> or <a href="/sale">that</a></p>',
      'one<br>two',
      'Fish &amp; chips <3',
    ]) {
      const once = clean(input);
      expect(clean(once), input).toBe(once);
    }
  });
});

describe('sanitizeDescription: what is removed', () => {
  it('drops scripts, styles, iframes, objects, embeds and svg together with their content', () => {
    expect(clean('<p>a</p><script>alert(1)</script><p>b</p>')).toBe('<p>a</p><p>b</p>');
    expect(clean('<style>p{color:red}</style>x')).toBe('<p>x</p>');
    expect(clean('<iframe src="https://evil.example"></iframe>')).toBe('');
    expect(clean('<object data="x">fallback text</object>')).toBe('');
    expect(clean('<embed src="x">after')).toBe('<p>after</p>');
    expect(clean('<svg onload=alert(1)><circle/></svg>')).toBe('');
  });

  it('drops an element that is never closed, and everything after it', () => {
    expect(clean('<p>keep</p><script>alert(1)')).toBe('<p>keep</p>');
    expect(clean('<p>keep</p><iframe src=x>never closed <b>bold</b>')).toBe('<p>keep</p>');
  });

  it('strips on* handlers and every other attribute', () => {
    expect(clean('<p onclick="alert(1)" style="x" class="y" id="z">Hi</p>')).toBe('<p>Hi</p>');
    expect(clean('<a href="https://ok.example/" onclick="alert(1)" target="_self" style="x">ok</a>')).toBe(
      '<p><a href="https://ok.example/" rel="noopener noreferrer" target="_blank">ok</a></p>',
    );
    expect(clean('<b onmouseover=alert(1)>x</b>')).not.toMatch(/onmouseover/);
  });

  it('keeps the text of a link whose address is not allowed, and drops the link', () => {
    for (const href of [
      'javascript:alert(1)',
      ' javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      '&#106;avascript:alert(1)',
      '&#x6A;avascript:alert(1)',
      'java&#9;script:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      '//evil.example/x',
      '/\\evil.example',
      'mailto:a@b.example',
      'ftp://x.example/',
      'relative/path',
      '#top',
      '',
    ]) {
      expect(clean(`<a href="${href}">click</a>`), href).toBe('<p>click</p>');
    }
    expect(clean('<a>no address</a>')).toBe('<p>no address</p>');
  });

  it('shows a tag that never ends as text, not as markup', () => {
    const html = clean('<img src="x" onerror="alert(1)"');
    expect(html).toContain('&lt;img');
    expect(html).not.toMatch(/<img/);
  });

  it('removes comments and CDATA', () => {
    expect(clean('a<!-- <script>x</script> -->b')).toBe('<p>ab</p>');
    expect(clean('<!--[if IE]><script>alert(1)</script><![endif]-->x')).toBe('<p>x</p>');
  });

  it('only ever produces the whitelist, whatever it is given', () => {
    const payloads = [
      '<script>alert(1)</script>',
      '<SCRIPT SRC=//evil.example/x.js></SCRIPT>',
      '<img src=x onerror=alert(1)>',
      '<img src="x" onerror="alert(1)"',
      '<svg/onload=alert(1)>',
      '<svg><script>alert(1)</script></svg>',
      '<iframe src="javascript:alert(1)"></iframe>',
      '<iframe srcdoc="<script>alert(1)</script>">',
      '<object data="x"></object><embed src="x">',
      '<style>@import "x";</style><p style="background:url(javascript:alert(1))">x</p>',
      '<a href="javascript:alert(1)">x</a>',
      '<a href="data:text/html,<script>alert(1)</script>">x</a>',
      '<a href=\'x" onmouseover="alert(1)\'>x</a>',
      '<a href="https://ok.example/"onclick="alert(1)">x</a>',
      '<<script>script>alert(1)<</script>/script>',
      '<scr<script>ipt>alert(1)</scr</script>ipt>',
      '<p/onclick=alert(1)>x</p>',
      '<form action="https://evil.example"><input name=a><button>go</button></form>',
      '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
      '<template><script>alert(1)</script></template>',
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
      '<!--[if IE]><script>alert(1)</script><![endif]-->',
      '<![CDATA[<script>alert(1)</script>]]>',
      '&lt;script&gt;alert(1)&lt;/script&gt;',
      '<textarea><script>alert(1)</script></textarea>',
      '<video><source onerror="alert(1)"></video>',
      '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
      '<base href="https://evil.example/">',
      '<body onload=alert(1)>x',
      '\u0000<script>alert(1)</script>',
      '<ul><li><ul><li>deep</li></ul></li></ul>',
      '<li>stray</li></ul></ul><p>x</p></p></b></i></a>',
    ];
    for (const payload of payloads) expectOnlyAllowedMarkup(clean(payload));
  });

  it('reads a hostile, quote-heavy input in bounded time and still returns clean output', () => {
    const html = clean('<a "'.repeat(2500));
    expectOnlyAllowedMarkup(html);
    const long = clean(`<p>${'x'.repeat(DESCRIPTION_INPUT_LIMIT * 3)}</p>`);
    expect(long.length).toBeLessThanOrEqual(DESCRIPTION_INPUT_LIMIT + 20);
  });
});

describe('plain text for search', () => {
  it('is one line of plain text, with blocks and list items joined by a space', () => {
    expect(descriptionPlainText('<p>Hand <strong>made</strong> mugs</p><ul><li>One</li><li>Two</li></ul>')).toBe('Hand made mugs One Two');
    expect(descriptionPlainText('<p>a</p><script>x</script>')).toBe('a');
    expect(descriptionPlainText('')).toBe('');
  });

  it('gives a meta description of at most 160 characters, with no markup', () => {
    const text = descriptionMetaText(`<p>${'word '.repeat(60)}</p><p><strong>more</strong></p>`);
    expect(text.length).toBeLessThanOrEqual(160);
    expect(text.startsWith('word word')).toBe(true);
    expect(text).not.toContain('<');
    expect(descriptionMetaText('<p>Short &amp; sweet</p>')).toBe('Short & sweet');
    expect(descriptionMetaText('')).toBe('');
  });
});

describe('safeLinkHref', () => {
  it('accepts a same-site path and an http(s) URL, and nothing else', () => {
    expect(safeLinkHref(' /sale ')).toBe('/sale');
    expect(safeLinkHref('https://example.com/x')).toBe('https://example.com/x');
    for (const bad of ['', 'javascript:alert(1)', '//x.example', 'mailto:a@b.example', 'a b']) expect(safeLinkHref(bad), bad).toBeNull();
  });
});

describe('alt text', () => {
  it('defaults to the category name', () => {
    expect(effectiveAlt('', 'Mugs')).toBe('Mugs');
    expect(effectiveAlt(null, 'Mugs')).toBe('Mugs');
    expect(effectiveAlt('   ', 'Mugs')).toBe('Mugs');
    expect(effectiveAlt('A blue  mug\non a shelf', 'Mugs')).toBe('A blue mug on a shelf');
  });
});

describe('tile picture', () => {
  it("is the category's own image when set, else the first product's image (today's behaviour), else none", () => {
    expect(categoryTileImageKey({ image_key: 'media/cat.png' }, 'media/first.png')).toBe('media/cat.png');
    expect(categoryTileImageKey({ image_key: null }, 'media/first.png')).toBe('media/first.png');
    expect(categoryTileImageKey({ image_key: '' }, 'media/first.png')).toBe('media/first.png');
    expect(categoryTileImageKey({}, 'media/first.png')).toBe('media/first.png');
    expect(categoryTileImageKey({ image_key: 'media/cat.png' }, null)).toBe('media/cat.png');
    expect(categoryTileImageKey({}, null)).toBeNull();
    expect(categoryTileImageKey({ image_key: undefined }, undefined)).toBeNull();
  });
});

describe('image warnings', () => {
  it('warn under 600 pixels wide, never block, and say nothing when the size is unknown', () => {
    expect(categoryImageWarnings({ width: 599, height: 900 })).toHaveLength(1);
    expect(categoryImageWarnings({ width: 599, height: 900 })[0]).toContain('599');
    expect(categoryImageWarnings({ width: 600, height: 100 })).toEqual([]);
    expect(categoryImageWarnings({ width: 1600, height: 600 })).toEqual([]);
    expect(categoryImageWarnings({ width: null, height: null })).toEqual([]);
    expect(categoryImageWarnings(null)).toEqual([]);
  });
});

describe('parseCategoryContent', () => {
  it('accepts nothing at all: every field is optional', () => {
    const result = parseCategoryContent({});
    expect(result).toMatchObject({ ok: true, value: { imageKey: '', imageAlt: '', description: '', showBanner: false } });
  });

  it('reads and cleans every field', () => {
    const result = parseCategoryContent({
      image: ' media/abc.png ',
      alt: '  A blue   mug ',
      description: '<p onclick="x">Hi <script>bad()</script><b>there</b></p>',
      showBanner: 'on',
    });
    expect(result).toEqual({
      ok: true,
      value: { imageKey: 'media/abc.png', imageAlt: 'A blue mug', description: '<p>Hi <strong>there</strong></p>', showBanner: true },
      values: { image: 'media/abc.png', alt: 'A blue mug', description: '<p>Hi <strong>there</strong></p>', banner: true },
    });
  });

  it('reads the banner switch from a checkbox value', () => {
    expect(parseCategoryContent({ showBanner: 'on' })).toMatchObject({ value: { showBanner: true } });
    expect(parseCategoryContent({ showBanner: '1' })).toMatchObject({ value: { showBanner: true } });
    expect(parseCategoryContent({ showBanner: true })).toMatchObject({ value: { showBanner: true } });
    expect(parseCategoryContent({ showBanner: null })).toMatchObject({ value: { showBanner: false } });
    expect(parseCategoryContent({ showBanner: 'off' })).toMatchObject({ value: { showBanner: false } });
  });

  it(`allows alt text up to ${IMAGE_ALT_MAX} characters and refuses one more`, () => {
    expect(parseCategoryContent({ alt: 'a'.repeat(IMAGE_ALT_MAX) }).ok).toBe(true);
    const result = parseCategoryContent({ alt: 'a'.repeat(IMAGE_ALT_MAX + 1) });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.imageAlt).toContain('125');
      expect(result.values.alt).toHaveLength(IMAGE_ALT_MAX + 1);
    }
  });

  it(`allows a description of ${DESCRIPTION_LIMIT} characters once cleaned and refuses one more`, () => {
    // <p></p> is 7 characters of markup around the text.
    const fits = parseCategoryContent({ description: `<p>${'x'.repeat(DESCRIPTION_LIMIT - 7)}</p>` });
    expect(fits.ok).toBe(true);
    const over = parseCategoryContent({ description: `<p>${'x'.repeat(DESCRIPTION_LIMIT - 6)}</p>` });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.errors.description).toContain('2000');
  });

  it('counts the cleaned text, not the markup that is thrown away', () => {
    const noise = '<script>alert(1)</script>'.repeat(200);
    expect(noise.length).toBeGreaterThan(DESCRIPTION_LIMIT);
    expect(parseCategoryContent({ description: `${noise}<p>kept</p>` })).toMatchObject({ ok: true, value: { description: '<p>kept</p>' } });
  });

  it('refuses an input too large to read', () => {
    const result = parseCategoryContent({ description: 'x'.repeat(DESCRIPTION_INPUT_LIMIT + 1) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.description).toBeTruthy();
  });

  it('refuses an image key that is not shaped like a media key, and keeps what was typed', () => {
    for (const image of ['../etc/passwd', 'media/../x.png', 'a b', '<script>', 'x'.repeat(300)]) {
      const result = parseCategoryContent({ image, alt: 'kept', description: '<p>kept</p>' });
      expect(result.ok, image).toBe(false);
      if (!result.ok) {
        expect(result.errors.image).toMatch(/media library/);
        expect(result.values).toMatchObject({ alt: 'kept', description: '<p>kept</p>' });
      }
    }
  });

  it('reports every problem at once', () => {
    const result = parseCategoryContent({ image: '../x', alt: 'a'.repeat(200), description: 'x'.repeat(DESCRIPTION_INPUT_LIMIT + 5) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors).sort()).toEqual(['description', 'image', 'imageAlt']);
  });
});
