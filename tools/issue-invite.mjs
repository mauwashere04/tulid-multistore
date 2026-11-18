// Local development: issue an admin invitation link for a tenant, with no email provider.
//   node tools/issue-invite.mjs --slug alpha --email owner@alpha.test [--role owner|staff]
// Writes the invite row into the local pooled database (DB_POOL) and prints the link. Open it in a browser on the store host (or, for a store with no hostname, on the platform host)
// (e.g. http://alpha.localhost:8787/...). Uses AUTH_SECRET from the repo-root .dev.vars. Local only.
import { issueInvite } from './lib/links.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const slug = opt('--slug');
const email = opt('--email');
if (!slug || !email) {
  console.error('Usage: node tools/issue-invite.mjs --slug <slug> --email <address> [--role owner|staff]');
  process.exit(1);
}
const { url } = issueInvite({ slug, email, role: opt('--role', 'owner') });
console.log(url);
