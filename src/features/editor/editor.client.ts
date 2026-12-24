import { mediaUrl } from '../media/url';
import { LINK_ERROR, isAllowedLink } from '../theme/links';
import { isPreviewMessage, sameOrigin, type EditorMessage } from './bridge';
import { VE_FETCH_HEADER, VE_FETCH_VALUE, isContentReply } from './contentReply';
import {
  addSection,
  canRedo,
  canUndo,
  cloneDoc,
  createHistory,
  duplicateSection,
  isDirty,
  newSectionId,
  record,
  redo,
  removeSection,
  savesAsForm,
  setName,
  setSectionField,
  setSetting,
  shiftSection,
  undo,
  type EditorAdapter,
  type EditorDoc,
  type EditorSection,
  type EditorValue,
  type History,
} from './state';

/**
 * The visual editor's browser controller (M8C part B). It enhances the server-rendered form: the form still posts
 * without it. It keeps the document in memory (state.ts), mirrors every control into it, and:
 *
 *   - shows the list, one section's settings or the add-section picker in the left panel,
 *   - renders the storefront live: after 300 ms of quiet it POSTs the document to the preview endpoint and hands the
 *     returned HTML to the preview frame (bridge.ts). Answers older than the latest request are dropped. If the
 *     endpoint cannot render, it saves the draft and reloads only the frame,
 *   - saves as JSON 1500 ms after the last change, on Ctrl+S and before publishing, and keeps 50 undo steps.
 *
 * Pages and blog posts (M8C part C) use the same script with three differences. They are saved on their live row, so
 * there is no autosave: Save, Ctrl+S and "Save and publish" do it. They save by posting the editor's own form (the same
 * fields the plain page posts, so the same validation runs) with `X-Requested-With: ve-fetch` and read the JSON answer.
 * And the controls inside `[data-ve-meta]` (title, slug, layout, Published, search and sharing, and for a post the
 * excerpt, cover and date) are saved with the form but are not part of the undo history.
 *
 * Nothing here waits on the server while the owner types.
 */

