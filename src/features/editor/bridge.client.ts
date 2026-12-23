import { isEditorMessage, sameOrigin, type PreviewMessage } from './bridge';

/**
 * The preview side of the visual editor (M8C-B). Served ONLY on preview pages (index.astro and PageDocument.astro render
 * <PreviewBridge /> when Astro.locals.themePreview is set); shoppers never get it.
 *
 * It does nothing unless the page is inside the editor's iframe, and it accepts messages only from the parent window on
 * its own origin: swap in the sections the server rendered, replace the theme variables, outline a section. A click in a
 * section is reported to the editor instead of following a link.
 */

const framed = window.parent !== window;

function post(message: PreviewMessage): void {
  window.parent.postMessage(message, location.origin);
}

function sections(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-ve-root]');
}

let selected: string | null = null;

/** "product-grid" -> "Product grid": the placeholder's name for a section that rendered nothing. */
function sectionLabel(type: string | undefined): string {
  const words = (type ?? 'section').replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function mark(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-ve-section]')) {
    if (selected !== null && el.dataset.veSection === selected) el.setAttribute('data-ve-selected', '');
    else el.removeAttribute('data-ve-selected');
    // A section with nothing to show (no categories yet, no newsletter address) renders no markup, so it would be a
    // zero-height strip that cannot be seen or clicked. Give it a plain placeholder in the editor only.
    if (el.children.length === 0 && !el.textContent?.trim()) {
      el.setAttribute('data-ve-empty', '');
      el.setAttribute('data-ve-label', sectionLabel(el.dataset.veType));
    } else {
      el.removeAttribute('data-ve-empty');
      el.removeAttribute('data-ve-label');
    }
  }
}

function addStyle(): void {
  const style = document.createElement('style');
  style.setAttribute('data-ve-style', '');
  style.textContent =
    '[data-ve-section]{cursor:pointer}' +
    '[data-ve-section]:hover{outline:2px solid #5b9a7c;outline-offset:-2px}' +
    '[data-ve-section][data-ve-selected]{outline:2px solid #14532d;outline-offset:-2px}' +
    // A theme may pull its LAST band into the footer with a negative bottom margin (GFG: .gfg-benefits:last-child). In the
    // editor every section sits in its own wrapper, so each band is "last" and that pull drags the empty placeholder up
    // over it. Cancel the pull only on the section directly above a placeholder; other spacing is left as the theme has it.
    '[data-ve-section]:has(+[data-ve-section][data-ve-empty])>:last-child{margin-bottom:0!important}' +
    '[data-ve-section][data-ve-empty]{position:relative;clear:both;display:flex;align-items:center;justify-content:center;min-height:88px;margin:24px 16px;' +
    'border:1px dashed #9aa5a0;border-radius:8px;background:#f4f6f5;color:#55605b;font:500 13px/1.4 system-ui,sans-serif;text-align:center}' +
    '[data-ve-section][data-ve-empty]::before{content:attr(data-ve-label) " \\2014  nothing to show yet"}';
  document.head.appendChild(style);
}

function setVars(css: string): void {
  let style = document.querySelector<HTMLStyleElement>('style[data-ve-vars]');
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('data-ve-vars', '');
    document.head.appendChild(style);
  }
  style.textContent = css;
}

if (framed) {
  addStyle();
  mark();

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !sameOrigin(event.origin, location.origin) || !isEditorMessage(event.data)) return;
    const message = event.data;
    if (message.type === 've:render') {
      const target = sections();
      if (target) target.innerHTML = message.html;
      setVars(message.varsCss);
      mark();
    } else {
      selected = message.id;
      mark();
      if (message.scroll && message.id !== null) {
        document.querySelector(`[data-ve-section="${message.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  });

  document.addEventListener(
    'click',
    (event) => {
      const section = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ve-section]') : null;
      if (!section?.dataset.veSection) return;
      event.preventDefault();
      event.stopPropagation();
      selected = section.dataset.veSection;
      mark();
      post({ type: 've:select', id: selected });
    },
    true,
  );

  post({ type: 've:ready' });
}
