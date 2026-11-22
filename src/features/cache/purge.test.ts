import { describe, expect, it, vi } from 'vitest';
import {
  purgeCacheTags,
  purgeEntireCache,
  purgeProductCache,
  purgeStockProductCache,
  type CachePurger,
} from './purge';

const result = (success: boolean): CachePurgeResult => ({
  success,
  errors: success ? [] : [{ code: 429, message: 'rate limited' }],
});

describe('Workers cache purge', () => {
  it('purges normalized tags once on success', async () => {
    const purge = vi.fn(async () => result(true));
    await purgeCacheTags(['shell', 'catalog', 'shell'], { purge }, 'acme');
    expect(purge).toHaveBeenCalledOnce();
    expect(purge).toHaveBeenCalledWith({ tags: ['acme:catalog', 'acme:shell'] });
  });

  it('retries the same store tags after a rejected purge and never purges everything', async () => {
    const purge = vi
      .fn<CachePurger['purge']>()
      .mockResolvedValueOnce(result(false))
      .mockResolvedValueOnce(result(true));
    await purgeCacheTags(['catalog'], { purge }, 'acme');
    expect(purge.mock.calls).toEqual([
      [{ tags: ['acme:catalog'] }],
      [{ tags: ['acme:catalog'] }],
    ]);
  });

  it('does not purge another store when this store is saved', async () => {
    const purge = vi.fn<CachePurger['purge']>(async () => result(true));
    await purgeCacheTags(['shell', 'catalog'], { purge }, 'acme');
    const call = purge.mock.calls[0]?.[0];
    const tags = (call && 'tags' in call ? call.tags : undefined) ?? [];
    expect(tags.every((tag) => tag.startsWith('acme:'))).toBe(true);
    expect(tags).not.toContain('shell');
    expect(tags).not.toContain('catalog');
  });

  it('throws when both purge attempts fail', async () => {
    const purge = vi.fn(async () => result(false));
    await expect(purgeCacheTags(['catalog'], { purge }, 'acme')).rejects.toThrow(
      'could not be invalidated',
    );
    expect(purge.mock.calls).toEqual([
      [{ tags: ['acme:catalog'] }],
      [{ tags: ['acme:catalog'] }],
    ]);
  });

  it('purges only the affected product tags', async () => {
    const purge = vi.fn(async () => result(true));
    await purgeProductCache(['prod_z', 'prod_a', 'prod_z'], { purge }, 'acme');
    expect(purge).toHaveBeenCalledWith({ tags: ['acme:product:prod_a', 'acme:product:prod_z'] });
  });

  it('purges the complete entrypoint cache for a deployment', async () => {
    const purge = vi.fn(async () => result(true));
    await purgeEntireCache({ purge });
    expect(purge).toHaveBeenCalledOnce();
    expect(purge).toHaveBeenCalledWith({ purgeEverything: true });
  });

  it('fails a deployment purge when Cloudflare rejects it', async () => {
    const purge = vi.fn(async () => result(false));
    await expect(purgeEntireCache({ purge })).rejects.toThrow('could not be purged');
    expect(purge).toHaveBeenCalledOnce();
  });

  it('does not turn a rate-limited stock transition into purge-everything', async () => {
    const purge = vi.fn(async () => result(false));
    await expect(purgeStockProductCache(['prod_a'], { purge }, 'acme')).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledOnce();
    expect(purge).toHaveBeenCalledWith({ tags: ['acme:product:prod_a'] });
  });
});
