import { describe, expect, it } from 'vitest';
import { ensureDraft, type EnsureDraftInstall } from './ensureDraft';

function row(id: string, role: 'live' | 'draft', updatedAt: string): EnsureDraftInstall {
  return { id, role, updatedAt };
}

describe('ensureDraft', () => {
  it('creates when there are no installs', () => {
    expect(ensureDraft([])).toEqual({ kind: 'create' });
  });

  it('creates when the only install is live', () => {
    expect(ensureDraft([row('ti_live', 'live', '2026-01-02T00:00:00.000Z')])).toEqual({ kind: 'create' });
  });

  it('opens the only draft', () => {
    expect(
      ensureDraft([
        row('ti_live', 'live', '2026-01-03T00:00:00.000Z'),
        row('ti_d1', 'draft', '2026-01-01T00:00:00.000Z'),
      ]),
    ).toEqual({ kind: 'existing', id: 'ti_d1' });
  });

  it('opens the newest of two drafts', () => {
    expect(
      ensureDraft([
        row('ti_live', 'live', '2026-06-01T00:00:00.000Z'),
        row('ti_old', 'draft', '2026-01-01T00:00:00.000Z'),
        row('ti_new', 'draft', '2026-05-01T00:00:00.000Z'),
      ]),
    ).toEqual({ kind: 'existing', id: 'ti_new' });
  });

  it('opens the newest when the store already has 5 drafts', () => {
    const drafts = [1, 2, 3, 4, 5].map((n) => row(`ti_${n}`, 'draft', `2026-01-0${n}T00:00:00.000Z`));
    expect(ensureDraft([row('ti_live', 'live', '2026-02-01T00:00:00.000Z'), ...drafts])).toEqual({
      kind: 'existing',
      id: 'ti_5',
    });
  });
});
