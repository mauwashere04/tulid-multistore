/**
 * One styled confirmation for every destructive or irreversible admin action, replacing the browser's native
 * `window.confirm()` (which cannot be styled, looks different in every browser and is suppressed in some embedded views).
 *
 * Markup stays declarative: put `data-confirm="Message"` on a `<form>` (asked on submit) or on a submit button / link
 * (asked on click). Optional: `data-confirm-title`, `data-confirm-label` (the action button's text) and
 * `data-confirm-tone="primary"` for a non-destructive action (the default is the red destructive button).
 * Without JavaScript the form simply posts, exactly as it did when the old inline `onsubmit` handlers were skipped.
 *
 * The dialog is the same `.dialog` look as Admin's other dialogs (sp.css), so it needs no CSS of its own.
 */

export interface ConfirmOptions {
  message: string;
  title: string;
  label: string;
  tone: 'danger' | 'primary';
}

type Dataset = Record<string, string | undefined>;

/** Reads a `data-confirm*` attribute set into dialog options. Returns null when the element asks for no confirmation. */
export function confirmOptions(dataset: Dataset): ConfirmOptions | null {
  const message = dataset.confirm?.trim();
  if (!message) return null;
  return {
    message,
    title: dataset.confirmTitle?.trim() || 'Are you sure?',
    label: dataset.confirmLabel?.trim() || 'Confirm',
    tone: dataset.confirmTone === 'primary' ? 'primary' : 'danger',
  };
}

/** Shows the dialog and resolves true on confirm, false on Cancel, Esc or a click on the backdrop. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog sp-confirm';
    dialog.setAttribute('aria-labelledby', 'sp-confirm-title');
    dialog.setAttribute('aria-describedby', 'sp-confirm-message');

    const head = document.createElement('div');
    head.className = 'card-h';
    const title = document.createElement('h2');
    title.id = 'sp-confirm-title';
    title.textContent = options.title;
    head.appendChild(title);

    const body = document.createElement('div');
    body.className = 'card-b';
    const message = document.createElement('p');
    message.id = 'sp-confirm-message';
    message.style.margin = '0';
    message.textContent = options.message;
    body.appendChild(message);

    const foot = document.createElement('div');
    foot.className = 'card-f';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-s';
    cancel.textContent = 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = options.tone === 'primary' ? 'btn btn-p' : 'btn btn-dd';
    ok.textContent = options.label;
    foot.appendChild(cancel);
    foot.appendChild(ok);

    // appendChild, not append(): the Workers typings give Element.append a different signature (see editor.client.ts).
    dialog.appendChild(head);
    dialog.appendChild(body);
    dialog.appendChild(foot);

    let answer = false;
    ok.addEventListener('click', () => {
      answer = true;
      dialog.close();
    });
    cancel.addEventListener('click', () => dialog.close());
    // A click on the backdrop lands on the <dialog> itself, not on its content.
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      // Plain focus() scrolls a sticky header's control to the top of the page; the page must stay where it is.
      previous?.focus({ preventScroll: true });
      resolve(answer);
    });

    document.body.appendChild(dialog);
    dialog.showModal();
    // Cancel is the safe default for a destructive question.
    cancel.focus();
  });
}

/**
 * Wires every `[data-confirm]` form and button on the page, now and later (one delegated listener each, installed once).
 * After a "yes" the original submit is replayed with the original submitter, so the button's name/value still post.
 */
export function installConfirmHandlers(): void {
  const flag = '__spConfirmInstalled';
  const host = window as unknown as Record<string, boolean>;
  if (host[flag]) return;
  host[flag] = true;

  const approved = new WeakSet<Element>();

  document.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      if (approved.has(form)) {
        approved.delete(form);
        return;
      }
      // A confirmation on the submitting button wins over one on the form.
      const submitter = event.submitter instanceof HTMLElement ? event.submitter : null;
      const options = confirmOptions((submitter?.dataset.confirm ? submitter.dataset : form.dataset) as Dataset);
      if (!options) return;
      event.preventDefault();
      void confirmDialog(options).then((yes) => {
        if (!yes) return;
        approved.add(form);
        form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
      });
    },
    true,
  );

  // A [data-confirm] link or non-submit control (a submit button is handled by the submit listener above, so the form's
  // validation still runs first and a refusal is not asked about twice).
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-confirm]') : null;
      if (!target || target instanceof HTMLFormElement) return;
      if (target instanceof HTMLButtonElement && target.type === 'submit' && target.form) return;
      if (target instanceof HTMLInputElement && target.type === 'submit' && target.form) return;
      if (approved.has(target)) {
        approved.delete(target);
        return;
      }
      const options = confirmOptions(target.dataset as Dataset);
      if (!options) return;
      event.preventDefault();
      void confirmDialog(options).then((yes) => {
        if (!yes) return;
        approved.add(target);
        target.click();
      });
    },
    true,
  );
}
