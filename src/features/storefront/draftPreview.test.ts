import { describe, expect, it } from 'vitest';
import { draftPreviewId, draftPreviewRoute } from './draftPreview';

describe('draft preview routes', () => {
  it('recognises only /app/preview/page/<id> and /app/preview/post/<id>', () => {
    expect(draftPreviewRoute('/app/preview/page/page_abcdefghjk')).toEqual({ kind: 'page', id: 'page_abcdefghjk' });
    expect(draftPreviewRoute('/app/preview/post/post_abcdefghjk/')).toEqual({ kind: 'post', id: 'post_abcdefghjk' });
    expect(draftPreviewRoute('/app/preview/pages/faq')).toBeNull();
    expect(draftPreviewRoute('/app/preview/products/mug')).toBeNull();
    expect(draftPreviewRoute('/pages/faq')).toBeNull();
  });

  it('allows an owner or the platform role, and refuses everyone else', () => {
    expect(draftPreviewId('page_abcdefghjk', 'page', { role: 'owner' })).toBe('page_abcdefghjk');
    expect(draftPreviewId('PAGE_ABCDEFGHJK', 'page', { role: 'platform' })).toBe('page_abcdefghjk');
    expect(draftPreviewId('post_abcdefghjk', 'post', { role: 'owner' })).toBe('post_abcdefghjk');
    expect(draftPreviewId('post_abcdefghjk', 'post', { role: 'staff' })).toBeNull();
    expect(draftPreviewId('page_abcdefghjk', 'page', null)).toBeNull();
    expect(draftPreviewId('page_abcdefghjk', 'page', undefined)).toBeNull();
    expect(draftPreviewId('post_abcdefghjk', 'page', { role: 'owner' })).toBeNull();
    expect(draftPreviewId('page_short', 'page', { role: 'owner' })).toBeNull();
    expect(draftPreviewId('', 'page', { role: 'owner' })).toBeNull();
  });
});
