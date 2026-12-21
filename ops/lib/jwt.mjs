// Apple and Google don't accept a fixed password. Each request carries a short-lived
// token that we sign ourselves with the private key file they gave us:
//   Apple  — ES256, signed with the App Store Connect API key (.p8)
//   Google — RS256, signed with the service account's private key, then swapped for an access token
// Node's built-in crypto does both, so there is nothing to install.

import { createPrivateKey, sign } from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');

// Keys pasted into GitHub secrets sometimes arrive with literal "\n" instead of line breaks.
export function normalizePem(text) {
  return String(text).replace(/\\n/g, '\n').trim() + '\n';
}

export function makeJwt({ alg, kid, payload, privateKeyPem }) {
  const header = { alg, typ: 'JWT', ...(kid ? { kid } : {}) };
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const key = createPrivateKey(normalizePem(privateKeyPem));
  let sig;
  if (alg === 'ES256') sig = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  else if (alg === 'RS256') sig = sign('sha256', Buffer.from(input), key);
  else throw new Error(`Unsupported JWT algorithm ${alg}`);
  return `${input}.${b64u(sig)}`;
}
