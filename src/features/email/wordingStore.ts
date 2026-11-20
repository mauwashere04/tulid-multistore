import type { TenantDb } from '../tenant/tenantDb';
import { WORDING_FIELDS, isEmailKind, type EmailKind, type EmailWording, type WordingField, type WordingValues } from './wording';

/**
 * Storage for a store's email wording (migration 0008). Every statement names its store with `:tenant` (tenantDb refuses one
 * that does not), so there is no way to read or change another store's wording from here.
 *
 * A part with no replacement is stored as '' and a row with nothing in it is deleted, so defaults are stored by absence and
 * a store that never edits an email has no row.
 */

interface Row {
  email_kind: string;
  subject: string;
  heading: string;
  intro: string;
  button_label: string;
  footer_note: string;
}

const SELECT_SQL =
  'SELECT email_kind, subject, heading, intro, button_label, footer_note FROM email_wording WHERE tenant_id = :tenant';

/** Every email's replacements for THIS store, the non-empty parts only. Throws when the database does. */
export async function listEmailWording(db: TenantDb): Promise<EmailWording> {
  const { results } = await db.prepare(SELECT_SQL).all<Row>();
  const wording: EmailWording = {};
  for (const row of results ?? []) {
    if (!isEmailKind(row.email_kind)) continue;
    const parts: Partial<WordingValues> = {};
    if (row.subject) parts.subject = row.subject;
    if (row.heading) parts.heading = row.heading;
    if (row.intro) parts.intro = row.intro;
    if (row.button_label) parts.buttonLabel = row.button_label;
    if (row.footer_note) parts.footerNote = row.footer_note;
    if (Object.keys(parts).length > 0) wording[row.email_kind] = parts;
  }
  return wording;
}

/**
 * The wording an email is built with. Never throws: a database that cannot answer (a migration not applied yet) must not stop
 * an order confirmation or a sign-in link, so the email goes out with its own text and the problem is logged.
 */
export async function loadEmailWording(db: TenantDb): Promise<EmailWording> {
  try {
    return await listEmailWording(db);
  } catch (err) {
    console.error('Email wording could not be read, sending the built-in text:', err instanceof Error ? err.message : err);
    return {};
  }
}

const UPSERT_SQL = `INSERT INTO email_wording (tenant_id, email_kind, subject, heading, intro, button_label, footer_note)
  VALUES (:tenant, ?1, ?2, ?3, ?4, ?5, ?6)
  ON CONFLICT(tenant_id, email_kind) DO UPDATE SET
    subject = excluded.subject, heading = excluded.heading, intro = excluded.intro,
    button_label = excluded.button_label, footer_note = excluded.footer_note, updated_at = datetime('now')`;

const DELETE_SQL = 'DELETE FROM email_wording WHERE tenant_id = :tenant AND email_kind = ?1';

/** All five parts of one email, replaced together. Everything empty removes the row. */
export async function saveEmailWording(db: TenantDb, kind: EmailKind, values: WordingValues): Promise<void> {
  if (WORDING_FIELDS.every((field) => values[field] === '')) {
    await db.prepare(DELETE_SQL).bind(kind).run();
    return;
  }
  await db
    .prepare(UPSERT_SQL)
    .bind(kind, values.subject, values.heading, values.intro, values.buttonLabel, values.footerNote)
    .run();
}

/** One statement per part, written out: tenantDb checks each statement's tables by name and a column cannot be bound. */
const RESET_SQL: Record<WordingField, string> = {
  subject: "UPDATE email_wording SET subject = '', updated_at = datetime('now') WHERE tenant_id = :tenant AND email_kind = ?1",
  heading: "UPDATE email_wording SET heading = '', updated_at = datetime('now') WHERE tenant_id = :tenant AND email_kind = ?1",
  intro: "UPDATE email_wording SET intro = '', updated_at = datetime('now') WHERE tenant_id = :tenant AND email_kind = ?1",
  buttonLabel: "UPDATE email_wording SET button_label = '', updated_at = datetime('now') WHERE tenant_id = :tenant AND email_kind = ?1",
  footerNote: "UPDATE email_wording SET footer_note = '', updated_at = datetime('now') WHERE tenant_id = :tenant AND email_kind = ?1",
};

const DROP_EMPTY_SQL = `DELETE FROM email_wording WHERE tenant_id = :tenant AND email_kind = ?1
  AND subject = '' AND heading = '' AND intro = '' AND button_label = '' AND footer_note = ''`;

/** Put one part of one email back to its built-in text, leaving the other four as they are. */
export async function resetEmailWording(db: TenantDb, kind: EmailKind, field: WordingField): Promise<void> {
  await db.batch([db.prepare(RESET_SQL[field]).bind(kind), db.prepare(DROP_EMPTY_SQL).bind(kind)]);
}
