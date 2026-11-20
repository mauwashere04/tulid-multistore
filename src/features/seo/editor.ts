import type { AstroCookies } from 'astro';
import type { TenantDb } from '../tenant/tenantDb';
import type { TenantEntry } from '../tenant/registry';
import type { StoreSettings } from '../settings/db';
import { mediaUrl } from '../media/url';
import { markdownExcerpt } from '../pages/markdown';
import { storeUrl } from '../tenant/storeUrl';
import { checkItemShareImage } from './store';
import { takeSeoDraft } from './draft';
import { ITEM_SEO_FIELDS, clampText, defaultSiteDescription, DESCRIPTION_MAX, type ItemSeoErrors } from './seo';

/** The props SeoFields.astro takes. Declared here so the page that builds them and the component agree. */
export interface SeoFieldsProps {
  title: string;
  description: string;
  imageKey: string;
  errors?: ItemSeoErrors;
  imageUrl: string | null;
  imageWarnings?: string[];
  idPrefix?: string;
  nameSelector: string;
  fallbackName: string;
  fallbackDescription: string;
  storeName: string;
  titleFormat?: string;
  url: string;
}

export interface SeoEditorInput {
  db: TenantDb;
  cookies: AstroCookies;
  /** The item's row, with its saved SEO columns. */
  item: { meta_title?: string; meta_description?: string; share_image_key?: string | null };
  name: string;
  /** The item's page path inside the store, e.g. `/products/blue-mug`. */
  path: string;
  /** The item's own text (Markdown), or null when it has none (a category). */
  text: string | null;
  /** The item's own text already as plain text (a category's description), used before `text`. */
  plainText?: string | null;
  nameSelector: string;
  idPrefix: string;
  settings: StoreSettings | undefined;
  tenant: Pick<TenantEntry, 'urlSlug' | 'hostnames' | 'canonicalOrigin'>;
  /** The build-time store name, for a store that has not set its own. */
  defaultStoreName: string;
  imageBaseUrl: string;
}

/**
 * The SEO block's props for an item's edit page: the saved fields, or what the owner typed in a save that was refused
 * (the draft cookie, features/seo/draft.ts) with its errors, the chosen image and its warnings, and the fallbacks the
 * search preview shows for whatever is left empty.
 */
export async function seoEditorProps(input: SeoEditorInput): Promise<SeoFieldsProps> {
  const draft = takeSeoDraft(input.cookies);
  const title = draft?.values[ITEM_SEO_FIELDS.title] ?? input.item.meta_title ?? '';
  const description = draft?.values[ITEM_SEO_FIELDS.description] ?? input.item.meta_description ?? '';
  const imageKey = draft?.values[ITEM_SEO_FIELDS.image] ?? input.item.share_image_key ?? '';

  const checked = imageKey ? await checkItemShareImage(input.db, imageKey) : null;
  // A key that is no longer in the library is not shown as a picture.
  const showable = checked?.media ? imageKey : '';
  const storeName = input.settings?.storeName ?? input.defaultStoreName;
  const storeDescription = input.settings?.seo.homeDescription || defaultSiteDescription(storeName);

  return {
    title,
    description,
    imageKey,
    errors: draft?.errors ?? {},
    imageUrl: showable ? mediaUrl(showable, input.imageBaseUrl) : null,
    imageWarnings: checked?.warnings ?? [],
    idPrefix: input.idPrefix,
    nameSelector: input.nameSelector,
    fallbackName: input.name,
    fallbackDescription: input.plainText
      ? clampText(input.plainText, DESCRIPTION_MAX)
      : input.text
        ? clampText(markdownExcerpt(input.text, DESCRIPTION_MAX), DESCRIPTION_MAX) || storeDescription
        : storeDescription,
    storeName,
    titleFormat: input.settings?.seo.titleFormat,
    url: storeUrl(input.tenant, input.path, { absolute: true }),
  };
}
