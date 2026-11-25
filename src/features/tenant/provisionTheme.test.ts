import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { liveThemeId } from '../theme/db';
import { defaultSectionsFor } from '../theme/editor';
import { getTheme } from '../../themes/resolve';
import { provisionStatements, type NewTenant } from './provision';
import { PlatformDb, TenantDb } from './tenantDb';

/** A new store starts with a live theme install holding its theme's default sections. Real local D1. */
const PLATFORM_ORIGIN = 'https://storepier.example.workers.dev';
const ESSENTIALS = getTheme('essentials').manifest;

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

async function provision(input: NewTenant): Promise<void> {
  await platform.batch(provisionStatements(platform, new TenantDb(d1, input.id), input));
}

interface InstallRow {
  role: string;
  theme_id: string;
  name: string;
  sections_json: string;
}

const installRows = async (tenant: string) =>
  (
    await new TenantDb(d1, tenant)
      .prepare('SELECT role, theme_id, name, sections_json FROM theme_installs WHERE tenant_id = :tenant')
      .all<InstallRow>()
  ).results;

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
  await provision({ id: 'plain', name: 'Plain', canonicalOrigin: PLATFORM_ORIGIN });
  await provision({ id: 'forky', name: 'Forky', canonicalOrigin: PLATFORM_ORIGIN, themeId: 'essentials-fork' });
  await provision({ id: 'gone', name: 'Gone', canonicalOrigin: PLATFORM_ORIGIN, themeId: 'gone-theme' });
});

afterAll(async () => {
  await dispose();
});

describe('provisioning a live theme install', () => {
  it('gives a default store a live Essentials install with its default sections', async () => {
    const rows = await installRows('plain');
    expect(rows).toHaveLength(1);
    const row = rows[0] as InstallRow;
    expect(row.role).toBe('live');
    expect(row.theme_id).toBe('essentials');
    expect(row.name).toBe(ESSENTIALS.name);
    const sections = JSON.parse(row.sections_json) as { type: string }[];
    expect(sections.map((section) => section.type)).toEqual(defaultSectionsFor(ESSENTIALS).map((section) => section.type));
    expect(await liveThemeId(new TenantDb(d1, 'plain'))).toBe('essentials');
  });

  it("installs the store's chosen theme", async () => {
    const rows = await installRows('forky');
    expect(rows[0]?.theme_id).toBe('essentials-fork');
  });

  it('falls back to Essentials for an unknown theme id', async () => {
    const rows = await installRows('gone');
    expect(rows[0]?.theme_id).toBe('essentials');
  });

  it('writes exactly one install per store', async () => {
    for (const tenant of ['plain', 'forky', 'gone']) expect(await installRows(tenant)).toHaveLength(1);
  });
});
