/**
 * PayMongo test client. TEST mode only.
 *
 * Keys are read from the environment (PAYMONGO_SECRET_KEY, PAYMONGO_PUBLIC_KEY,
 * PAYMONGO_WEBHOOK_SECRET). Nothing in this module calls api.paymongo.com.
 * A live key (sk_live_ / pk_live_) is rejected so a mis-set env cannot settle real money.
 */

export type PaymongoMethodType = 'gcash' | 'paymaya' | 'card';

const OPTION_TYPE = {
  paymongo_gcash: 'gcash',
  paymongo_maya: 'paymaya',
  paymongo_card: 'card',
} as const;

export interface PaymongoKeys {
  publicKey: string;
  secretKey: string;
  webhookSecret: string;
}

export function paymongoMethodType(option: string): PaymongoMethodType | null {
  return OPTION_TYPE[option as keyof typeof OPTION_TYPE] ?? null;
}

export function paymongoCheckoutBody(input: {
  option: string;
  amountCents: number;
  currency: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
}): { data: { attributes: { line_items: { amount: number; currency: string; name: string; quantity: number }[]; payment_method_types: PaymongoMethodType[]; success_url: string; cancel_url: string } } } {
  const type = paymongoMethodType(input.option);
  if (!type) throw new Error('Unknown PayMongo option.');
  return {
    data: {
      attributes: {
        line_items: [
          {
            amount: input.amountCents,
            currency: input.currency.toUpperCase(),
            name: input.description,
            quantity: 1,
          },
        ],
        payment_method_types: [type],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      },
    },
  };
}

function isTestKey(value: string, prefix: 'sk_test_' | 'pk_test_'): boolean {
  return value.startsWith(prefix) && value.length >= prefix.length + 8 && !value.includes('live');
}

/** Reads keys from env. Returns null when any key is missing. Throws on a live key. */
const LIVE_KEY = /sk_live_|pk_live_/i;

/** A value that must not be stored or used. Covers PayMongo and any other key field. */
export function liveKeyError(value: string): string | null {
  if (LIVE_KEY.test(value)) return 'Live payment keys are not accepted. Use a test key.';
  return null;
}

export function readPaymongoKeys(env: {
  PAYMONGO_SECRET_KEY?: string;
  PAYMONGO_PUBLIC_KEY?: string;
  PAYMONGO_WEBHOOK_SECRET?: string;
}): PaymongoKeys | null {
  const secretKey = env.PAYMONGO_SECRET_KEY?.trim() ?? '';
  const publicKey = env.PAYMONGO_PUBLIC_KEY?.trim() ?? '';
  const webhookSecret = env.PAYMONGO_WEBHOOK_SECRET?.trim() ?? '';
  if (!secretKey && !publicKey && !webhookSecret) return null;
  const live = liveKeyError(secretKey) ?? liveKeyError(publicKey) ?? liveKeyError(webhookSecret);
  if (live) throw new Error('PayMongo live keys are not accepted. Use test keys.');
  if (!isTestKey(secretKey, 'sk_test_') || !isTestKey(publicKey, 'pk_test_') || webhookSecret.length < 8) {
    throw new Error('PayMongo test keys are incomplete or not test-mode keys.');
  }
  return { publicKey, secretKey, webhookSecret };
}

/** Last 4 characters for a masked field. Never returns the key itself. */
export function maskKey(key: string): string {
  const tail = key.slice(-4);
  return `•••• ${tail}`;
}

/**
 * Test-mode checkout does not call PayMongo. It returns the local sandbox URL
 * the existing HMAC flow already completes.
 */
export function paymongoTestCheckoutUrl(origin: string, option: string, publicId: string): string {
  if (!paymongoMethodType(option)) throw new Error('Unknown PayMongo option.');
  const url = new URL(`/pay/sandbox/paymongo/${encodeURIComponent(publicId)}`, origin);
  url.searchParams.set('option', option);
  return url.href;
}
