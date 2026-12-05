import { adminPath } from '../../config/addressing';

// A-PLACEHOLDER: owners and Mau edit this one file to add real media.
// Set media on a step: { kind: 'video' | 'image', src, caption }.
// Leave media unset and the guide shows a labelled slot. Do not put that note in visible copy.

/** Who the owner contacts to connect a domain. Edit this text here. */
export const SUPPORT_CONTACT = 'your platform operator';

export interface SetupMedia {
  kind: 'video' | 'image';
  src: string;
  caption: string;
}

export interface SetupStep {
  id: string;
  title: string;
  why: string;
  /** Visible label on the jump link. */
  doIt: string;
  /** Admin path, or "/" for the storefront. Called while rendering a request. */
  href: () => string;
  /** Open the storefront in a new tab. */
  blank?: boolean;
  canSkip: boolean;
  /** No store data can prove this step. The owner marks it done. */
  manual: boolean;
  howTo: string[];
  media?: SetupMedia;
}

export const SETUP_STEPS: readonly SetupStep[] = [
  {
    id: 'basics',
    title: 'Confirm your store details',
    why: 'Name and time zone appear on emails and order dates.',
    doIt: 'Do it',
    href: () => adminPath('/setup'),
    canSkip: false,
    manual: false,
    howTo: [
      'Open store setup.',
      'Check the store name that emails will use.',
      'Set the time zone so order dates match your day.',
      'Save. This step finishes on its own.',
    ],
  },
  {
    id: 'logo',
    title: 'Add your logo',
    why: 'Shoppers see it at the top of every page.',
    doIt: 'Do it',
    href: () => `${adminPath('/settings')}#general`,
    canSkip: true,
    manual: false,
    howTo: [
      'Open Settings and find General.',
      'Upload a logo image and save.',
      'Shoppers see it at the top of every page.',
      'Skip this step if you want the store name as text.',
    ],
  },
  {
    id: 'product',
    title: 'Add your first product',
    why: 'Nothing can be bought until one product is live.',
    doIt: 'Do it',
    href: () => adminPath('/products/new'),
    canSkip: false,
    manual: false,
    howTo: [
      'Open the new product page.',
      'Add a name, a price, and a photo.',
      'Mark the product active so it can be bought.',
      'Many products? Ask your platform operator for a CSV import.',
    ],
  },
  {
    id: 'theme',
    title: 'Choose your look',
    why: 'The live theme sets colours, fonts and the home page.',
    doIt: 'Do it',
    href: () => adminPath('/theme'),
    canSkip: false,
    manual: false,
    howTo: [
      'Open Themes.',
      'Pick the look you want.',
      'Publish it so that theme is live.',
      'The live theme sets the colours, fonts, and home page.',
    ],
  },
  {
    id: 'policies',
    title: 'Publish your policy pages',
    why: 'Shipping, returns and privacy pages build trust and card checkouts expect them.',
    doIt: 'Do it',
    href: () => adminPath('/pages/new'),
    canSkip: true,
    manual: false,
    howTo: [
      'Open the new page screen.',
      'Write a shipping, returns, or privacy page.',
      'Publish it. A draft does not count.',
      'Use a clear title such as Shipping policy.',
    ],
  },
  {
    id: 'shipping',
    title: 'Set your shipping rates',
    why: 'Checkout is blocked until shipping is valid.',
    doIt: 'Do it',
    href: () => adminPath('/shipping'),
    canSkip: false,
    manual: false,
    howTo: [
      'Open Shipping.',
      'Add a rate shoppers can choose at checkout.',
      'Save until shipping shows as valid.',
      'Checkout stays blocked until this is valid.',
    ],
  },
  {
    id: 'payments',
    title: 'Turn on payments',
    why: 'Without a real payment method the store cannot take money.',
    doIt: 'Do it',
    href: () => adminPath('/settings/payments'),
    canSkip: false,
    manual: false,
    howTo: [
      'Open the payments screen.',
      'Choose a real payment method.',
      'Add the keys your provider gave you.',
      'This step finishes when a real method is on.',
    ],
  },
  {
    id: 'email',
    title: 'Set your sender email',
    why: 'Order confirmations and sign-in codes come from this address.',
    doIt: 'Do it',
    href: () => `${adminPath('/settings')}#email`,
    canSkip: true,
    manual: false,
    howTo: [
      'Open Settings and find Email.',
      'Turn email on and set the sender address.',
      'Use Cloudflare email, or save a Resend key.',
      'Skip this if you are not sending mail yet.',
    ],
  },
  {
    id: 'domain',
    title: 'Connect your domain',
    why: 'Shoppers find you at your own address.',
    doIt: 'Do it',
    href: () => adminPath('/settings/domain'),
    canSkip: true,
    manual: false,
    howTo: [
      'Open the domain page. It is read-only.',
      `Send the domain you own to ${SUPPORT_CONTACT}.`,
      'They connect it. This step finishes when a domain is listed.',
      'Until then, shoppers use the temporary address.',
    ],
  },
  {
    id: 'preview',
    title: 'Preview your store',
    why: 'See what shoppers see before you tell anyone.',
    doIt: 'Do it',
    href: () => '/',
    blank: true,
    canSkip: true,
    manual: true,
    howTo: [
      'Open your store in a new tab.',
      'Walk the home page, a product, and the cart.',
      'Check the logo, prices, and policy links.',
      'When it looks right, mark this step done.',
    ],
  },
  {
    id: 'golive',
    title: 'Go live',
    why: 'A last check before you share the link.',
    doIt: 'Do it',
    href: () => adminPath('/seo'),
    canSkip: false,
    manual: true,
    howTo: [
      'Confirm the steps above are done.',
      'In SEO, allow search engines.',
      'Place one small real order, then refund it in Orders.',
      'Mark this step done before you share the link.',
    ],
  },
];

export function stepById(id: string): SetupStep | undefined {
  return SETUP_STEPS.find((step) => step.id === id);
}
