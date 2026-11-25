# Storepier: themed, customizable emails (audit + design + rounds)
Reviewed 25 Nov 2026 (Asia/Manila), read-only, box copy /workspace/tulid/sp-r0/repo13 (R4c, 1c14d12). No edits.

## 1. Current state
### Emails sent today
| Email | Builder | Caller | Styled shell? | Owner-editable? |
|---|---|---|---|---|
| Order confirmation (customer) | email/orderConfirmation.ts:69 | email/outbox.ts:177 (outbox, cron, category order) | yes (layout.ts) | yes, 5 parts |
| New order (owner) | orderConfirmation.ts:148 | outbox.ts:188 | yes | no |
| Order shipped | orderConfirmation.ts:218 | outbox.ts:159 | yes | yes |
| Refund full / partial | orderConfirmation.ts:301 | refunds/notify.ts:28-42 | yes | yes |
| New order link | email/guestLinkReissue.ts:16 | outbox.ts:140 | yes | yes |
| Customer sign-in (magic link) | email/loginLink.ts:12 | auth/customer.ts:55-72 requestLogin — DEAD CODE, no caller (customer.ts:25 says so) | yes | yes, but never sent |
| Sign-in CODE, all audiences (customer, admin, operator) — the live path | inline in auth/flow.ts:274-288 | flow.ts:267 | NO: bare `<p>` HTML, fixed "Your sign-in code" | NO — Admin→Emails "Customer sign-in code" wording has no effect |
| Password changed | inline flow.ts:290-309 | flow.ts:601,621 | NO, bare | no |
| Admin invite / login link | email/authLink.ts:5 | auth/delivery.ts:65 (from pages/app/api/users.ts:35) | yes | no |
| Settings "Send test email" | inline pages/app/api/email/test.ts:34-39 | — | NO, one `<p>` | n/a |
| Popup signup | none (stored only, popups/signups.ts) | — | — | — |
Not present: order cancelled, delivered/out for delivery, abandoned checkout, welcome/account, back-in-stock, lead/booking emails (handoff BOOKINGS.md / PAGES.md booking 06-08 are mocked but not built).

