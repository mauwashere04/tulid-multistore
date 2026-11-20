import { describe, expect, it } from 'vitest';
import { MAX_EXCERPT, MAX_TITLE, parsePostForm, parsePublishedAt, toDbTime, toInputTime } from './validation';
import { blogPostingJsonLd, formatPostDate, isoDate, postHeaderHtml } from './view';

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

describe('parsePostForm', () => {
  it('reads a complete form', () => {
    const parsed = parsePostForm(
      form({ title: '  Hello  ', slug: ' hello ', excerpt: ' Short. ', cover_image_key: 'uploads/c.png', published_at: '2026-03-05T14:30', published: 'on' }),
    );
    expect(parsed).toEqual({
      data: {
        title: 'Hello',
        slug: 'hello',
        excerpt: 'Short.',
        coverImageKey: 'uploads/c.png',
        publishedAt: '2026-03-05 14:30:00',
        status: 'published',
      },
    });
  });

  it('an unticked Published box is a draft, and an empty date is no date', () => {
    const parsed = parsePostForm(form({ title: 'T' }));
    expect(parsed).toEqual({ data: expect.objectContaining({ status: 'draft', publishedAt: null, excerpt: '', coverImageKey: '' }) });
  });

  it('refuses what cannot be saved, with a message', () => {
    expect(parsePostForm(form({ title: '   ' }))).toEqual({ error: 'Title is required.' });
    expect(parsePostForm(form({ title: 'x'.repeat(MAX_TITLE + 1) }))).toEqual({ error: `Title must be ${MAX_TITLE} characters or fewer.` });
    expect(parsePostForm(form({ title: 'T', slug: '!!!' }))).toEqual({ error: 'The slug needs at least one letter or number.' });
    expect(parsePostForm(form({ title: 'T', excerpt: 'x'.repeat(MAX_EXCERPT + 1) }))).toEqual({
      error: `The excerpt must be ${MAX_EXCERPT} characters or fewer.`,
    });
    expect(parsePostForm(form({ title: 'T', published_at: 'tomorrow' }))).toEqual({ error: 'The publish date is not a valid date and time.' });
  });
});

describe('publish dates', () => {
  it('reads the datetime-local form, the stored form and a bare date, as UTC', () => {
    expect(parsePublishedAt('2026-03-05T14:30')).toBe('2026-03-05 14:30:00');
    expect(parsePublishedAt('2026-03-05 14:30:45')).toBe('2026-03-05 14:30:45');
    expect(parsePublishedAt('2026-03-05')).toBe('2026-03-05 00:00:00');
    expect(parsePublishedAt('')).toBeNull();
    expect(parsePublishedAt('  ')).toBeNull();
  });

  it('refuses dates that do not exist', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-03-05T25:00', '2026-03-05T12:61', '1969-12-31', 'x', '2026/03/05', '05-03-2026']) {
      expect(parsePublishedAt(bad), bad).toBe('invalid');
    }
    expect(parsePublishedAt('2028-02-29')).toBe('2028-02-29 00:00:00'); // a real leap day
    expect(parsePublishedAt('2027-02-29')).toBe('invalid');
  });

  it('round-trips through the form box and formats for readers', () => {
    expect(toInputTime('2026-03-05 14:30:00')).toBe('2026-03-05T14:30');
    expect(toInputTime(null)).toBe('');
    expect(toDbTime(new Date('2026-03-05T14:30:09Z'))).toBe('2026-03-05 14:30:09');
    expect(formatPostDate('2026-03-05 14:30:00')).toBe('March 5, 2026');
    expect(isoDate('2026-03-05 14:30:00')).toBe('2026-03-05T14:30:00.000Z');
    expect(formatPostDate(null)).toBe('');
    expect(isoDate('garbage')).toBe('');
  });

  it('stored dates compare as text the way they compare as time', () => {
    expect(toDbTime(new Date('2026-06-01T09:00:00Z')) < toDbTime(new Date('2026-06-15T12:00:00Z'))).toBe(true);
    expect(toDbTime(new Date('2026-12-31T23:59:59Z')) < toDbTime(new Date('2027-01-01T00:00:00Z'))).toBe(true);
  });
});

describe('post markup built from author text', () => {
  it('escapes the cover address and alt text, and shows the date', () => {
    const html = postHeaderHtml({
      date: '2026-03-05 14:30:00',
      coverSrc: '/images/a"><script>alert(1)</script>.png',
      coverAlt: '"><img src=x onerror=alert(2)>',
    });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(2)&gt;');
    expect(html).toContain('<time datetime="2026-03-05T14:30:00.000Z">March 5, 2026</time>');
    expect(postHeaderHtml({ date: null, coverSrc: null, coverAlt: '' })).toBe('');
  });

  it('writes BlogPosting JSON-LD that cannot close its own script tag', () => {
    const json = blogPostingJsonLd({
      headline: 'Evil </script><script>alert(1)</script>',
      description: 'Desc <b>x</b>',
      url: 'https://shop.example/blog/evil',
      image: 'https://shop.example/images/c.png',
      datePublished: '2026-03-05 14:30:00',
      dateModified: '2026-03-06 10:00:00',
      storeName: 'Shop',
    });
    expect(json).not.toContain('<');
    const data = JSON.parse(json);
    expect(data['@type']).toBe('BlogPosting');
    expect(data['@context']).toBe('https://schema.org');
    expect(data.headline).toBe('Evil </script><script>alert(1)</script>'); // the text survives; only the markup is inert
    expect(data.url).toBe('https://shop.example/blog/evil');
    expect(data.image).toEqual(['https://shop.example/images/c.png']);
    expect(data.datePublished).toBe('2026-03-05T14:30:00.000Z');
    expect(data.dateModified).toBe('2026-03-06T10:00:00.000Z');
    expect(data.publisher).toEqual({ '@type': 'Organization', name: 'Shop' });
  });

  it('leaves out the image and dates it does not have', () => {
    const data = JSON.parse(
      blogPostingJsonLd({ headline: 'H', description: '', url: 'https://s/blog/h', image: null, datePublished: null, dateModified: null, storeName: 'S' }),
    );
    expect(data).not.toHaveProperty('image');
    expect(data).not.toHaveProperty('datePublished');
    expect(data).not.toHaveProperty('dateModified');
  });
});
