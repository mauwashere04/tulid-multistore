/** Dev-only admin styleguide. Same idea as devEntry: production never serves it. */
export const STYLEGUIDE_PATH = '/app/_styleguide';

export function styleguideStatus(dev: boolean): 200 | 404 {
  return dev ? 200 : 404;
}