### How templates are built
- Hand-written TS string templates, table layout, inline styles (email/layout.ts:1-147: emailShell, emailButton, emailLabel, emailItemsTable). No Brevo templates, no React Email/MJML.
- Colours are a hardcoded PALETTE (layout.ts:14-21: brand #111827, paper #faf8f4, line #e7e2d9) and fixed fonts (Georgia serif header, system sans body, layout.ts:24-26). The comment says "rebrand by editing PALETTE here". => **No store theme reaches any email.** Store name is text only; no logo.
- Wording layer: email/wording.ts (EMAIL_KINDS :47-54, 5 fields subject/heading/intro/buttonLabel/footerNote :18-35, merge tags {{store_name}} etc. plain text only), storage email/wordingStore.ts (table email_wording, migrations-pool/0008), admin page pages/app/emails.astro + email/EmailWordingForm.astro (text-only preview, not the real HTML), API pages/app/api/emails.ts, drafts wordingDraft.ts. Reset per part exists. No preheader, no HTML preview, no per-template test send.
### Sending path and budgets
- email/index.ts:66-87 getEmailProvider: store Resend key or Cloudflare EMAIL binding, else platform Brevo (index.ts:40-59, sender "{store} via Storepier", reply-to = store's from).
- email/dailyCap.ts: global 250/day (:12), reserve 50 for order+auth (:57), shared per-store max 40/day (:59), plan emails 100/1000/10000 (config/plans.json:6-14) min'd with 40. Over cap → outbox queue (queue.ts). Platform mail (operator) email/platform.ts.
- auth/authMail.ts picks store vs platform provider for codes.
### Theme system
- themes/essentials/theme.json settings_schema: color_brand, color_brand_hover, color_accent, color_ink, color_paper, color_surface, font_body, font_heading (ids → system stacks only), radius 0-16px, logo (image). tokens.css also has --color-line, --color-muted, --color-on-brand.
- features/theme/vars.ts:24-58 already validates (hex only, font ids → manifest stacks, clamp ranges). Live install: features/theme/installs.ts (THEME_LIVE_SQL :16, themeImageKey :148), theme/db.ts.
- Header logo comes from settings logo_image_key (settings/db.ts:44,227; storefront/shell.ts:52-54 via mediaUrl), separate from the theme 'logo' field — two logo sources.
- Admin: pages/app/theme.astro, theme/editor.astro (section editor), preview.astro, versions.astro.
- Handoff BACKLOG.md:73 lists "Customer emails" admin page as NOT redesigned. Booking email mockups exist (PAGES.md:108-110).

## 2. Established practice (sources)
- Shopify: one "Customize email template" for ALL templates: logo + logo size + accent colour; per-template content edit; Preview; Send test email (to the admin's own address); Revert to default. https://help.shopify.com/en/manual/fulfillment/setup/notifications/customizing-notification-template
- WooCommerce 9.8+: Email template = logo, logo width, header alignment, email-safe font, footer text; Colour palette with **"Sync with theme"** (accent, email bg, content bg, heading/text, secondary text); preview desktop/mobile per email type + send test to any address. https://woocommerce.com/document/configuring-woocommerce-settings/emails/ , https://github.com/woocommerce/woocommerce/discussions/54779
- Klaviyo brand library: logo, colours, fonts, buttons, social links; email defaults per header/body/footer; logo_max_width default 160. https://help.klaviyo.com/hc/en-us/articles/4403537778331 , https://developers.klaviyo.com/en/reference/get_brand_email_default
- Fonts: @font-face ~24% support; Outlook ignores remote fonts and falls to Times New Roman unless mso-font-alt / mso-generic-font-family set; always full fallback stack + explicit line-height. https://www.caniemail.com/features/css-at-font-face/ , https://www.hteumeuleu.com/2019/today-I-learned-about-mso-generic-font-family/ , https://email-dev.com/web-fonts-in-email/
- Dark mode: color-scheme meta only Apple Mail/Gmail (Gmail: "light only" for Google accounts); solid buttons, logo on a controlled light badge or light/dark pair. https://www.caniemail.com/features/html-meta-color-scheme/ , https://emailmarkup.org/en/blog/2026/gmail-app-dark-mode-update/ , https://mailchimp.com/help/design-emails-dark-mode/
- Engines: MJML cannot run on Workers (Node-only; compile at build). React Email render works on workerd but adds 0.35-2 MB to the bundle. https://mailysend.com/guides/templates-handlebars-mjml , https://github.com/resend/react-email/issues/3556 => keep the existing hand-written table templates (already Outlook-safe), no new dependency.

## 3. Design (decided)
### 3.1 Email brand = theme tokens, automatically ("Sync with theme" ON by default)
New pure module email/emailTheme.ts: `resolveEmailTheme(manifest, liveSettings, storeSettings, imageBase) → EmailTheme`. PALETTE becomes DEFAULT_EMAIL_THEME; emailShell/emailButton/emailLabel/emailItemsTable/all builders take `theme`.
| Email token | From theme | Rule |
|---|---|---|
| button bg, heading accent, links-in-buttons | color_brand | hex only (vars.ts cssValue) |
| button text | computed | white or #111827, whichever has WCAG contrast ≥ 4.5 with brand (tokens.css --color-on-brand idea) |
| body text | color_ink | if contrast with card < 4.5 → #1f2937 |
| link | color_accent | contrast guard vs card, else brand/ink |
| outer bg | color_paper | |
| card bg | color_surface | dark surfaces (luminance < 0.4) forced to #ffffff: emails stay light (dark-mode clients invert unpredictably) |
| muted, line | derived | mix of ink/paper (fixed ratios), contrast-checked |
| heading font / body font | font_heading / font_body ids | map to email-safe stacks (system-serif → Georgia, 'Times New Roman', serif; system-sans → -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif). Future web fonts: name first, then category fallback, plus mso-font-alt; never <link>/@import |
| radius | radius | clamp 0-12px on card and button (Outlook shows square, acceptable) |
| logo | settings logo_image_key (same as storefront header), else theme logo | absolute URL (mediaUrl), PNG/JPG/WebP only (no SVG), width 160 default, 80-240, alt = store name; none → store name wordmark in heading font |
Also: hidden preheader span, `<meta name="color-scheme" content="light only">` + supported-color-schemes, role="presentation" tables, 600px max, bulletproof table button, explicit line-heights, text/plain part kept. Optional overrides (when sync is OFF): accent colour, button style (filled/outline), logo width, header align (left/centre), footer text. Validation same as vars.ts: nothing stored is ever interpolated raw into CSS.
### 3.2 Per-template editor (extends the existing wording editor, not a rewrite)
- Fields per template: subject, **preheader (new)**, heading, intro, button label, footer note; merge-tag chips (existing tags per spec); plain text with line breaks, never HTML (keeps existing XSS rule).
- Order content blocks (items table, totals, address, tracking) stay system-rendered: owners reorder nothing in v1 (Shopify-style safety; no drag builder).
- Live preview = the real server HTML in a sandboxed `<iframe srcdoc>` with sample data, desktop (600) / mobile (375) toggle, debounced POST to a preview endpoint that calls the same builders (what you see is what is sent).
- Send test: to the signed-in admin's own address (Shopify rule, stops abuse of the shared Brevo account), subject prefixed "[Test]", category 'other' so it uses the store's budget, 5 per 10 min per store.
- Reset: per part (exists) + "Reset whole email" + brand "Re-sync with theme".
- Customizable: order confirmation, shipped, refunds, new order link, (later) order cancelled, delivered, lead/booking visitor mails.
- Theme-only, wording LOCKED: sign-in code (code + link block + expiry), password changed, admin invite/login, operator mails (platform brand, never store theme), owner new-order notification (subject only editable later). Customer sign-in code: only intro + footer note editable; code, expiry and security lines are fixed.
### 3.3 Admin UI
- Must follow the approved handoff (C:\dev\grok-bot-assets\tulid\storepier\design\handoff, tokens.css, B Counter + C Ledger density); Designer mockups first, ui-ux-design-system-review + design-build-lessons; rounds touching HTML/CSS/JS load modern-web-guidance first (plan.md §7 rule).
- Screens to mock: 1) Emails list (templates grouped Orders / Account / Locked, status "Default / Edited", last edited); 2) Email brand panel (Sync with theme toggle, logo, accent, button style, header align, footer text, live preview); 3) Template editor (form left, preview right, desktop/mobile toggle, Send test, Reset); mobile layout of 3.

