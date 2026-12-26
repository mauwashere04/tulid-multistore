/**
 * Presentation models for store-owned templates.
 *
 * These are the ONLY shapes an editable storefront file receives. Database rows
 * are deliberately absent: a row would publish internal numeric IDs, storage
 * keys, mutable columns, and query-specific accidents as a de facto contract,
 * and every one of those becomes something a template edit can break.
 *
 * Two rules govern what belongs here:
 *
 * 1. Values arrive resolved. A template never derives an R2 URL, calculates
 *    money, infers stock from a quantity, or constructs an API path.
 * 2. The contract stays as small as the default template needs. Every field is
 *    a compatibility promise; an unused one is a promise bought for nothing.
 */

/**
 * A fully resolved image. Never an image key and never an unresolved delivery
 * choice: `src`/`srcset` already reflect the store's original-vs-Cloudflare
 * setting and the usage's width ladder, decided in the builder where that
 * setting is known.
 */
export interface StorefrontImage {
  /** Root-relative or absolute URL; never an R2 key. */
  src: string;
  /** Responsive candidates, when the delivery mode produces a ladder. */
  srcset?: string;
  /** Browser sizing hint paired with `srcset`. */
  sizes?: string;
  alt: string;
  /**
   * Marks the page's likely LCP image. Upstream decides this, because it
   * selects both the wider fallback candidate and the eager/high-priority
   * attributes — a template that could set one without the other would be able
   * to silently regress LCP.
   */
  priority: boolean;
  /**
   * Other URLs for the same product, tried in order if `src` fails to load (the first gallery image was deleted from
   * storage, say). Optional, so a template that ignores it still renders `src`.
   */
  fallbacks?: string[];
}

/** A product as a catalog/search/recommendation card. */
export interface ProductCardModel {
  /** `prod_` public ID. Never a row ID. */
  id: string;
  name: string;
  /** Root-relative product URL. */
  href: string;
  image: StorefrontImage;
  /** Server-formatted price in the store's currency. Display only — money is
   *  never posted back from a template as authority. */
  formattedPrice: string;
  /** Availability as a boolean, deliberately not a quantity: exact stock counts
   *  stay private, and bucket-level changes avoid cache invalidation. */
  inStock: boolean;
}

/** A resolved navigation link. Targets are validated upstream, so a template
 *  never renders a dead link or has to ask whether one is publishable. */
export interface StorefrontLink {
  text: string;
  href: string;
}

/**
 * The announcement bar, already decided: link resolved through the store's address, colours validated, schedule
 * applied. A theme only lays it out (see controls/StoreAnnouncement.astro, which owns the dismiss behaviour).
 */
export interface StorefrontAnnouncement {
  text: string;
  /** Resolved destination, or null for an unlinked bar. */
  href: string | null;
  /** Optional link text. When null and `href` is set, the whole message is the link. */
  linkLabel: string | null;
  /** External links open in a new tab with rel=noopener; internal ones stay in the tab. */
  external: boolean;
  /** #rrggbb overrides, or null to keep the theme's own colours. */
  bgColor: string | null;
  textColor: string | null;
  dismissible: boolean;
  /** Short hash of text + link; a shopper's dismissal is remembered per version. */
  version: string;
  /** UTC ISO end of the schedule, or null. The client hides an expired bar on a cached page. */
  endsAt: string | null;
}

/**
 * One popup the shopper's browser may show on this page, already resolved: links go through the store's address,
 * colours are validated, the image is a URL. The server sends every popup that fits the page and the schedule, best
 * priority first; the browser shows the first whose frequency rule allows it (controls/popupScript.ts).
 */
