/**
 * The popup's stylesheet, emitted inline beside the popup markup (StorePopup.astro) and by the Admin preview.
 *
 * Self-contained on purpose. A popup is the one storefront control whose look is chosen by the owner (colours) and not
 * by the theme, and it must look the same in all five themes, so it uses no theme token and no utility class that a
 * theme's stylesheet might not generate. Typeface and size are inherited from the page. It is emitted only on pages
 * that have a popup to show.
 *
 * Layout: both layouts are `position: fixed`, so showing one moves nothing (no layout shift). The page behind is not
 * scroll-locked (no `overflow: hidden` on the body), because removing the scrollbar makes the page jump sideways;
 * `overscroll-behavior: contain` keeps a scroll inside the dialog from also scrolling the page.
 *
 * Touch targets: the close button and every control are 44px or taller. Motion respects prefers-reduced-motion.
 */
export const POPUP_CSS = `
.sp-root{position:fixed;z-index:60;font-family:inherit;line-height:1.5;-webkit-text-size-adjust:100%}
.sp-root *,.sp-root *::before,.sp-root *::after{box-sizing:border-box}
.sp-root [hidden]{display:none!important}
.sp-modal{inset:0;display:flex;align-items:center;justify-content:center;padding:16px}
.sp-slide{right:16px;bottom:16px;left:16px;display:flex;justify-content:flex-end;pointer-events:none}
.sp-backdrop{position:absolute;inset:0;background:rgba(0,0,0,.55)}
.sp-dialog{position:relative;width:100%;max-width:440px;max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain;border-radius:12px;background:var(--sp-bg);color:var(--sp-fg);box-shadow:0 20px 50px rgba(0,0,0,.35);pointer-events:auto}
.sp-slide .sp-dialog{max-width:360px}
.sp-dialog:focus{outline:none}
.sp-dialog:focus-visible{outline:2px solid var(--sp-fg);outline-offset:-4px}
.sp-close{position:absolute;top:8px;right:8px;z-index:1;display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:var(--sp-bg);color:var(--sp-fg);font:inherit;font-size:28px;line-height:1;cursor:pointer;opacity:.85}
.sp-close:hover{opacity:1}
.sp-close:focus-visible,.sp-btn:focus-visible,.sp-input:focus-visible,.sp-success:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.sp-img{display:block;width:100%;height:auto;max-height:220px;object-fit:cover;border-radius:12px 12px 0 0}
.sp-content{padding:24px}
.sp-heading{margin:0 40px 8px 0;font-size:1.375rem;line-height:1.25;font-weight:700;color:inherit}
.sp-body{margin:0 0 16px;font-size:.9375rem;white-space:pre-line}
.sp-heading:last-child,.sp-body:last-child{margin-bottom:0}
.sp-btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border:0;border-radius:8px;background:var(--sp-fg);color:var(--sp-bg);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.sp-btn[disabled]{opacity:.6;cursor:default}
.sp-form{display:flex;flex-direction:column;gap:12px}
.sp-ts{margin:8px 0 0;min-height:65px}
.sp-label{font-size:.875rem;font-weight:600}
.sp-input{width:100%;min-height:44px;padding:0 12px;border:1px solid currentColor;border-radius:8px;background:transparent;color:inherit;font:inherit}
.sp-input::placeholder{color:inherit;opacity:.6}
.sp-error,.sp-success{margin:0;font-size:.9375rem;font-weight:600}
.sp-hp{position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden}
.sp-preview .sp-root{position:absolute;pointer-events:none}
.sp-preview .sp-dialog,.sp-preview .sp-close{pointer-events:none}
@keyframes sp-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:no-preference){.sp-dialog{animation:sp-in .2s ease-out}}
`.trim();
