import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { buildCodeMail, buildPasswordChangedMail } from '../auth/codeMail';
import { readEmailPlan } from '../platform/plans';
import { PlatformDb } from '../tenant/tenantDb';
import type { ThemeManifest } from '../../themes/types';
import { loginLinkEmail } from './loginLink';
import { emailButton, emailShell } from './layout';
import {
  EMAIL_MONO,
  EMAIL_SANS,
  EMAIL_SERIF,
  contrastRatio,
  emailFontFor,
  emailLogoUrl,
  poweredByFor,
  resolveEmailTheme,
} from './emailTheme';

const ESSENTIALS: Pick<ThemeManifest, 'settings_schema' | 'fonts'> = {
  settings_schema: [
    { id: 'color_brand', type: 'color', label: 'Brand colour', default: '#111827', cssVar: '--color-brand' },
    { id: 'color_brand_hover', type: 'color', label: 'Brand hover colour', default: '#374151', cssVar: '--color-brand-hover' },
    { id: 'color_accent', type: 'color', label: 'Link colour', default: '#2563eb', cssVar: '--color-accent' },
    { id: 'color_ink', type: 'color', label: 'Text colour', default: '#111827', cssVar: '--color-ink' },
    { id: 'color_paper', type: 'color', label: 'Page background', default: '#faf8f4', cssVar: '--color-paper' },
    { id: 'color_surface', type: 'color', label: 'Panel background', default: '#ffffff', cssVar: '--color-surface' },
    { id: 'font_body', type: 'font', label: 'Body font', default: 'system-sans', cssVar: '--font-sans' },
    { id: 'font_heading', type: 'font', label: 'Heading font', default: 'system-serif', cssVar: '--font-serif' },
    { id: 'radius', type: 'range', label: 'Corner radius', default: 6, min: 0, max: 16, step: 1, unit: 'px', cssVar: '--radius-md' },
    { id: 'logo', type: 'image', label: 'Logo', default: null },
  ],
  fonts: [
    {
      id: 'system-sans',
      family: 'System sans',
      stack: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
    {
      id: 'system-serif',
      family: 'System serif',
      stack: "'Hoefler Text', 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
    {
      id: 'system-mono',
      family: 'System mono',
      stack: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
  ],
};

const FORK: Pick<ThemeManifest, 'settings_schema' | 'fonts'> = {
  settings_schema: [
    { id: 'color_brand', type: 'color', label: 'Brand colour', default: '#14532d', cssVar: '--color-brand' },
    { id: 'color_brand_hover', type: 'color', label: 'Brand hover colour', default: '#166534', cssVar: '--color-brand-hover' },
    { id: 'color_accent', type: 'color', label: 'Link colour', default: '#0f766e', cssVar: '--color-accent' },
    { id: 'color_ink', type: 'color', label: 'Text colour', default: '#1c1917', cssVar: '--color-ink' },
    { id: 'color_paper', type: 'color', label: 'Page background', default: '#f3f7f1', cssVar: '--color-paper' },
    { id: 'color_surface', type: 'color', label: 'Panel background', default: '#ffffff', cssVar: '--color-surface' },
    { id: 'font_body', type: 'font', label: 'Body font', default: 'humanist-sans', cssVar: '--font-sans' },
    { id: 'font_heading', type: 'font', label: 'Heading font', default: 'slab-serif', cssVar: '--font-serif' },
    { id: 'radius', type: 'range', label: 'Corner radius', default: 12, min: 0, max: 20, step: 1, unit: 'px', cssVar: '--radius-md' },
    { id: 'logo', type: 'image', label: 'Logo', default: null },
  ],
  fonts: [
    {
      id: 'humanist-sans',
      family: 'Humanist sans',
      stack: "'Trebuchet MS', 'Gill Sans', 'Segoe UI', Verdana, Geneva, sans-serif",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
    {
      id: 'slab-serif',
      family: 'Slab serif',
      stack: "Rockwell, 'Roboto Slab', 'Courier New', Courier, serif",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
    {
      id: 'system-sans',
      family: 'System sans',
      stack: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
    {
      id: 'system-serif',
      family: 'System serif',
      stack: "'Hoefler Text', 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif",
      files: [],
      license: 'System fonts; nothing is bundled',
    },
  ],
};

const BASE = {
  manifest: ESSENTIALS,
  settings: {},
  storeName: 'Acme',
  origin: 'https://shop.example',
  imageBaseUrl: '',
  logoImageKey: null,
  plan: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function themeParts(value: unknown): { settings_schema: unknown; fonts: unknown } | null {
  if (!isRecord(value) || !('settings_schema' in value) || !('fonts' in value)) return null;
  return { settings_schema: value.settings_schema, fonts: value.fonts };
}

function readTheme(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../../themes/${name}/theme.json`, import.meta.url), 'utf8'));
}

function fontStack(manifest: Pick<ThemeManifest, 'fonts'>, id: string): string | null {
  return manifest.fonts.find((font) => font.id === id)?.stack ?? null;
}

describe('email theme', () => {
  it('matches the theme.json settings and fonts', () => {
    const essentials = themeParts(readTheme('essentials'));
    const fork = themeParts(readTheme('essentials-fork'));
    expect(essentials?.settings_schema).toEqual(ESSENTIALS.settings_schema);
    expect(essentials?.fonts).toEqual(ESSENTIALS.fonts);
    expect(fork?.settings_schema).toEqual(FORK.settings_schema);
    expect(fork?.fonts).toEqual(FORK.fonts);
  });

  it('computes WCAG contrast, independent of order', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBe(21);
    expect(contrastRatio('#111827', '#ffffff')).toBeCloseTo(17.74, 2);
    expect(contrastRatio('#ffffff', '#2563eb')).toBeCloseTo(5.17, 2);
    expect(contrastRatio('#facc15', '#ffffff')).toBeCloseTo(1.53, 2);
    expect(contrastRatio('#14532d', '#ffffff')).toBe(contrastRatio('#ffffff', '#14532d'));
    expect(contrastRatio('#14532d', '#ffffff')).toBeCloseTo(9.11, 2);
  });

  it('maps a theme stack to an email-safe family', () => {
    expect(emailFontFor(fontStack(ESSENTIALS, 'system-serif'))).toEqual({ stack: EMAIL_SERIF, mso: 'Georgia, serif' });
    expect(emailFontFor(fontStack(ESSENTIALS, 'system-sans'))).toEqual({ stack: EMAIL_SANS, mso: 'Arial, sans-serif' });
    expect(emailFontFor(fontStack(ESSENTIALS, 'system-mono'))).toEqual({
      stack: EMAIL_MONO,
      mso: "'Courier New', monospace",
    });
    expect(emailFontFor(fontStack(FORK, 'slab-serif'))).toEqual({ stack: EMAIL_SERIF, mso: 'Georgia, serif' });
    expect(emailFontFor(null)).toEqual({ stack: EMAIL_SANS, mso: 'Arial, sans-serif' });
  });

  it('resolves Essentials defaults, with Powered-by because there is no plan row', () => {
    expect(resolveEmailTheme(BASE)).toEqual({
      brand: '#111827',
      onBrand: '#ffffff',
      heading: '#111827',
      ink: '#111827',
      link: '#2563eb',
      paper: '#faf8f4',
      card: '#ffffff',
      line: '#e7e2d9',
      muted: '#6b7280',
      headingFont: EMAIL_SERIF,
      bodyFont: EMAIL_SANS,
      msoHeadingFont: 'Georgia, serif',
      msoBodyFont: 'Arial, sans-serif',
      buttonRadius: 6,
      cardRadius: 8,
      logo: null,
      poweredBy: true,
    });
  });

  it('resolves the fork palette and clamps its radius', () => {
    expect(resolveEmailTheme({ ...BASE, manifest: FORK })).toMatchObject({
      brand: '#14532d',
      onBrand: '#ffffff',
      heading: '#14532d',
      ink: '#1c1917',
      link: '#0f766e',
      paper: '#f3f7f1',
      card: '#ffffff',
      headingFont: EMAIL_SERIF,
      bodyFont: EMAIL_SANS,
      buttonRadius: 12,
      cardRadius: 12,
    });
  });

  it('falls back when the chosen colours fail contrast', () => {
    expect(
      resolveEmailTheme({
        ...BASE,
        settings: { color_brand: '#FACC15', color_surface: '#1f2937', color_ink: '#d1d5db', color_accent: '#93c5fd', radius: 40, font_heading: 'system-mono' },
      }),
    ).toMatchObject({
      brand: '#facc15',
      onBrand: '#111827',
      card: '#ffffff',
      ink: '#1f2937',
      heading: '#1f2937',
      link: '#1f2937',
      buttonRadius: 12,
      cardRadius: 12,
      headingFont: EMAIL_MONO,
      msoHeadingFont: "'Courier New', monospace",
    });
  });

  it('keeps a light grey card and replaces muted text that fails on it', () => {
    expect(resolveEmailTheme({ ...BASE, settings: { color_surface: '#c0c0c0' } })).toMatchObject({
      card: '#c0c0c0',
      muted: '#111827',
      ink: '#111827',
    });
  });

  it('ignores values the manifest does not accept', () => {
    const bad = resolveEmailTheme({
      ...BASE,
      settings: { color_brand: 'red', color_paper: '#fff', radius: '8', font_body: 'comic' },
    });
    expect(bad.brand).toBe('#111827');
    expect(bad.paper).toBe('#faf8f4');
    expect(bad.buttonRadius).toBe(6);
    expect(bad.cardRadius).toBe(8);
    expect(bad.bodyFont).toBe(EMAIL_SANS);
    const zero = resolveEmailTheme({ ...BASE, settings: { radius: 0 } });
    expect(zero.buttonRadius).toBe(0);
    expect(zero.cardRadius).toBe(2);
  });

  it('builds a safe logo url and refuses the rest', () => {
    const key = 'media/0a1b2c3d4e5f6a7b8c9d.png';
    expect(emailLogoUrl(key, 'https://shop.example', '')).toBe('https://shop.example/images/media/0a1b2c3d4e5f6a7b8c9d.png');
    expect(emailLogoUrl(key, 'https://shop.example', 'https://img.example/')).toBe('https://img.example/media/0a1b2c3d4e5f6a7b8c9d.png');
    expect(emailLogoUrl('media/x.webp', 'https://sp.example.workers.dev/s/acme/', '')).toBe(
      'https://sp.example.workers.dev/s/acme/images/media/x.webp',
    );
    expect(emailLogoUrl('media/x.svg', 'https://shop.example', '')).toBeNull();
    expect(emailLogoUrl('media/../x.png', 'https://shop.example', '')).toBeNull();
    expect(emailLogoUrl('media/x".png', 'https://shop.example', '')).toBeNull();
    expect(emailLogoUrl('media/x.png', '/relative', '')).toBeNull();
    expect(emailLogoUrl(null, 'https://shop.example', '')).toBeNull();
    expect(resolveEmailTheme({ ...BASE, storeName: 'Acme & Co', logoImageKey: key }).logo).toEqual({
      src: 'https://shop.example/images/media/0a1b2c3d4e5f6a7b8c9d.png',
      width: 160,
      alt: 'Acme & Co',
    });
  });

  it('shows Powered by on Free, a missing row, and a cancelled plan', () => {
    expect(poweredByFor(null)).toBe(true);
    expect(poweredByFor({ plan: 'free', status: 'active' })).toBe(true);
    expect(poweredByFor({ plan: 'starter', status: 'active' })).toBe(false);
    expect(poweredByFor({ plan: 'growth', status: 'trial' })).toBe(false);
    expect(poweredByFor({ plan: 'starter', status: 'past_due' })).toBe(false);
    expect(poweredByFor({ plan: 'growth', status: 'cancelled' })).toBe(true);
  });

  it('leaves an un-themed shell on the default serif, without inbox chrome', () => {
    const html = emailShell({ storeName: 'Acme', heading: 'Hi', body: '<p>x</p>' });
    expect(html).not.toContain('color-scheme');
    expect(html).not.toContain('Powered by');
    expect(html).not.toContain('[if mso]');
    expect(html).toContain("font-family:Georgia, 'Times New Roman', serif");
  });

  it('adds light-only chrome, the mso font rule, and the Powered-by row', () => {
    const theme = resolveEmailTheme(BASE);
    const html = emailShell({ storeName: 'Acme', heading: 'Hi', body: '<p>x</p>' }, theme);
    expect(html.startsWith('<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">')).toBe(true);
    expect(html).toContain(
      '<!--[if mso]><style>table,td,p,a,span{font-family:Arial, sans-serif !important;}h1{font-family:Georgia, serif !important;}</style><![endif]-->',
    );
    expect(html).toContain('border-radius:8px');
    expect(html).toContain('<tr><td style="padding:12px 4px 0;font-size:11px;line-height:1.5;color:#6b7280;">Powered by Storepier</td></tr>');
    expect(emailShell({ storeName: 'Acme', heading: 'Hi', body: '<p>x</p>' }, { ...theme, poweredBy: false })).not.toContain('Powered by Storepier');
    expect(emailShell({ storeName: 'Acme', heading: 'Hi', body: '<p>x</p>', preheader: '<b>Hi</b>' }, theme)).toContain('&lt;b&gt;Hi&lt;/b&gt;</div>');
  });

  it('paints the button from the theme, and keeps the default button when there is none', () => {
    const yellow = resolveEmailTheme({ ...BASE, settings: { color_brand: '#facc15' } });
    const themed = emailButton('https://x.example/a', 'Go', yellow);
    expect(themed).toContain('<td bgcolor="#facc15" style="border-radius:6px;">');
    expect(themed).toContain('color:#111827;');
    const plain = emailButton('https://x.example/a', 'Go');
    expect(plain).toContain('<td bgcolor="#111827" style="border-radius:6px;">');
    expect(plain).toContain('color:#ffffff;');
  });

  it('escapes the logo alt in the shell', () => {
    const theme = resolveEmailTheme({ ...BASE, storeName: 'Acme & Co', logoImageKey: 'media/0a1b2c3d4e5f6a7b8c9d.png' });
    const html = emailShell({ storeName: 'Acme & Co', heading: 'Hi', body: '<p>x</p>' }, theme);
    expect(html).toContain(
      '<img src="https://shop.example/images/media/0a1b2c3d4e5f6a7b8c9d.png" width="160" alt="Acme &amp; Co" style="display:block;width:160px;max-width:100%;height:auto;border:0;">',
    );
  });

  it('carries a theme into a builder', () => {
    // Order in the wording fixture is built with `as unknown as Order`, so this uses the sign-in builder instead.
    const html = loginLinkEmail('c@example.com', 'https://shop.example/account/code', 'Acme', null, '123456', resolveEmailTheme({ ...BASE, manifest: FORK })).html;
    expect(html).toContain('bgcolor="#14532d"');
    expect(html).not.toContain('bgcolor="#111827"');
  });

  it('sends the editable customer wording, and keeps operator mail on the platform theme', () => {
    const yellow = resolveEmailTheme({ ...BASE, settings: { color_brand: '#facc15' } });
    const customer = buildCodeMail('customer', {
      to: 'c@example.com',
      code: '123456',
      link: 'https://shop.example/account/code',
      store: { storeName: 'Acme', wording: { customer_sign_in: { subject: 'Your {{store_name}} code', intro: 'Welcome back to {{store_name}}.' } }, theme: yellow },
    });
    expect(customer.subject).toBe('Your Acme code');
    expect(customer.html).toContain('Welcome back to Acme.');
    expect(customer.html).toContain('123456');
    expect(customer.html).toContain('bgcolor="#facc15"');
    expect(customer.text).toContain('Your code is 123456.');

    const plain = buildCodeMail('customer', {
      to: 'c@example.com',
      code: '123456',
      link: 'https://shop.example/account/code',
      store: { storeName: 'Acme', wording: null, theme: yellow },
    });
    expect(plain.subject).toBe('Sign in to Acme');
    expect(plain.html).toContain('Enter code');

    const fork = resolveEmailTheme({ ...BASE, manifest: FORK });
    const admin = buildCodeMail('admin', {
      to: 'a@example.com',
      code: '123456',
      link: 'https://shop.example/app/code',
      store: { storeName: 'Acme', wording: null, theme: fork },
    });
    expect(admin.subject).toBe('Your sign-in code');
    expect(admin.html).toContain('bgcolor="#14532d"');
    expect(admin.html).toContain('Acme');
    expect(admin.text).toBe(
      "Your sign-in code is 123456.\n\nCodes last 10 minutes and work once.\n\nThis page only opens the code form. It does not sign you in:\nhttps://shop.example/app/code\n\nIf you didn't request this, you can ignore this email.",
    );

    const operator = buildCodeMail('operator', {
      to: 'o@example.com',
      code: '123456',
      link: 'https://shop.example/app/code',
      store: { storeName: 'Acme', wording: null, theme: fork },
    });
    expect(operator.html).toContain('Storepier');
    expect(operator.html).toContain('bgcolor="#111827"');
    expect(operator.html).not.toContain('Acme');
    expect(operator.html).not.toContain('Powered by Storepier');
  });

  it('builds the password-changed notice on the platform theme', () => {
    const msg = buildPasswordChangedMail({ to: 'a@example.com', store: null });
    expect(msg.subject).toBe('Your password was changed');
    expect(msg.text).toBe(
      "Your password was just changed.\n\nIf this was not you, open the sign-in page and choose Forgot password.\n\nThis email does not contain your password.",
    );
    expect(msg.html).toContain('color-scheme');
  });
});

describe('readEmailPlan', () => {
  let d1: D1Database;
  let dispose: () => Promise<void>;
  let platform: PlatformDb;

  beforeAll(async () => {
    ({ d1, dispose } = await openPoolDb());
    platform = new PlatformDb(d1);
  });

  afterAll(async () => {
    await dispose();
  });

  beforeEach(async () => {
    await platform.prepare('DELETE FROM tenant_plans').run();
  });

  it('reads the billing row and returns null when there is none', async () => {
    await platform
      .prepare(`INSERT INTO tenant_plans (tenant_id, plan, status, updated_at, updated_by) VALUES (?1, 'growth', 'active', '2026-11-25T00:00:00.000Z', 'test')`)
      .bind('t1')
      .run();
    expect(await readEmailPlan(platform, 't1')).toEqual({ plan: 'growth', status: 'active' });
    expect(await readEmailPlan(platform, 't2')).toBeNull();
  });
});