export interface StorefrontPopup {
  /** `pop_` public ID. With `hash` it keys the shopper's "already seen" memory. */
  id: string;
  /** Short hash of the words, picture and link: rewriting a popup brings it back for shoppers who saw the old one. */
  hash: string;
  type: 'newsletter' | 'promo' | 'announcement';
  layout: 'modal' | 'slide_in';
  heading: string;
  body: string;
  /** Lazy-loaded. Width and height reserve the picture's space inside the dialog; null when the file's size is unknown. */
  image: { src: string; width: number | null; height: number | null } | null;
  /** Promo only. External links open in a new tab with rel=noopener. */
  button: { label: string; href: string; external: boolean } | null;
  /** Newsletter only. `signupUrl` is the store-addressed endpoint the form posts to. */
  newsletter: { submitLabel: string; successMessage: string; signupUrl: string } | null;
  /** #rrggbb. */
  bgColor: string;
  textColor: string;
  /** 'time': seconds. 'scroll': percent. 'exit': seconds a touch device waits instead (exit intent needs a mouse). */
  trigger: { type: 'time' | 'scroll' | 'exit'; value: number };
  frequency: { type: 'every_visit' | 'session' | 'days' | 'once'; days: number };
  /** UTC ISO bounds, or null. The browser re-checks them, because the page may be a cached copy. */
  startsAt: string | null;
  endsAt: string | null;
}

/**
 * What the owner put in the footer (Admin → Footer), already decided: links validated, the copyright line rendered with
 * the year and store name, empty fields absent. Inert like the rest of the shell: links and text only.
 * A theme renders it with <StoreFooterInfo info={model.footerInfo} />, which owns the markup (icons, 44px tap targets,
 * rel and target), so every theme shows it the same way.
 */
export interface StorefrontFooterInfo {
  /** Short "about" text, plain, with line breaks. '' = none. */
  about: string;
  /** Email, phone and address, in that order, only those the owner filled in. `href` is null for the address. */
  contact: Array<{ kind: 'email' | 'phone' | 'address'; text: string; href: string | null }>;
  /** In the owner's order. `network` picks the icon; `ariaLabel` is "<Store> on <Network>". */
  socials: Array<{ network: string; label: string; href: string; ariaLabel: string }>;
  /** The copyright line with {year} and {store} replaced. Never empty. */
  copyright: string;
}

/** What <CategoryTile> draws, built by features/storefront/categoryTile.ts. */
export interface StorefrontCategoryTile {
  href: string;
  name: string;
  /** The category's own image; null when it has none (the tile is then a plain bordered box with the name). */
  image: StorefrontImage | null;
  /** Plain text, whitespace collapsed; '' = none. The template clamps it to two lines. */
  description: string;
}

/**
 * A category's banner image and description under its title, already decided: the image resolved to final URLs with its
 * size (so the page does not shift as it loads), the description cleaned. A page renders it with
 * <CategoryIntro intro={...} />, which owns the markup, so every theme shows it the same way. Null when the category has
 * neither, so nothing is rendered for empty fields.
 */
export interface StorefrontCategoryIntro {
  /** The banner, or null when there is no image or the owner turned the banner off. */
  banner: {
    image: StorefrontImage;
    /** The file's pixel size, so the browser can reserve the space. */
    width: number;
    height: number;
    /** True when the size is not known and the box is fixed to the recommended banner shape instead. */
    fixedRatio: boolean;
  } | null;
  /** Cleaned HTML (features/categories/content.ts): paragraphs, bold, italic, links and bullet lists. '' = none. */
  descriptionHtml: string;
  /** A long description is collapsed to about three lines behind a "Read more" button. */
  collapsible: boolean;
}

/**
 * Everything the header and footer need, for every route that renders them.
 *
 * The shell is not browse-only: it wraps cart, checkout, payment, account, and
 * Admin login too. So this model is deliberately inert — links, labels, and
 * flags. Nothing here can start a request or change state.
 */
export interface StorefrontShellModel {
  storeName: string;
  /** Resolved header logo, or null to fall back to the store name as text. */
  logo: StorefrontImage | null;
  /** The bar to show right now, or null (off, empty, or outside its schedule). Resolved server-side. */
  announcement: StorefrontAnnouncement | null;
  headerLinks: StorefrontLink[];
  footerLinks: StorefrontLink[];
  /** The owner's footer text, contact line, social links and copyright, or null (a bare shell, e.g. in tests). */
  footerInfo: StorefrontFooterInfo | null;
  /** Form action plus the current query, so the field repopulates on /search. */
  search: { action: string; query: string };
  cart: { enabled: boolean; href: string };
  account: { enabled: boolean; href: string };
}

/** One sort control. `current` marks the field the list is ordered by; clicking
 *  it again flips direction, which is why `href` already carries the flip. */
