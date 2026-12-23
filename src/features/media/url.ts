/**
 * Public URL for a stored object. The single place that knows how a media key
 * becomes a URL, so products, pages, and branding cannot drift apart.
 *
 * With `baseUrl` set (config.images.baseUrl, from IMAGE_BASE_URL — e.g. an R2
 * custom domain) it returns an absolute URL that bypasses the Worker's /images
 * route; otherwise a root-relative `/images/...` path.
 *
 * `storeBase` is the store's own path prefix ('/s/<slug>' in path mode, '' on its own hostname — see
 * storeBasePath()). Pass it wherever the URL leaves server-rendered HTML: the middleware only rewrites HTML
 * `src`/`href` attributes, so a URL in JSON, a `data-*` attribute or client script would otherwise point at
 * `/images/...`, which does not exist on the shared platform host (404). The prefixed form is idempotent under
 * that rewriter, so it is also safe inside HTML.
 */
export function mediaUrl(imageKey: string, baseUrl = '', storeBase = ''): string {
  return baseUrl ? `${baseUrl}/${imageKey}` : `${storeBase}/images/${imageKey}`;
}