## 4. Rounds and placement
| Round | Job | Migration | Est. |
|---|---|---|---|
| E1 | Email theme engine: emailTheme.ts + thread theme through layout.ts and every builder (outbox resolves theme once per tenant per run); route the live code mail (flow.ts:274) and password-changed mail through the shell (store theme for customer/admin, platform brand for operator); customer code mail uses customer_sign_in wording; delete dead requestLogin/loginLink duplication; themed test email; preheader + color-scheme meta. Tests: brand hex in button, contrast fallbacks, bad values ignored, logo URL absolute, no-theme = today's PALETTE byte-identical. | none | ~15 min active, ~20 total |
| E2 | Backend for editor: migration (email_brand table: tenant_id PK, sync_theme, accent, button_style, logo_width, header_align, footer_text; email_wording.preheader column); preview API (renders real HTML with sample data); test-send API (own address, rate limited, budgeted); reset-whole-email. | yes (0015/0016 depending on R5a) | ~15/20 min |
| D-E | Designer mockups for the 3 screens (no code); Mau approves | — | Designer task |
| E3 | Admin UI build to the approved mockups: /app/emails list, brand panel, template editor with iframe preview desktop/mobile, send test, resets; e2e spec for edit → preview → reset | none | ~20/25 min |
Placement: R5a (running) → **E1** → R5b → R5c → E2 → (D-E runs in parallel from now) → E3 → R6…R11.
GFG gate: E1 is required before moving Go Fitness Gear (its customers will receive order confirmations/shipping mails; today they would get Storepier's grey default with no logo). E2+E3 should land before GFG too so the owner can edit without us; the existing wording editor is a fallback if GFG moves first. Missing order emails for GFG parity (order cancelled, delivered, abandoned checkout) belong in the business/ecommerce gap list, not these rounds.

## 5. For Mau
- Only one real business call: "Sent via Storepier" footer line on Free plan (Shopify shows "Powered by Shopify" unless Plus). Default if he says nothing: show a small "Powered by Storepier" line on Free, hide on Starter/Growth.
