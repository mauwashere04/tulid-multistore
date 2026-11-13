import type { MigrationFile } from './provisioner.ts';

/**
 * Every migration in migrations/, bundled into the Worker as text, in the order wrangler applies them (file name
 * order, which is the 4-digit prefix). The platform's create-a-store flow runs these on the new store's database.
 * Cost: ~55 KB of SQL in the bundle (41 files), measured in M1-RESULTS.md.
 */
const files = import.meta.glob('../../../migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export const MIGRATIONS: MigrationFile[] = Object.entries(files)
  .map(([path, sql]) => ({ name: path.slice(path.lastIndexOf('/') + 1), sql }))
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
