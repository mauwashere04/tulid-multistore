/**
 * The announcement bar's only client code, emitted inline right after the bar (see StoreAnnouncement.astro).
 *
 * It can only HIDE the bar, never insert it: the bar is part of the server HTML with its height reserved, so a shopper
 * who has not dismissed it sees no layout shift. It runs synchronously at the bar, before first paint, so a shopper
 * who HAS dismissed it never sees it flash either.
 *
 * Dismissal is remembered in localStorage under `minshop_announcement_dismissed<storeBase>:<version>`:
 *   - storeBase ('' on the store's own hostname, '/s/<slug>' on the shared platform host) keeps one store's dismissal
 *     from hiding another's bar on a shared origin, the same convention as the cart badge key;
 *   - version is a hash of the message and link (announcementVersion), so editing the message brings the bar back.
 * Dismissals of older versions of this store's bar are deleted as they go stale, so the keys do not pile up.
 *
 * Plain ES5, no template literals: it is shipped verbatim to the browser and unit-tested by running this string.
 * Storage can throw (blocked cookies, private modes); the bar then simply works for the page view.
 */
export const DISMISS_SCRIPT = `(function () {
  var bar = document.querySelector('[data-announcement]');
  if (!bar) return;
  var hide = function () { bar.style.display = 'none'; };
  var ends = Date.parse(bar.getAttribute('data-ends-at') || '');
  if (ends === ends && Date.now() >= ends) { hide(); return; }
  var base = document.documentElement.getAttribute('data-store-base') || '';
  var prefix = 'minshop_announcement_dismissed' + base + ':';
  var key = prefix + bar.getAttribute('data-version');
  try {
    if (localStorage.getItem(key) === '1') hide();
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var k = localStorage.key(i);
      if (k && k.indexOf(prefix) === 0 && k !== key) localStorage.removeItem(k);
    }
  } catch (e) {}
  var close = bar.querySelector('[data-announcement-close]');
  if (close) close.addEventListener('click', function () {
    hide();
    try { localStorage.setItem(key, '1'); } catch (e) {}
  });
})();`;