export interface EditorBoot {
  adapter: EditorAdapter;
  installId: string;
  doc: EditorDoc;
  imageBase: string;
  /** The store's path prefix ('/s/<slug>' in path mode). Thumbnails set from script are not rewritten by the middleware. */
  storeBase?: string;
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
type Screen = 'list' | 'settings' | 'add' | 'meta';
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

interface SaveReply {
  ok: boolean;
  published: boolean;
  errors: string[];
  /** Form field name -> message for each field the server refused (a bad link). Nothing was saved. */
  fields?: Record<string, string>;
  redirect: string | null;
}

export const RENDER_DEBOUNCE_MS = 300;
export const AUTOSAVE_MS = 1500;

const STATE_TEXT: Record<SaveState, string> = {
  saved: 'Saved',
  dirty: 'Unsaved changes',
  saving: 'Saving...',
  error: 'Could not save. Retry',
};

const isControl = (el: unknown): el is Control =>
  el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;

/** Form controls under `scope`. (Not `querySelectorAll<Control>`: a select's `remove(index)` clashes with the Workers `Element` typing.) */
const controlsIn = (scope: Pick<Element, 'querySelectorAll'>, selector = 'input, select, textarea'): Control[] => {
  const out: Control[] = [];
  for (const el of scope.querySelectorAll(selector)) if (isControl(el)) out.push(el);
  return out;
};

export function startEditor(root: HTMLFormElement, boot: EditorBoot): void {
  const { adapter, installId, imageBase, storeBase = '' } = boot;
  const foundSide = root.querySelector<HTMLElement>('[data-ve-side]');
  const foundList = root.querySelector<HTMLElement>('[data-ve-list]');
  const foundFrame = root.querySelector<HTMLIFrameElement>('iframe');
  if (!foundSide || !foundList || !foundFrame) return;
  // Re-declared with plain types so the guard also holds inside the functions below.
  const side: HTMLElement = foundSide;
  const list: HTMLElement = foundList;
  const frame: HTMLIFrameElement = foundFrame;

  let history: History<EditorDoc> = createHistory(cloneDoc(boot.doc));
  let saved: EditorDoc = cloneDoc(boot.doc);
  let state: SaveState = 'saved';
  const asForm = savesAsForm(adapter);
  /** True when a control in `[data-ve-meta]` (a page's title, slug, layout, ...) changed since the last save. */
  let metaDirty = false;
  const dirty = () => isDirty(saved, doc()) || metaDirty;
  let selectedId: string | null = null;
  const urls = new Map<string, string>();

  const doc = () => history.present;
  const items = () => [...list.querySelectorAll<HTMLElement>(':scope > li[data-section-item]')];
  const idOf = (li: HTMLElement) => li.dataset.sectionId ?? '';
  const typeFor = (type: string) => adapter.sectionTypes.find((t) => t.type === type);

  // ---- status, undo buttons, notices ----

  const savedEl = root.querySelector<HTMLElement>('[data-ve-saved]');
  const undoBtn = root.querySelector<HTMLButtonElement>('[data-ve-undo]');
  const redoBtn = root.querySelector<HTMLButtonElement>('[data-ve-redo]');
  const noticeEl = root.querySelector<HTMLElement>('[data-ve-notice]');

  function notice(messages: string[] | undefined): void {
    if (!noticeEl) return;
    const text = (messages ?? []).join(' ');
    noticeEl.textContent = text;
    noticeEl.hidden = text === '';
  }

  // ---- link fields: a bad link blocks Save and Publish, and says so on the field itself ----

  const linkControls = (): Control[] => controlsIn(root, '[data-link]');
  const invalidLinks = (): Control[] => linkControls().filter((el) => el.getAttribute('aria-invalid') === 'true');
  const NOT_SAVED = `Not saved. Fix the highlighted link: ${LINK_ERROR}.`;

  /** Mark (or clear) one link field: aria-invalid, a visible message and aria-describedby pointing at it. */
  function setInvalid(el: Control, message: string | null): void {
    const id = `${el.name}-err`;
    let msg = root.querySelector<HTMLElement>(`[id="${id}"]`);
    if (message) {
      if (!msg) {
        msg = document.createElement('span');
        msg.id = id;
        msg.className = 'err';
        msg.setAttribute('role', 'alert');
        el.insertAdjacentElement('afterend', msg);
      }
      msg.textContent = message;
      el.setAttribute('aria-invalid', 'true');
      el.setAttribute('aria-describedby', id);
    } else {
      msg?.remove();
      el.removeAttribute('aria-invalid');
      el.removeAttribute('aria-describedby');
    }
    // Publish cannot be reached while any link is wrong.
    const gate = invalidLinks().length > 0;
    for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-open-publish]')) {
      btn.disabled = gate;
      btn.title = gate ? 'Fix the highlighted link before publishing' : '';
    }
  }

  /** Check one link field in the browser (the server checks again on every save). */
  function checkLink(el: Control): boolean {
    const ok = isAllowedLink(el.value);
    setInvalid(el, ok ? null : LINK_ERROR);
    return ok;
  }

  function revalidateLinks(): void {
    for (const el of linkControls()) checkLink(el);
  }

  /** Show the server's per-field refusals and move focus to the first. */
  function applyFieldErrors(fields: Record<string, string>): void {
    let first: Control | null = null;
    for (const [name, message] of Object.entries(fields)) {
      const el = controlsIn(root, `[name="${name}"]`)[0];
      if (!el) continue;
      setInvalid(el, message);
      first ??= el;
    }
    first?.focus();
  }

  function setState(next: SaveState, messages?: string[]): void {
    state = next;
    if (savedEl) {
      savedEl.textContent = STATE_TEXT[next];
      savedEl.dataset.state = next;
      savedEl.tabIndex = next === 'error' ? 0 : -1;
    }
    if (next === 'error') notice(messages?.length ? messages : ['Your changes are not saved yet.']);
  }

  function syncHistoryButtons(): void {
    if (undoBtn) undoBtn.disabled = !canUndo(history);
    if (redoBtn) redoBtn.disabled = !canRedo(history);
  }

  // ---- saving ----

  let saveTimer = 0;
  let chain: Promise<boolean> = Promise.resolve(true);

  const post = (url: string, body: unknown, signal?: AbortSignal) =>
    fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });

  /** A page or post is saved by posting the editor's own form: the same fields, and so the same checks, as the plain page. */
  async function postContent(op: 'save' | 'publish'): Promise<ReturnType<typeof readReply>> {
    const form = new FormData(root);
    form.set('_op', op);
    const res = await fetch(adapter.saveUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { [VE_FETCH_HEADER]: VE_FETCH_VALUE, Accept: 'application/json' },
      body: form,
    });
    return readReply(res.ok ? await res.json().catch(() => null) : null);
  }

  const readReply = (value: unknown) => (isContentReply(value) ? value : null);

  /** What the server settled on after a save: the slug it kept or made, and whether the page is now visible. */
  function applyReply(data: NonNullable<ReturnType<typeof readReply>>): void {
    const slugEl = root.querySelector<HTMLInputElement>('[data-ve-meta] input[name="slug"]');
    if (slugEl && data.slug) slugEl.value = data.slug;
    const published = root.querySelector<HTMLInputElement>('input[name="published"]');
    if (published && data.published !== null) {
      published.checked = data.published;
      syncPublishedText();
    }
  }

  /** The words under the Published switch follow the switch ("Visible to shoppers" or "Hidden draft"). */
  function syncPublishedText(): void {
    const input = root.querySelector<HTMLInputElement>('input[name="published"]');
    const text = root.querySelector<HTMLElement>('[data-ve-pub-status]');
    if (input && text) text.textContent = (input.checked ? text.dataset.on : text.dataset.off) ?? '';
  }

  async function doSaveContent(): Promise<boolean> {
    const snapshot = cloneDoc(doc());
    setState('saving');
    const metaAtSend = metaDirty;
    metaDirty = false;
    try {
      const data = await postContent('save');
      if (!data || !data.ok) {
        metaDirty = metaDirty || metaAtSend;
        setState('error', data?.errors);
        return false;
      }
      saved = snapshot;
      applyReply(data);
      notice(data.warnings);
      setState(dirty() ? 'dirty' : 'saved');
      // The title, layout, cover or search fields can change how the page looks: show the saved page again.
      if (metaAtSend || reloadOnly) reloadFrame();
      return true;
    } catch {
      metaDirty = metaDirty || metaAtSend;
      setState('error');
      return false;
    }
  }

  async function doSave(): Promise<boolean> {
    const snapshot = cloneDoc(doc());
    if (!dirty() && state !== 'error') return true;
    if (asForm) return doSaveContent();
    // A link the editor already knows is wrong is not posted at all: the server would refuse it, and nothing is saved.
    if (invalidLinks().length > 0) {
      setState('error', [NOT_SAVED]);
      if (savedEl) savedEl.textContent = 'Not saved';
      return false;
    }
    setState('saving');
    try {
      const res = await post(adapter.saveUrl, { install: installId, op: 'save', doc: snapshot });
      const data = (await res.json().catch(() => null)) as SaveReply | null;
      if (!res.ok || !data?.ok) {
        if (data?.fields) applyFieldErrors(data.fields);
        setState('error', data?.errors);
        if (data?.fields && savedEl) savedEl.textContent = 'Not saved';
        return false;
      }
      saved = snapshot;
      notice(data.errors);
      setState(isDirty(saved, doc()) ? 'dirty' : 'saved');
      if (state === 'dirty') scheduleSave();
      return true;
    } catch {
      setState('error');
      return false;
    }
  }

  function saveNow(): Promise<boolean> {
    window.clearTimeout(saveTimer);
    chain = chain.then(doSave, doSave);
    return chain;
  }

  function scheduleSave(): void {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void saveNow(), AUTOSAVE_MS);
  }

  async function publish(): Promise<void> {
    window.clearTimeout(saveTimer);
    await chain;
    // Publishing is blocked while a link field is wrong.
    if (invalidLinks().length > 0) {
      setState('error', [NOT_SAVED]);
      if (savedEl) savedEl.textContent = 'Not saved';
      root.querySelector<HTMLDialogElement>('#publish-dialog')?.close();
      invalidLinks()[0]?.focus();
      return;
    }
    setState('saving');
    if (asForm) {
      // "Save and publish": the server publishes, then the page reloads on its saved state, as the plain form did.
      try {
        const data = await postContent('publish');
        if (data?.ok && data.redirect.startsWith('/')) {
          saved = cloneDoc(doc());
          metaDirty = false;
          setState('saved');
          location.assign(data.redirect);
          return;
        }
        setState('error', data?.errors);
      } catch {
        setState('error');
      }
      return;
    }
    try {
      const res = await post(adapter.saveUrl, { install: installId, op: 'publish', doc: cloneDoc(doc()) });
      const data = (await res.json().catch(() => null)) as SaveReply | null;
      if (res.ok && data?.ok && data.redirect?.startsWith('/')) {
        saved = cloneDoc(doc());
        setState('saved');
        location.assign(data.redirect);
        return;
      }
      if (data?.fields) applyFieldErrors(data.fields);
      setState('error', data?.errors);
      if (data?.fields && savedEl) savedEl.textContent = 'Not saved';
    } catch {
      setState('error');
    }
    root.querySelector<HTMLDialogElement>('#publish-dialog')?.close();
  }

  // ---- live preview ----

  let ready = false;
  let latest: EditorMessage | null = null;
  let seq = 0;
  let renderTimer = 0;
  let inflight: AbortController | null = null;
  let reloadOnly = false;

  function send(message: EditorMessage): void {
    if (message.type === 've:render') latest = message;
    if (!ready) return;
    frame?.contentWindow?.postMessage(message, location.origin);
  }

  function reloadFrame(): void {
    ready = false;
    frame?.contentWindow?.location.reload();
  }

  async function render(): Promise<void> {
    const mine = ++seq;
    inflight?.abort();
    if (reloadOnly) {
      // A page or post is live as soon as it is saved, so only an explicit Save reloads its preview.
      if (asForm) return;
      if (await saveNow()) reloadFrame();
      return;
    }
    const controller = new AbortController();
    inflight = controller;
    try {
      const res = await post(adapter.renderUrl, { kind: adapter.kind, id: installId, ...doc() }, controller.signal);
      if (!res.ok) throw new Error(`render ${res.status}`);
      const data = (await res.json()) as { html?: unknown; varsCss?: unknown };
      if (mine !== seq) return; // a newer request was sent: this answer is stale
      if (typeof data.html !== 'string' || typeof data.varsCss !== 'string') throw new Error('render shape');
      send({ type: 've:render', html: data.html, varsCss: data.varsCss });
    } catch {
      if (controller.signal.aborted || mine !== seq) return;
      // The server could not render a fragment: save the draft and reload only the preview frame from now on.
      reloadOnly = true;
      if (asForm) {
        notice(['The live preview is not available. Save to see your changes in the preview.']);
        return;
      }
      if (await saveNow()) reloadFrame();
    }
  }

  function scheduleRender(): void {
    window.clearTimeout(renderTimer);
    renderTimer = window.setTimeout(() => void render(), RENDER_DEBOUNCE_MS);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow || !sameOrigin(event.origin, location.origin) || !isPreviewMessage(event.data)) return;
    if (event.data.type === 've:ready') {
      ready = true;
      if (!reloadOnly && latest) send(latest);
      if (selectedId) send({ type: 've:highlight', id: selectedId });
    } else {
      select(event.data.id, false);
    }
  });

  // ---- controls <-> document ----

  function fieldOf(name: string, li: HTMLElement | null): { sectionId: string | null; fieldId: string; isKey: boolean } | null {
    const isKey = name.endsWith('__key');
    const base = isKey ? name.slice(0, -5) : name;
    if (li) {
      const sid = idOf(li);
      const prefix = `sec_${sid}_`;
      return base.startsWith(prefix) ? { sectionId: sid, fieldId: base.slice(prefix.length), isKey } : null;
    }
    return base.startsWith('s_') ? { sectionId: null, fieldId: base.slice(2), isKey } : null;
  }

  const skip = (el: Control) =>
    (el instanceof HTMLInputElement && el.type === 'file') ||
    el.name === '' ||
    el.name.endsWith('__remove') ||
    el.name === 'order' ||
    el.name.startsWith('type_') ||
    el.name === 'add_type';

  function readControl(el: Control): EditorValue {
    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox') return el.checked;
      if (el.type === 'number') return el.value === '' ? null : Number(el.value);
      if (el.type === 'hidden') return el.value === '' ? null : el.value;
    }
    return el.value;
  }

  function writeControl(el: Control, value: EditorValue | undefined): void {
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = value === true;
    else el.value = value === null || value === undefined ? '' : String(value);
    const hex = el.closest('.sp-swatch')?.querySelector('.hex');
    if (hex) hex.textContent = el.value;
  }

  function syncImage(box: Element): void {
    const key = box.querySelector<HTMLInputElement>('[data-ve-key]')?.value ?? '';
    const thumb = box.querySelector<HTMLImageElement>('[data-ve-thumb]');
    if (thumb) {
      // A thumbnail that cannot load is hidden rather than left as an empty frame beside the button.
      if (!thumb.dataset.errorBound) {
        thumb.dataset.errorBound = '1';
        thumb.addEventListener('error', () => { thumb.hidden = true; });
      }
      if (key) thumb.src = urls.get(key) ?? mediaUrl(key, imageBase, storeBase);
      thumb.hidden = key === '';
      // Already failed before this script bound its listener (the server-rendered thumbnail 404'd).
      if (key && thumb.complete && thumb.naturalWidth === 0 && thumb.getAttribute('src')) thumb.hidden = true;
    }
    const pick = box.querySelector<HTMLElement>('[data-ve-pick]');
    const unpick = box.querySelector<HTMLElement>('[data-ve-unpick]');
    if (pick) pick.hidden = false;
    if (unpick) unpick.hidden = key === '';
  }

  function setSectionValues(li: HTMLElement, section: EditorSection): void {
    for (const el of controlsIn(li)) {
      if (skip(el)) continue;
      const field = fieldOf(el.name, li);
      if (field && Object.hasOwn(section.settings, field.fieldId)) writeControl(el, section.settings[field.fieldId]);
    }
    for (const box of li.querySelectorAll('[data-ve-image]')) syncImage(box);
  }

  function makeItem(section: EditorSection): HTMLElement | null {
    const tpl = [...list.querySelectorAll<HTMLTemplateElement>(':scope > template[data-ve-template]')].find(
      (t) => t.dataset.veTemplate === section.type,
    );
    if (!tpl) return null;
    const li = document.createElement('li');
    li.className = 've-item';
    li.setAttribute('data-section-item', '');
    li.dataset.sectionId = section.id;
    li.dataset.sectionType = section.type;
    li.innerHTML = tpl.innerHTML.replaceAll('__ID__', section.id);
    return li;
  }

  /** Make the controls match `d`: add, remove and reorder rows, and set every value. */
  function applyDoc(d: EditorDoc): void {
    const have = new Map(items().map((li) => [idOf(li), li]));
    const wanted = new Set(d.sections.map((s) => s.id));
    for (const [id, li] of have) if (!wanted.has(id)) li.remove();
    const ordered: HTMLElement[] = [];
    let created = false;
    for (const section of d.sections) {
      let li = have.get(section.id) ?? null;
      if (!li) {
        li = makeItem(section);
        if (!li) continue;
        created = true;
      }
      setSectionValues(li, section);
      ordered.push(li);
    }
    if (created || ordered.some((li, i) => items()[i] !== li)) {
      const anchor = list.querySelector(':scope > template');
      for (const li of ordered) list.insertBefore(li, anchor);
    }
    const settingsPane = root.querySelector('[data-pane="settings"]');
    for (const el of settingsPane ? controlsIn(settingsPane) : []) {
      if (skip(el)) continue;
      const field = fieldOf(el.name, null);
      if (field && Object.hasOwn(d.settings, field.fieldId)) writeControl(el, d.settings[field.fieldId]);
    }
    for (const box of root.querySelectorAll('[data-pane="settings"] [data-ve-image]')) syncImage(box);
    const nameEl = root.querySelector<HTMLInputElement>('input[name="name"]');
    if (nameEl && nameEl.value !== d.name) nameEl.value = d.name;
    refreshOrderState();
    revalidateLinks();
  }

  function refreshOrderState(): void {
    const all = items();
    all.forEach((li, i) => {
      const up = li.querySelector<HTMLButtonElement>('[data-ve-act="up"]');
      const down = li.querySelector<HTMLButtonElement>('[data-ve-act="down"]');
      if (up) up.disabled = i === 0;
      if (down) down.disabled = i === all.length - 1;
    });
    const empty = root.querySelector<HTMLElement>('[data-ve-empty]');
    if (empty) empty.hidden = all.length > 0;
  }

  function changed(): void {
    syncHistoryButtons();
    if (state !== 'saving') setState(dirty() ? 'dirty' : 'saved');
    if (state === 'dirty' && adapter.autosave) scheduleSave();
    scheduleRender();
  }

  /** A page's own fields changed (title, slug, layout, Published, search and sharing, ...). Saved with the form; not in undo. */
  function metaChanged(el: Control): void {
    metaDirty = true;
    if (el.name === 'title') {
      const heading = root.querySelector<HTMLElement>('[data-ve-title]');
      if (heading) heading.textContent = el.value.trim() || heading.dataset.fallback || '';
    }
    if (el.name === 'published') syncPublishedText();
    if (state !== 'saving') setState('dirty');
  }

  function commit(next: EditorDoc, key?: string): void {
    const before = history;
    history = record(history, cloneDoc(next), { key });
    if (history !== before) changed();
  }

  function fromControl(el: Control): void {
    if (el.name === 'theme_id') {
      // A different theme has different section types, so save and reload the editor on it.
      void (async () => {
        commit({ ...doc(), themeId: el.value });
        if (await saveNow()) location.reload();
      })();
      return;
    }
    if (asForm && el.closest('[data-ve-meta]')) {
      metaChanged(el);
      return;
    }
    if (skip(el)) return;
    if (el.name === 'name') {
      commit(setName(doc(), el.value), 'name');
      return;
    }
    const li = el.closest<HTMLElement>('[data-section-item]');
    const field = fieldOf(el.name, li);
    if (!field) return;
    if (el.hasAttribute('data-link') && checkLink(el) && invalidLinks().length === 0) notice(undefined);
    const value = readControl(el);
    const hex = el.closest('.sp-swatch')?.querySelector('.hex');
    if (hex) hex.textContent = el.value;
    if (field.sectionId) commit(setSectionField(doc(), field.sectionId, field.fieldId, value), `${field.sectionId}:${field.fieldId}`);
    else commit(setSetting(doc(), field.fieldId, value), `s:${field.fieldId}`);
  }

  root.addEventListener('input', (event) => {
    if (isControl(event.target)) fromControl(event.target);
  });
  root.addEventListener('change', (event) => {
    if (isControl(event.target)) fromControl(event.target);
  });

  // ---- panels and selection ----

  function setScreen(screen: Screen): void {
    side.dataset.screen = screen;
    side.scrollTop = 0;
  }

  function setTab(tab: 'sections' | 'settings'): void {
    side.dataset.tab = tab;
    for (const pane of root.querySelectorAll<HTMLElement>('[data-pane]')) pane.hidden = pane.dataset.pane !== tab;
    for (const link of root.querySelectorAll<HTMLElement>('[data-ve-tab]')) {
      if (link.dataset.veTab === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    setScreen('list');
  }

  function select(id: string | null, fromList = true): void {
    selectedId = id !== null && items().some((li) => idOf(li) === id) ? id : null;
    for (const li of items()) {
      if (idOf(li) === selectedId) li.setAttribute('data-selected', '');
      else li.removeAttribute('data-selected');
    }
    if (side.dataset.tab !== 'sections') setTab('sections');
    setScreen(selectedId ? 'settings' : 'list');
    send({ type: 've:highlight', id: selectedId, scroll: fromList && selectedId !== null });
  }

  function afterStructure(focusId?: string): void {
    applyDoc(doc());
    if (selectedId && !doc().sections.some((s) => s.id === selectedId)) select(null);
    if (focusId) list.querySelector<HTMLElement>(`li[data-section-id="${CSS.escape(focusId)}"] [data-ve-row]`)?.focus();
  }

  function runAction(kind: string, id: string): void {
    let next = doc();
    let focus: string | undefined = id;
    if (kind === 'up' || kind === 'down') next = shiftSection(next, id, kind);
    else if (kind === 'duplicate') {
      const copy = newSectionId();
      next = duplicateSection(next, id, copy);
      focus = copy;
    } else if (kind === 'remove') {
      next = removeSection(next, id);
      focus = undefined;
    }
    commit(next);
    afterStructure(focus);
  }

  function addType(type: string): void {
    const def = typeFor(type);
    if (!def) return;
    const id = newSectionId();
    const next = addSection(doc(), def, id, selectedId);
    if (next === doc()) {
      notice(['A page can have at most 30 sections.']);
      return;
    }
    notice([]);
    commit(next);
    applyDoc(doc());
    select(id);
  }

  // ---- menus, rows, buttons ----

  function closeMenus(except?: Element | null): void {
    for (const menu of root.querySelectorAll<HTMLElement>('.ve-menu')) {
      if (menu === except) continue;
      menu.hidden = true;
      menu.parentElement?.querySelector('[data-ve-menu]')?.setAttribute('aria-expanded', 'false');
    }
  }

  // ---- the media picker (one for the whole editor) ----

  // `#ve-media` by id: the page's Search & sharing card has a picker of its own, and it must not be taken for this one.
  const picker = root.querySelector<HTMLElement>('#ve-media');
  const pickerDialog = picker?.querySelector<HTMLElement>('[data-picker-dialog]') ?? null;
  type Choice = { imageKey: string; url: string; originalName?: string };
  let onPick: ((choice: Choice) => void) | null = null;

  function openPicker(done: (choice: Choice) => void): void {
    const open = picker?.querySelector<HTMLElement>('[data-picker-open]');
    if (!open) return;
    onPick = done;
    open.click();
  }

  pickerDialog?.addEventListener('media:selected', (event) => {
    const detail = (event as CustomEvent<{ imageKey?: unknown; url?: unknown; originalName?: unknown }>).detail;
    if (typeof detail?.imageKey === 'string' && typeof detail.url === 'string') {
      urls.set(detail.imageKey, detail.url);
      onPick?.({
        imageKey: detail.imageKey,
        url: detail.url,
        originalName: typeof detail.originalName === 'string' ? detail.originalName : undefined,
      });
    }
    onPick = null;
  });

  // The rich-text "Insert image". The stored text uses the root-relative `/images/<key>` address a page body has always
  // used (the storefront turns it into the delivery URL), and the owner is asked for the description (alt text).
  root.addEventListener('ve:pick-image', (event) => {
    const done = (event as CustomEvent<{ done?: (url: string, description?: string) => void }>).detail?.done;
    if (typeof done !== 'function') return;
    openPicker((choice) => {
      const asked = window.prompt('Describe this image for screen readers:', '');
      done(`/images/${choice.imageKey}`, asked ?? '');
    });
  });

  function setImage(box: Element, key: string): void {
    const input = box.querySelector<HTMLInputElement>('[data-ve-key]');
    if (!input) return;
    input.value = key;
    syncImage(box);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const menuBtn = target.closest<HTMLElement>('[data-ve-menu]');
    if (menuBtn) {
      const menu = menuBtn.parentElement?.querySelector<HTMLElement>('.ve-menu');
      if (menu) {
        closeMenus(menu);
        menu.hidden = !menu.hidden;
        menuBtn.setAttribute('aria-expanded', String(!menu.hidden));
      }
      return;
    }
    const act = target.closest<HTMLButtonElement>('[data-ve-act]');
    if (act) {
      const li = act.closest<HTMLElement>('[data-section-item]');
      closeMenus();
      if (li && !act.disabled) runAction(act.dataset.veAct ?? '', idOf(li));
      return;
    }
    closeMenus();

    const tab = target.closest<HTMLElement>('[data-ve-tab]');
    if (tab) {
      event.preventDefault();
      setTab(tab.dataset.veTab === 'settings' ? 'settings' : 'sections');
      return;
    }
    if (target.closest('[data-ve-back]')) {
      select(null);
      return;
    }
    if (target.closest('[data-ve-add-open]')) {
      setScreen('add');
      return;
    }
    if (target.closest('[data-ve-meta-open]')) {
      select(null);
      setScreen('meta');
      return;
    }
    const add = target.closest<HTMLElement>('[data-ve-add-type]');
    if (add) {
      addType(add.dataset.veAddType ?? '');
      return;
    }
    const pick = target.closest<HTMLElement>('[data-ve-pick]');
    if (pick) {
      const box = pick.closest('[data-ve-image]');
      if (box) openPicker((choice) => setImage(box, choice.imageKey));
      return;
    }
    const unpick = target.closest<HTMLElement>('[data-ve-unpick]');
    if (unpick) {
      const box = unpick.closest('[data-ve-image]');
      if (box) setImage(box, '');
      return;
    }
    if (target.closest('[data-ve-undo]')) {
      doUndo();
      return;
    }
    if (target.closest('[data-ve-redo]')) {
      doRedo();
      return;
    }
    const row = target.closest<HTMLElement>('[data-ve-row]');
    if (row && !target.closest('[data-drag-handle]')) {
      const li = row.closest<HTMLElement>('[data-section-item]');
      if (li) select(idOf(li));
    }
  });

  savedEl?.addEventListener('click', () => {
    if (state === 'error') void saveNow();
  });

  list.addEventListener('keydown', (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ve-row]') : null;
    if (!row || event.target !== row) return;
    const li = row.closest<HTMLElement>('[data-section-item]');
    if (!li) return;
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      runAction(event.key === 'ArrowUp' ? 'up' : 'down', idOf(li));
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(idOf(li));
    }
  });

  // ---- drag to reorder (pointer events: mouse, pen and touch) ----

  let dragging: HTMLElement | null = null;

  list.addEventListener('pointerdown', (event) => {
    const handle = event.target instanceof Element ? event.target.closest('[data-drag-handle]') : null;
    const li = handle?.closest<HTMLElement>('[data-section-item]') ?? null;
    if (!li) return;
    event.preventDefault();
    dragging = li;
    li.classList.add('is-dragging');
    list.setPointerCapture(event.pointerId);
  });

  list.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const others = items().filter((li) => li !== dragging);
    const before = others.find((li) => {
      const box = li.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const anchor = before ?? list.querySelector(':scope > template');
    if (dragging.nextElementSibling !== anchor) list.insertBefore(dragging, anchor);
  });

  function endDrag(): void {
    if (!dragging) return;
    dragging.classList.remove('is-dragging');
    const order = items().map(idOf);
    dragging = null;
    const byId = new Map(doc().sections.map((s) => [s.id, s]));
    const sections = order.flatMap((id) => (byId.has(id) ? [byId.get(id) as EditorSection] : []));
    commit({ ...doc(), sections });
    refreshOrderState();
  }
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);

  // ---- undo, redo, keyboard ----

  function afterHistory(): void {
    afterStructure();
    changed();
  }

  function doUndo(): void {
    history = undo(history);
    afterHistory();
  }

  function doRedo(): void {
    history = redo(history);
    afterHistory();
  }

  document.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    // In a page's own text fields (title, slug, search text) Ctrl+Z is the browser's own undo of that field.
    const inMeta = event.target instanceof Element && event.target.closest('[data-ve-meta]') !== null;
    if (mod && (key === 'z' || key === 'y') && inMeta) return;
    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) doRedo();
      else doUndo();
    } else if (mod && key === 'y') {
      event.preventDefault();
      doRedo();
    } else if (mod && key === 's') {
      event.preventDefault();
      void saveNow();
    } else if (event.key === 'Escape') {
      closeMenus();
      if (side.dataset.screen === 'add' || side.dataset.screen === 'meta') select(null);
    }
  });

  window.addEventListener('beforeunload', (event) => {
    // A page or post is not autosaved, so unsaved work there also asks before the tab closes.
    if (state === 'error' || (asForm && (state === 'dirty' || state === 'saving'))) event.preventDefault();
  });

  // ---- form submit, publish dialog, preview size ----

  root.addEventListener('submit', (event) => {
    event.preventDefault();
    const submitter = (event as SubmitEvent).submitter;
    if (submitter instanceof HTMLButtonElement && submitter.value === 'publish') void publish();
    else void saveNow();
  });

  // Carry the words under the Published switch (set by the server) forward as soon as the script starts.
  syncPublishedText();

  const dialog = root.querySelector<HTMLDialogElement>('#publish-dialog');
  root.querySelector('[data-open-publish]')?.addEventListener('click', () => dialog?.showModal());
  for (const closer of root.querySelectorAll('[data-close-publish]')) closer.addEventListener('click', () => dialog?.close());

  const body = root.querySelector<HTMLElement>('.sp-editor-body');
  const frameBox = root.querySelector<HTMLElement>('[data-editor-frame-box]');
  for (const btn of root.querySelectorAll<HTMLElement>('[data-editor-view]')) {
    btn.addEventListener('click', () => {
      for (const other of root.querySelectorAll('[data-editor-view]')) other.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-pressed', 'true');
      body?.classList.toggle('is-preview', btn.dataset.editorView === 'preview');
    });
  }
  for (const btn of root.querySelectorAll<HTMLElement>('[data-editor-frame]')) {
    btn.addEventListener('click', () => {
      for (const other of root.querySelectorAll('[data-editor-frame]')) other.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-pressed', 'true');
      if (frameBox) frameBox.style.width = btn.dataset.editorFrame === '390' ? '390px' : '100%';
    });
  }
  // [data-confirm] buttons are asked by the shared styled dialog (features/ui/confirmDialog.ts), installed by AdminLayout.

  // ---- start ----

  for (const box of root.querySelectorAll('[data-ve-image]')) {
    const key = box.querySelector<HTMLInputElement>('[data-ve-key]')?.value;
    const src = box.querySelector<HTMLImageElement>('[data-ve-thumb]')?.getAttribute('src');
    if (key && src) urls.set(key, src);
    syncImage(box);
  }
  setTab(side.dataset.tab === 'settings' ? 'settings' : 'sections');
  refreshOrderState();
  syncHistoryButtons();
}