export interface StorefrontSortOption {
  label: string;
  href: string;
  current: boolean;
  /** Direction currently applied, on the current option only. */
  direction: 'asc' | 'desc' | null;
}

export interface StorefrontSortModel {
  options: StorefrontSortOption[];
}

/** A page link, or an elision gap when `page` is null. */
export interface StorefrontPaginationItem {
  page: number | null;
  href: string | null;
  current: boolean;
}

export interface StorefrontPaginationModel {
  page: number;
  totalPages: number;
  prevHref: string | null;
  nextHref: string | null;
  /** Windowed page list, gaps included — e.g. 1 … 4 5 6 … 20. */
  items: StorefrontPaginationItem[];
}

/**
 * The catalog, rendered at both `/` and `/products`.
 *
 * Every URL here is already built and bounded. A template neither parses query
 * parameters nor constructs them: page and sort links carry the exact query
 * semantics the catalog depends on, including dropping defaults so the canonical
 * URL stays clean and cacheable.
 */
export interface CatalogPageModel {
  eyebrow: string;
  heading: string;
  categories: StorefrontLink[];
  products: ProductCardModel[];
  sort: StorefrontSortModel;
  pagination: StorefrontPaginationModel;
}

/**
 * One gallery image. `anchor` is the in-page target the thumbnails link to and
 * the variant selector points at — a `pimg_` public ID (the object key only as
 * a pre-backfill fallback), never a row ID.
 */
export interface StorefrontGalleryImage {
  anchor: string;
  hero: StorefrontImage;
  thumbnail: StorefrontImage;
}

/** A selectable variant. `priceCents` is present because the live price script
 *  reads it; it is display-only, and the server recomputes every total. */
export interface StorefrontVariant {
  id: string;
  label: string;
  formattedPrice: string;
  priceCents: number;
  soldOut: boolean;
  /** The first in-stock variant, pre-selected so the form is submittable. */
  defaultSelected: boolean;
  /** Gallery anchor to scroll to when this variant is chosen; '' when none. */
  imageAnchor: string;
  /** This variant's value per option (e.g. ["Black", "M"]); null when the
   *  product's options do not split into a multi-option picker. */
  optionValues: string[] | null;
}

/** A checkbox add-on layered on the line price. */
export interface StorefrontExtra {
  id: string;
  label: string;
  formattedPriceDelta: string;
  priceDeltaCents: number;
}

/**
 * Everything the purchase controls need, with every decision already made.
 *
 * A template must not receive stock quantities or re-derive which buttons to
 * show: `soldOut` already accounts for variant-level inventory, and
 * `showAddToCart`/`showBuyNow` already fold in the store's runtime cart and
 * buy-now toggles and whether any payment rail can actually take money.
 */
export interface ProductPurchaseModel {
  /** `prod_` public ID, submitted by both forms. */
  productId: string;
  cartAction: string;
  expressAction: string;
  hasOptions: boolean;
  soldOut: boolean;
  showAddToCart: boolean;
  showBuyNow: boolean;
  /** Merchant's name for the variant group, e.g. "Size". */
  variantLabel: string | null;
  /** Two or more options split from "Color / Size"-style labels; null keeps the
   *  plain variant list (one option, no options, or labels that do not split). */
  optionAxes: { names: string[]; values: string[][] } | null;
  variants: StorefrontVariant[];
  extras: StorefrontExtra[];
}

/** Metadata the ROUTE emits. Never handed to a template: escaping and canonical
 *  correctness are not presentation decisions. */
export interface ProductSeoModel {
  title: string;
  description: string | null;
  /** Root-relative image path for the social card. */
  imagePath: string;
  /** The owner's per-product overrides (meta title, meta description, share image key); '' = not set. */
  item?: { metaTitle: string; metaDescription: string; shareImageKey: string };
  /** Serialized JSON-LD, already escaped for embedding in a script tag. */
  jsonLd: string;
}

