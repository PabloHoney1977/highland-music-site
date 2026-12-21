// Google Play (Android Publisher API). What this step does:
//   1. Checks Google Play knows the app. Until the app is created in Play Console AND its
//      first .aab is uploaded by hand, the API can't see it at all — Google's rule.
//   2. Each one-time product — creates it if missing (US price; Google fills in other
//      countries), or reports where its price or name differ from the fact sheet.
//
// Secret: PLAY_JSON_KEY_DATA (the whole service-account JSON file).
//
// Note: this uses Google's older "inappproducts" API. Google is moving one-time products to a
// newer "onetimeproducts" API; if they switch the old one off, this step says so in its error
// and the product can still be made by hand in Play Console → Monetize → In-app products.

import { request, isNotFound } from './http.mjs';
import { makeJwt } from './jwt.mjs';
import { secret } from './creds.mjs';
import { cents } from './factsheet.mjs';

const BASE = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';

export function googleClient() {
  const raw = secret('PLAY_JSON_KEY_DATA');
  if (!raw) return null;
  let sa;
  try {
    sa = JSON.parse(raw);
  } catch {
    throw new Error('PLAY_JSON_KEY_DATA isn\'t valid JSON. Paste the whole service-account .json file into the secret.');
  }
  let tok = null;
  let tokExp = 0;
  const token = async () => {
    const now = Math.floor(Date.now() / 1000);
    if (tok && now < tokExp - 60) return tok;
    const assertion = makeJwt({
      alg: 'RS256',
      payload: { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 },
      privateKeyPem: sa.private_key,
    });
    const res = await request('POST', 'https://oauth2.googleapis.com/token', {
      body: {
        raw: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
        type: 'application/x-www-form-urlencoded',
      },
    });
    tok = res.access_token;
    tokExp = now + (res.expires_in ?? 3600);
    return tok;
  };
  const call = async (method, path, body) =>
    request(method, BASE + path, { headers: { authorization: `Bearer ${await token()}` }, body });
  return { call };
}

export async function google(app, r, client) {
  r.section('Google Play');
  const cfg = app.stores?.google;
  if (!cfg) return r.skip('This app has no Google section in its fact sheet.');
  try {
    client ??= googleClient();
  } catch (e) {
    return r.error(e.message);
  }
  if (!client) return r.error('Google key is missing. Add the GitHub secret PLAY_JSON_KEY_DATA (see ops/SETUP.md, step 2).');
  const { call } = client;
  const pkg = encodeURIComponent(cfg.package);

  // 1. Does Play know the app? Opening (and then throwing away) an edit is the cheapest test.
  try {
    const edit = await call('POST', `/${pkg}/edits`, {});
    await call('DELETE', `/${pkg}/edits/${edit.id}`).catch(() => {});
    r.ok(`Google Play knows ${cfg.package}.`);
  } catch (e) {
    if (isNotFound(e) || /not found/i.test(e.message)) {
      r.manual(`Create the app in Play Console (no API for this): https://play.google.com/console → **Create app**, name "${app.name}". ` +
        `Then upload its first .aab by hand under Testing → Internal testing (download it from the Codemagic build). ` +
        `Google's API can't see the app until then.`);
      if (app.products?.length) r.skip('One-time products come after the app exists in Play.');
      return;
    }
    if (e.status === 403) return r.error(`Google refused access to ${cfg.package}. In Play Console → Users and permissions, check the service account has access to this app. (${e.message})`);
    throw e;
  }

  // 2. One-time products
  for (const p of app.products ?? []) {
    let have = null;
    try {
      have = await call('GET', `/${pkg}/inappproducts/${encodeURIComponent(p.id)}`);
    } catch (e) {
      if (!isNotFound(e)) {
        r.error(`${p.id}: couldn't read it — ${e.message}`);
        continue;
      }
    }
    if (!have) {
      await r.change(`Create the one-time product ${p.id} at $${p.price_usd} (other countries priced automatically)`, () =>
        call('POST', `/${pkg}/inappproducts?autoConvertMissingPrices=true`, playProduct(cfg.package, p)));
      continue;
    }
    const price = Number(have.defaultPrice?.priceMicros ?? 0) / 1e6;
    const listing = have.listings?.['en-US'] ?? Object.values(have.listings ?? {})[0];
    const diffs = [];
    if (have.defaultPrice?.currency === 'USD' && cents(price) !== cents(p.price_usd)) diffs.push(`price $${price} → $${p.price_usd}`);
    if (listing && (listing.title !== p.name || listing.description !== p.description)) diffs.push(`name "${listing.title}" → "${p.name}"`);
    if (have.status !== 'active') diffs.push(`status ${have.status} → active`);
    if (!diffs.length) r.ok(`${p.id} exists and matches ($${p.price_usd}, "${p.name}").`);
    else {
      // Leave out the old per-country prices so Google recalculates them from the new US price.
      const { prices: _oldCountryPrices, ...rest } = have;
      await r.change(`Update ${p.id}: ${diffs.join(', ')}`, () =>
        call('PUT', `/${pkg}/inappproducts/${encodeURIComponent(p.id)}?autoConvertMissingPrices=true`, {
          ...rest,
          ...playProduct(cfg.package, p, have.listings),
        }));
    }
  }
}

export function playProduct(pkg, p, listings = {}) {
  return {
    packageName: pkg,
    sku: p.id,
    status: 'active',
    purchaseType: 'managedUser',
    defaultPrice: { priceMicros: String(cents(p.price_usd) * 10000), currency: 'USD' },
    defaultLanguage: 'en-US',
    listings: { ...listings, 'en-US': { title: p.name, description: p.description } },
  };
}
