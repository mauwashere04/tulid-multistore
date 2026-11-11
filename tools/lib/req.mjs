// Tiny HTTP helper for the spike tools. Uses node:http (not fetch) so a Host header can be set freely,
// which the multi-tenant checks need, and keeps connections alive so timings are not dominated by connect.
import http from 'node:http';

const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
let useKeepAlive = true;
/** One connection per request: for functional checks, where a reset on a reused socket would be noise. */
export function noKeepAlive() {
  useKeepAlive = false;
}

/** Send one request to `base` (e.g. http://127.0.0.1:8787). `host` overrides the Host header. Resolves with timing. */
export function req(base, path, { method = 'GET', headers = {}, body, host } = {}) {
  const u = new URL(base);
  const h = { ...headers };
  if (host) h.host = host;
  if (body !== undefined) h['content-length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = http.request({ hostname: u.hostname, port: u.port, path, method, headers: h, agent: useKeepAlive ? agent : false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          setCookie: res.headers['set-cookie'] ?? [],
          body: Buffer.concat(chunks).toString('utf8'),
          ms: performance.now() - t0,
        }),
      );
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

/** Wait until the server answers anything, up to `seconds`. */
export async function waitForServer(base, seconds = 90) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      await req(base, '/api/health');
      return;
    } catch {
      if (Date.now() > deadline) throw new Error(`No answer from ${base} after ${seconds} s`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** Nearest-rank percentile of an array of numbers. */
export function percentile(values, p) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export const form = (fields) => new URLSearchParams(fields).toString();

/** Build a multipart/form-data body: fields = { name: value }, files = [{ name, filename, type, data: Buffer }]. */
export function multipart(fields, files = []) {
  const boundary = `----spike${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const f of files) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"; filename="${f.filename}"\r\nContent-Type: ${f.type}\r\n\r\n`),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
export const FORM_HEADERS = (base) => ({ 'content-type': 'application/x-www-form-urlencoded', origin: base });