export interface ProductDetailModel {
  id: string;
  name: string;
  /** Raw Markdown source (also what the catalog API returns). */
  description: string | null;
  /** Rendered, sanitized HTML (renderMarkdown: raw HTML escaped, schemes
   *  filtered). Themes show THIS, inside their .markdown-content prose styles —
   *  never the raw source. */
  descriptionHtml: string | null;
  /** Lowest variant price when they differ, else the product price. */
  formattedPrice: string;
  /** Raw minor units for the live price script; display-only. */
  priceCents: number;
  currency: string;
  /** True when variants disagree on price, so the header reads "from …". */
  priceVaries: boolean;
  soldOut: boolean;
  /** Low-stock nudge, already gated: never set for a product with variants. */
  lowStock: boolean;
  digitalDelivery: boolean;
  categories: StorefrontLink[];
  /** More than one image means the gallery renderer; one or none is the single
   *  hero. The distinction is the template's to make. */
  images: StorefrontGalleryImage[];
  /** Hero for the single-image case, already resolved. */
  heroImage: StorefrontImage;
  related: ProductCardModel[];
  /** Where "back to shop" goes — the catalog, wherever the merchant put it. */
  backHref: string;
  /** Validated message from ?error=, or null. */
  error: string | null;
}

/**
 * A merchant-authored content page.
 *
 * `html` is ALREADY rendered from Markdown and sanitized. A template embeds it
 * and does not parse, re-sanitize, or transform it: the trusted-HTML boundary
 * is upstream, and moving any part of it into an editable file would move the
 * XSS surface with it.
 */
export interface ContentPageModel {
  title: string;
  /** Rendered, sanitized page body. */
  html: string;
  /** Layout preset key, exposed as a data attribute so presets can target it. */
  layout: string;
  /** Inline custom properties for the preset's measure and title alignment. */
  layoutStyle: string;
  /** The saved page's slug (content pages only), so a theme can give specific pages their own layout. */
  slug?: string;
}

/**
 * Home-page sections (tulid M2). The store's ordered section list is data (D1, `sections_json`), but a section is
 * rendered ONLY by its theme's compiled component, from one of these models. Settings are resolved into the model
 * upstream: a section never sees raw JSON, an image key, or a query.
 */
export interface HeroSectionModel {
  heading: string;
  subheading: string;
  /** Optional eyebrow. Empty when the theme's hero schema has no eyebrow field. */
  eyebrow?: string;
  /** Optional background image, already resolved. */
  image: StorefrontImage | null;
  buttonLabel: string;
  /** Root-relative or https link, validated upstream; '' hides the button. */
  buttonHref: string;
  /** Optional second button, for themes whose hero schema declares `secondary_label` / `secondary_href`. */
  secondaryLabel?: string;
  secondaryHref?: string;
}

export interface ProductGridSectionModel {
  eyebrow: string;
  heading: string;
  products: ProductCardModel[];
  /** Optional "view all" link, for themes whose product-grid schema declares `button_label` / `button_href`. */
  buttonLabel?: string;
  buttonHref?: string;
}

/** Category tiles for the home page (the `categories` section). Empty when the store has no categories. */
export interface CategoriesSectionModel {
  eyebrow: string;
  heading: string;
  tiles: StorefrontCategoryTile[];
}

/** A short list of selling points (the `benefits` section). `icon` is a key the theme draws; unknown keys get a tick. */
export interface BenefitsSectionModel {
  items: Array<{ icon: string; title: string; body: string }>;
}

/** Customer quotes (the `reviews` section). Only items with a quote are present; none means the section renders nothing. */
export interface ReviewsSectionModel {
  eyebrow: string;
  heading: string;
  items: Array<{ quote: string; name: string; role: string; rating: number }>;
}

/**
 * A sign-up band (the `newsletter` section). `signupAction` is a validated https URL the form posts `email` to, or ''
 * when the owner has not set one: the theme then shows the words and a plain link button (`buttonHref`) instead of a
 * form that goes nowhere. First-party sign-ups live in Popups, not here.
 */
export interface NewsletterSectionModel {
  heading: string;
  text: string;
  placeholder: string;
  buttonLabel: string;
  buttonHref: string;
  signupAction: string;
}

export interface RichTextSectionModel {
  heading: string;
  /** Rendered, sanitized HTML (renderMarkdown), like ContentPageModel.html. */
  html: string;
  /** Slug of the content page this block sits on; absent on the home page. */
  pageSlug?: string;
}
