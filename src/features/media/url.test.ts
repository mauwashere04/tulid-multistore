import { describe, it, expect } from 'vitest';
import { mediaUrl } from './url';
import { toPublicPath } from '../../config/addressing';

describe('mediaUrl', () => {
  it('is the root-relative route on a store hostname', () => {
    expect(mediaUrl('media/a.webp')).toBe('/images/media/a.webp');
    expect(mediaUrl('media/a.webp', '', '')).toBe('/images/media/a.webp');
  });

  it('is store-prefixed in path mode, so the picker, Copy URL and thumbnails resolve (not the 404 /images/...)', () => {
    expect(mediaUrl('media/a.webp', '', '/s/acme')).toBe('/s/acme/images/media/a.webp');
  });

  it('prefers an image CDN origin over any store prefix', () => {
    expect(mediaUrl('media/a.webp', 'https://img.example.com', '/s/acme')).toBe('https://img.example.com/media/a.webp');
  });

  it('is not double-prefixed by the HTML link rewriter', () => {
    const url = mediaUrl('media/a.webp', '', '/s/acme');
    expect(toPublicPath(url, { storeBase: '/s/acme' })).toBe(url);
  });
});
