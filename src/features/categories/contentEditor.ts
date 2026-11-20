import type { AstroCookies } from 'astro';
import type { TenantDb } from '../tenant/tenantDb';
import { mediaUrl } from '../media/url';
import type { Category } from './db';
import { sanitizeDescription, type CategoryContentErrors } from './content';
import { takeCategoryDraft } from './contentDraft';
import { checkCategoryImage } from './contentStore';

/** The props CategoryContentFields.astro takes. Declared here so the page that builds them and the component agree. */
export interface CategoryContentFieldsProps {
  /** '' = no image. */
  imageKey: string;
  imageUrl: string | null;
  imageAlt: string;
  /** Cleaned HTML. */
  description: string;
  showBanner: boolean;
  errors?: CategoryContentErrors;
  imageWarnings?: string[];
  /** The category's name, which is the alt text when none is typed. */
  categoryName: string;
  /** Selector of the form's name input, so the alt text's placeholder follows what is typed there. */
  nameSelector: string;
  idPrefix?: string;
}

/**
 * The image and description block's props for a category's edit page: the saved fields, or what the owner typed in a save
 * that was refused (the draft cookie, contentDraft.ts) with its errors, plus the chosen image and its warnings. The New
 * category page passes `category: null`: the block starts empty (banner on once an image is chosen), and a refused create
 * comes back the same way as a refused edit.
 */
export async function categoryContentProps(input: {
  db: TenantDb;
  cookies: AstroCookies;
  category: Category | null;
  imageBaseUrl: string;
}): Promise<CategoryContentFieldsProps> {
  const { category } = input;
  const draft = takeCategoryDraft(input.cookies);
  const saved = {
    image: category?.image_key ?? '',
    alt: category?.image_alt ?? '',
    description: category?.description ?? '',
    banner: (category?.show_banner ?? 1) !== 0,
  };
  const values = draft?.values ?? saved;

  const checked = values.image ? await checkCategoryImage(input.db, values.image) : null;
  // A key that is no longer in the library is not shown as a picture, and is not carried forward.
  const imageKey = checked?.media ? values.image : '';

  return {
    imageKey,
    imageUrl: imageKey ? mediaUrl(imageKey, input.imageBaseUrl) : null,
    imageAlt: values.alt,
    // Whatever the source (a row, a cookie), it is cleaned before it reaches the editor.
    description: sanitizeDescription(values.description).html,
    showBanner: values.banner,
    errors: draft?.errors ?? {},
    imageWarnings: checked?.warnings ?? [],
    categoryName: category?.name ?? '',
    nameSelector: '#name',
    idPrefix: 'cat',
  };
}
