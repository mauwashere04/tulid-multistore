// Dev-only routes that the platform host may serve. src/middleware.ts imports this ONLY behind
// `import.meta.env.DEV`, so a production build drops both the branch and this module, and no dev route name is left
// in dist/ (including the source maps, which embed the middleware source).
export const PLATFORM_HOST_DEV_PATHS: readonly string[] = ['/api/dev-links', '/api/dev-platform'];
