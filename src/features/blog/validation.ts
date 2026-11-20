import { slugProblem } from './slug.ts';

export const MAX_TITLE = 120;
export const MAX_EXCERPT = 300;
const MAX_KEY = 300;

export type PostStatus = 'draft' | 'published';

export interface PostFields {
  title: string;
  /** Raw slug as typed; '' means "derive it from the title". */
  slug: string;
  excerpt: string;
  /** A media library key, or '' for no cover. Checked against the library by the route. */
  coverImageKey: string;
  /** UTC 'YYYY-MM-DD HH:MM:SS', or null when no date was given. */
  publishedAt: string | null;
  /** The Published box. The route may force it (Save and publish). */
  status: PostStatus;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A Date as the text SQLite's datetime() writes (UTC), so stored dates compare as text. */
export function toDbTime(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

/**
 * The publish date the author typed. The editor's datetime-local box posts `2026-03-05T14:30`; `2026-03-05 14:30[:45]`
 * and a bare date also work. The time is read as UTC (the editor says so). '' = no date. Returns the stored form, null
 * for none, or 'invalid' for something that is not a real date (30 February, month 13, text).
 */
export function parsePublishedAt(input: string): string | null | 'invalid' {
  const text = input.trim();
  if (text === '') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!match) return 'invalid';
  const [year, month, day, hour = 0, minute = 0, second = 0] = match.slice(1).map((part) => (part === undefined ? 0 : Number(part)));
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const same =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  return same && year >= 1970 && year <= 9999 ? toDbTime(date) : 'invalid';
}

/** The stored UTC date as the value of a datetime-local input ('YYYY-MM-DDTHH:MM'), or ''. */
export function toInputTime(stored: string | null | undefined): string {
  return stored ? stored.slice(0, 16).replace(' ', 'T') : '';
}

/**
 * Parse and validate the post form. Returns either the fields or one user-facing message, matching parsePageForm.
 * The body (the sections) is read by the section form reader, not here.
 */
export function parsePostForm(form: FormData): { data: PostFields } | { error: string } {
  const title = String(form.get('title') ?? '').trim();
  if (!title) return { error: 'Title is required.' };
  if (title.length > MAX_TITLE) return { error: `Title must be ${MAX_TITLE} characters or fewer.` };

  const slug = String(form.get('slug') ?? '').trim();
  const slugError = slugProblem(slug);
  if (slugError) return { error: slugError };

  const excerpt = String(form.get('excerpt') ?? '').trim();
  if (excerpt.length > MAX_EXCERPT) return { error: `The excerpt must be ${MAX_EXCERPT} characters or fewer.` };

  const coverImageKey = String(form.get('cover_image_key') ?? '').trim();
  if (coverImageKey.length > MAX_KEY) return { error: 'That cover image is not valid.' };

  const publishedAt = parsePublishedAt(String(form.get('published_at') ?? ''));
  if (publishedAt === 'invalid') return { error: 'The publish date is not a valid date and time.' };

  return {
    data: {
      title,
      slug,
      excerpt,
      coverImageKey,
      publishedAt,
      // Checkbox: present = on.
      status: form.get('published') ? 'published' : 'draft',
    },
  };
}
