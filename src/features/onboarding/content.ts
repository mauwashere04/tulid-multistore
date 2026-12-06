import { adminPath } from '../../config/addressing';

// A-PLACEHOLDER: owners and Mau edit this one file to add real media.
// Set media on a step: { kind: 'video' | 'image', src, caption }.
// Leave media unset and the guide shows a labelled slot. Do not put that note in visible copy.

/** Who the owner contacts to connect a domain. Edit this text here. */
export const SUPPORT_CONTACT = 'your platform operator';

export type HowToPart = string | { label: string; href: () => string };
export type HowToLine = HowToPart[];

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
  /** A line is text plus optional "Go to <screen>" links. The label matches the admin sidebar. */
  howTo: HowToLine[];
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
      ['Go to ', { label: 'Settings', href: () => `${adminPath('/settings')}#store_name` }, ' and check the store name.'],
      ['Go to ', { label: 'Settings', href: () => `${adminPath('/settings')}#time_zone` }, ' and set the time zone, then save.'],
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
      ['Go to ', { label: 'Settings', href: () => `${adminPath('/settings')}#logo` }, '. Upload a logo and save, or skip to keep the store name as text.'],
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
      ['Go to ', { label: 'Products', href: () => adminPath('/products') }, '. Add a name, a price and a photo, then mark it active.'],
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
      ['Go to ', { label: 'Theme', href: () => `${adminPath('/theme')}#theme-picker` }, '. Pick a look and publish it so that theme is live.'],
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
      ['Go to ', { label: 'Pages', href: () => `${adminPath('/pages')}#pages` }, '. Write a shipping, returns or privacy page and publish it.'],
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
      ['Go to ', { label: 'Shipping', href: () => `${adminPath('/shipping')}#shipping-rates` }, '. Add a rate and save until shipping is valid.'],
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
      ['Go to ', { label: 'Settings', href: () => `${adminPath('/settings/payments')}#payments` }, '. Choose a real payment method and add the keys.'],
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
      ['Go to ', { label: 'Settings', href: () => `${adminPath('/settings')}#email` }, '. Turn email on and set the sender address.'],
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
      ['Go to ', { label: 'Settings', href: () => `${adminPath('/settings/domain')}#domain` }, `. Send the domain you own to ${SUPPORT_CONTACT}.`],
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
      ['Go to ', { label: 'Home', href: () => adminPath() }, ', then open the store in a new tab and check the home page, a product and the cart. Mark this step done when it looks right.'],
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
      ['Go to ', { label: 'SEO', href: () => `${adminPath('/seo')}#indexing` }, ' and allow search engines.'],
      ['Go to ', { label: 'Orders', href: () => `${adminPath('/orders')}#orders` }, '. Place one small real order, refund it, then mark this step done.'],
    ],
  },
];

export function stepById(id: string): SetupStep | undefined {
  return SETUP_STEPS.find((step) => step.id === id);
}
