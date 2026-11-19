/**
 * The "Read more" behaviour of a category description, as a string for an inline <script> (see CategoryIntro.astro).
 *
 * Progressive enhancement: the description is server-rendered in full, and without this script it simply stays that way.
 * With it, a description that is taller than three lines is collapsed to three and the (otherwise hidden) button shows,
 * toggling aria-expanded. One that already fits in three lines is left alone and keeps no button. It runs right after the
 * markup, so the collapse happens before the first paint rather than as a shift afterwards.
 */
export const READ_MORE_SCRIPT = `(function () {
  var CLAMP = 'line-clamp-3';
  var roots = document.querySelectorAll('[data-category-intro]');
  for (var i = 0; i < roots.length; i++) {
    var root = roots[i];
    if (root.getAttribute('data-read-more-ready')) continue;
    root.setAttribute('data-read-more-ready', '1');
    var box = root.querySelector('[data-category-description]');
    var button = root.querySelector('[data-read-more]');
    if (!box || !button) continue;
    box.classList.add(CLAMP);
    if (box.scrollHeight <= box.clientHeight + 1) { box.classList.remove(CLAMP); continue; }
    button.hidden = false;
    button.addEventListener('click', (function (box, button) {
      return function () {
        var open = button.getAttribute('aria-expanded') !== 'true';
        button.setAttribute('aria-expanded', open ? 'true' : 'false');
        button.textContent = open ? 'Read less' : 'Read more';
        if (open) box.classList.remove(CLAMP); else box.classList.add(CLAMP);
      };
    })(box, button));
  }
})();`;
