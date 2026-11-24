/**
 * The popup's only client code, emitted inline by StorePopup.astro, and only on a page that has at least one
 * candidate popup (a page with none renders no markup and no script).
 *
 * The server sends every popup that fits this page and the clock as a <template>, best priority first. This script
 *   1. picks the FIRST one whose frequency rule allows it. Never more than one: the rest are simply left unused;
 *   2. arms its trigger: after N seconds, after scrolling P percent, or on exit intent. Exit intent needs a mouse, so
 *      without a fine pointer that can hover (phones, tablets) it falls back to the seconds trigger;
 *   3. at the trigger, opens it as a dialog: focus moves in and is trapped, Esc and the 44px close button close it,
 *      and focus returns to whatever had it. Nothing about the page changes size or scroll, because the popup is
 *      fixed-position and the page is not scroll-locked.
 *
 * "Remembered" means localStorage (sessionStorage for once-per-session) under
 *   minshop_popup<storeBase>:<popupId>:<contentHash>      when it was last shown (a ms timestamp), or '1' per session
 *   minshop_popup<storeBase>:<popupId>:<contentHash>:done  set after a successful sign-up: never shown again
 * storeBase ('' on the store's own hostname, '/s/<slug>' on the shared platform host) keeps one store's memory from
 * another's on a shared origin; the content hash means rewriting a popup shows it again, and the old keys of a popup
 * that changed are deleted. When the browser will not let us store anything, a popup that has to be remembered is not
 * shown at all, instead of reappearing on every page.
 *
 * Schedule bounds are re-checked here because the page may be an edge-cached copy rendered before they passed.
 *
 * Plain ES5, no template literals: it is shipped verbatim and unit-tested by running this string against a stub DOM
 * (popup.test.ts). Everything it touches comes from `window` and `document`.
 */
