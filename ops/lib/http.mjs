// One small wrapper around fetch, so every service reports errors the same way:
// which call failed, the HTTP status, and the service's own explanation in one line.
// Each service phrases errors differently, so `explain` digs out the readable part.

export class HttpError extends Error {
  constructor(status, data, method, url) {
    super(`${method} ${shortUrl(url)} failed (${status}): ${explain(data)}`);
    this.status = status;
    this.data = data;
  }
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url;
  }
}

export function explain(data) {
  if (data == null || data === '') return 'no details given';
  if (typeof data === 'string') return data.slice(0, 300);
  // App Store Connect: { errors: [{ title, detail }] }; Cloudflare: { errors: [{ message }] }
  if (Array.isArray(data.errors) && data.errors.length) {
    return data.errors.map((e) => e.detail || e.message || e.title || JSON.stringify(e)).join(' / ').slice(0, 500);
  }
  // Google: { error: { message } } or { error: 'invalid_grant', error_description }
  if (data.error && typeof data.error === 'object') return data.error.message || JSON.stringify(data.error);
  if (data.error_description) return `${data.error}: ${data.error_description}`;
  // RevenueCat / Codemagic: { message } or { error: '...' }
  if (data.message) return data.message;
  if (typeof data.error === 'string') return data.error;
  return JSON.stringify(data).slice(0, 300);
}

// body: an object (sent as JSON), or { raw, type } for anything else.
export async function request(method, url, { headers = {}, body } = {}) {
  const init = { method, headers: { accept: 'application/json', ...headers } };
  if (body !== undefined) {
    if (body && body.raw !== undefined) {
      init.body = body.raw;
      if (body.type) init.headers['content-type'] = body.type;
    } else {
      init.body = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) throw new HttpError(res.status, data, method, url);
  return data;
}

export const isNotFound = (e) => e instanceof HttpError && e.status === 404;
