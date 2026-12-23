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

function mark(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-ve-section]')) {
    if (selected !== null && el.dataset.veSection === selected) el.setAttribute('data-ve-selected', '');
    else el.removeAttribute('data-ve-selected');
  }
}

function addStyle(): void {
  const style = document.createElement('style');
  style.setAttribute('data-ve-style', '');
  style.textContent =
    '[data-ve-section]{cursor:pointer}' +
    '[data-ve-section]:hover{outline:2px solid #5b9a7c;outline-offset:-2px}' +
    '[data-ve-section][data-ve-selected]{outline:2px solid #14532d;outline-offset:-2px}';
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