export const POPUP_SCRIPT = `(function () {
  var templates = document.querySelectorAll('template[data-popup]');
  if (!templates.length) return;
  var base = document.documentElement.getAttribute('data-store-base') || '';
  var PREFIX = 'minshop_popup' + base + ':';
  var now = Date.now();

  function usable(name) {
    try {
      var s = window[name];
      s.setItem(PREFIX + 'probe', '1');
      s.removeItem(PREFIX + 'probe');
      return s;
    } catch (e) { return null; }
  }
  var ls = usable('localStorage');
  var ss = usable('sessionStorage');
  function read(s, k) { try { return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function write(s, k, v) { try { if (s) s.setItem(k, v); } catch (e) {} }
  function attr(el, name) { return el.getAttribute('data-' + name) || ''; }
  function keyOf(t) { return PREFIX + attr(t, 'popup') + ':' + attr(t, 'hash'); }

  // Frequency and schedule: may this popup be shown to this browser right now?
  function allowed(t) {
    var starts = Date.parse(attr(t, 'starts'));
    var ends = Date.parse(attr(t, 'ends'));
    if (starts === starts && now < starts) return false;
    if (ends === ends && now >= ends) return false;
    var key = keyOf(t);
    var freq = attr(t, 'frequency');
    if (read(ls, key + ':done') === '1') return false;
    if (freq === 'every_visit') return true;
    if (freq === 'session') return !!ss && read(ss, key) !== '1';
    if (!ls) return false;
    var last = Number(read(ls, key));
    if (!(last > 0)) return true;
    if (freq === 'once') return false;
    return now - last >= (Number(attr(t, 'days')) || 1) * 86400000;
  }

  // A popup whose words changed has a new hash: forget what was remembered about the old one.
  function sweep(t) {
    if (!ls) return;
    var mine = PREFIX + attr(t, 'popup') + ':';
    var keep = keyOf(t);
    try {
      for (var i = ls.length - 1; i >= 0; i--) {
        var k = ls.key(i);
        if (k && k.indexOf(mine) === 0 && k !== keep && k !== keep + ':done') ls.removeItem(k);
      }
    } catch (e) {}
  }

  var chosen = null;
  for (var i = 0; i < templates.length; i++) {
    sweep(templates[i]);
    if (!chosen && allowed(templates[i])) chosen = templates[i];
  }
  if (!chosen) return;

  var key = keyOf(chosen);
  var freq = attr(chosen, 'frequency');
  var type = attr(chosen, 'trigger');
  var value = Number(attr(chosen, 'trigger-value')) || 0;
  var desktop = false;
  try { desktop = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches); } catch (e) {}
  if (type === 'exit' && !desktop) type = 'time';

  // Someone halfway through typing must not have the focus taken away: wait, and give up rather than interrupt.
  function typing() {
    var a = document.activeElement;
    if (!a) return false;
    var n = String(a.tagName || '').toLowerCase();
    if (n === 'input' || n === 'textarea') return String(a.value || '') !== '';
    return a.isContentEditable === true;
  }
  var fired = false;
  function fire(tries) {
    if (typing()) {
      if (tries < 30) window.setTimeout(function () { fire(tries + 1); }, 1000);
      return;
    }
    if (fired) return;
    fired = true;
    open();
  }

  function remember() {
    if (freq === 'session') write(ss, key, '1');
    else if (freq !== 'every_visit') write(ls, key, String(Date.now()));
  }

  function open() {
    remember();
    var root = chosen.content.cloneNode(true).querySelector('[data-popup-root]');
    if (!root) return;
    var opener = document.activeElement;
    document.body.appendChild(root);
    var dialog = root.querySelector('[role="dialog"]');
    if (!dialog) return;

    function visible(el) {
      for (; el && el !== dialog; el = el.parentNode) if (el.hidden) return false;
      return true;
    }
    function focusable() {
      var all = dialog.querySelectorAll('a[href],button,input,select,textarea,[tabindex]');
      var out = [];
      for (var j = 0; j < all.length; j++) {
        var el = all[j];
        if (!el.disabled && el.getAttribute('tabindex') !== '-1' && visible(el)) out.push(el);
      }
      return out;
    }
    function close() {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocusIn, true);
      if (root.parentNode) root.parentNode.removeChild(root);
      if (opener && opener !== document.body && opener.focus && document.body.contains(opener)) opener.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var f = focusable();
      if (!f.length) { e.preventDefault(); dialog.focus(); return; }
      var active = document.activeElement;
      var inside = dialog.contains(active);
      if (e.shiftKey) {
        if (!inside || active === f[0] || active === dialog) { e.preventDefault(); f[f.length - 1].focus(); }
      } else if (!inside || active === f[f.length - 1]) {
        e.preventDefault();
        f[0].focus();
      }
    }
    function onFocusIn(e) { if (!dialog.contains(e.target)) dialog.focus(); }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocusIn, true);

    var closeBtn = root.querySelector('[data-popup-close]');
    if (closeBtn) closeBtn.addEventListener('click', close);
    var backdrop = root.querySelector('[data-popup-backdrop]');
    if (backdrop) backdrop.addEventListener('click', close);

      var form = root.querySelector('[data-popup-form]');
      if (form) {
        var email = form.querySelector('input[name="email"]');
        var trap = form.querySelector('input[name="company_website"]');
        var send = form.querySelector('button[type="submit"]');
        var error = form.querySelector('[data-popup-error]');
        var success = root.querySelector('[data-popup-success]');
        var tsBox = form.querySelector('[data-popup-turnstile]');
        var tsId = null;
        var tsRender = function (tries) {
          if (!tsBox || tsId !== null) return;
          if (window.turnstile && window.turnstile.render) {
            tsId = window.turnstile.render(tsBox, { sitekey: tsBox.getAttribute('data-sitekey'), action: 'popup-signup', size: 'flexible' });
          } else if (tries < 50) {
            setTimeout(function () { tsRender(tries + 1); }, 200);
          }
        };
        tsRender(0);
        var tsReset = function () {
          if (tsId !== null && window.turnstile && window.turnstile.reset) window.turnstile.reset(tsId);
        };
        var fail = function (message) {
          error.textContent = message;
          error.hidden = false;
          email.setAttribute('aria-invalid', 'true');
          send.disabled = false;
          email.focus();
        };
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var address = String(email.value || '').replace(/^\\s+|\\s+$/g, '');
          if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(address)) { fail('Enter a valid email address.'); return; }
          var token = '';
          if (tsBox) {
            token = (tsId !== null && window.turnstile) ? String(window.turnstile.getResponse(tsId) || '') : '';
            if (!token) { fail('Please complete the security check and try again.'); return; }
          }
          error.hidden = true;
          email.removeAttribute('aria-invalid');
          send.disabled = true;
          var body = 'email=' + encodeURIComponent(address) + '&company_website=' + encodeURIComponent(trap ? trap.value : '');
          if (tsBox) body += '&cf-turnstile-response=' + encodeURIComponent(token);
          window.fetch(form.getAttribute('data-signup-url'), {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: body
          }).then(function (res) {
            return res.json().then(
              function (json) { return { ok: !!(res.ok && json && json.ok), error: json && json.error }; },
              function () { return { ok: false }; }
            );
          }).then(function (result) {
            if (!result.ok) { tsReset(); fail(result.error || 'Something went wrong. Please try again.'); return; }
            write(ls, key + ':done', '1');
            form.hidden = true;
            success.hidden = false;
            success.focus();
          }, function () { tsReset(); fail('Something went wrong. Please try again.'); });
        });
      }

    try { dialog.focus({ preventScroll: true }); } catch (e) { dialog.focus(); }
  }

  if (type === 'scroll') {
    var onScroll = function () {
      var el = document.documentElement;
      var max = (el.scrollHeight || 0) - (window.innerHeight || 0);
      var y = window.pageYOffset || el.scrollTop || 0;
      if (max > 0 && (y / max) * 100 >= value) {
        window.removeEventListener('scroll', onScroll);
        fire(0);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    // A page too short to scroll can never reach the percentage, so the popup would silently never show. Such a page
    // gets it after a short delay instead (re-checked when the delay is up: images may have made the page tall enough
    // to scroll, in which case the scroll trigger above stays in charge).
    var cannotScroll = function () {
      var root = document.documentElement;
      return (root.scrollHeight || 0) - (window.innerHeight || 0) <= 0;
    };
    if (cannotScroll()) {
      window.setTimeout(function () {
        if (cannotScroll()) {
          window.removeEventListener('scroll', onScroll);
          fire(0);
        }
      }, 3000);
    }
  } else if (type === 'exit') {
    var onOut = function (e) {
      if (!e.relatedTarget && e.clientY <= 0) {
        document.removeEventListener('mouseout', onOut);
        fire(0);
      }
    };
    document.addEventListener('mouseout', onOut);
  } else {
    window.setTimeout(function () { fire(0); }, Math.max(0, value) * 1000);
  }
})();`;
