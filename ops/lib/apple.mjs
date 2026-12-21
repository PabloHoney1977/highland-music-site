// Apple (App Store Connect API). What this step does, in order:
//   1. App ID (bundle ID) — creates it if missing, and turns on any extra capabilities.
//   2. App record — checks it exists. Creating one has no API, so it's a manual step.
//   3. Each one-time in-app purchase — creates it if missing, then makes its names,
//      price, country availability and review screenshot match the fact sheet.
// Signing certificates and profiles are left to Codemagic, which already handles them.
//
// Secrets: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_CONTENT (the whole .p8 file).

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { request, isNotFound } from './http.mjs';
import { makeJwt } from './jwt.mjs';
import { secret } from './creds.mjs';
import { APPS_DIR, cents } from './factsheet.mjs';

const BASE = 'https://api.appstoreconnect.apple.com';

export function appleClient() {
  const keyId = secret('ASC_KEY_ID');
  const issuer = secret('ASC_ISSUER_ID');
  const key = secret('ASC_KEY_CONTENT');
  if (!keyId || !issuer || !key) return null;
  let tok = null;
  let tokExp = 0;
  const token = () => {
    const now = Math.floor(Date.now() / 1000);
    if (!tok || now > tokExp - 60) {
      tokExp = now + 15 * 60; // Apple allows at most 20 minutes
      tok = makeJwt({ alg: 'ES256', kid: keyId, payload: { iss: issuer, iat: now, exp: tokExp, aud: 'appstoreconnect-v1' }, privateKeyPem: key });
    }
    return tok;
  };
  const call = (method, path, body) =>
    request(method, path.startsWith('http') ? path : BASE + path, { headers: { authorization: `Bearer ${token()}` }, body });
  // Follows Apple's "next" links and returns every item.
  const all = async (path) => {
    const items = [];
    let next = path;
    while (next) {
      const page = await call('GET', next);
      items.push(...(page?.data ?? []));
      next = page?.links?.next ?? null;
    }
    return items;
  };
  return { call, all };
}

export async function apple(app, r, client = appleClient()) {
  r.section('Apple');
  const cfg = app.stores?.apple;
  if (!cfg) return r.skip('This app has no Apple section in its fact sheet.');
  if (!client) return r.error('Apple keys are missing. Add the GitHub secrets ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_CONTENT (see ops/SETUP.md, step 1).');
  const { call, all } = client;

  // 1. App ID
  const found = (await all(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(cfg.bundle_id)}&limit=200`))
    .find((b) => b.attributes?.identifier === cfg.bundle_id);
  let bundleId = found?.id ?? null;
  if (found) r.ok(`App ID ${cfg.bundle_id} exists.`);
  else {
    const made = await r.change(`Create the App ID ${cfg.bundle_id}`, () =>
      call('POST', '/v1/bundleIds', {
        data: { type: 'bundleIds', attributes: { identifier: cfg.bundle_id, name: appleName(app.name), platform: 'IOS' } },
      }));
    bundleId = made?.data?.id ?? null;
  }

  // Capabilities beyond the defaults (in-app purchase is on for every App ID already).
  if (cfg.capabilities?.length) {
    const have = bundleId
      ? new Set((await all(`/v1/bundleIds/${bundleId}/bundleIdCapabilities`)).map((c) => c.attributes?.capabilityType))
      : new Set();
    for (const cap of cfg.capabilities) {
      if (have.has(cap)) r.ok(`Capability ${cap} is on.`);
      else if (!bundleId && r.apply) r.skip(`Capability ${cap}: the App ID wasn't created, so this was skipped.`);
      else await r.change(`Turn on the ${cap} capability`, () =>
        call('POST', '/v1/bundleIdCapabilities', {
          data: {
            type: 'bundleIdCapabilities',
            attributes: { capabilityType: cap },
            relationships: { bundleId: { data: { type: 'bundleIds', id: bundleId } } },
          },
        }));
    }
  }

  // 2. App record
  const apps = await all(`/v1/apps?filter[bundleId]=${encodeURIComponent(cfg.bundle_id)}`);
  const rec = apps.find((a) => a.attributes?.bundleId === cfg.bundle_id);
  if (!rec) {
    r.manual(`Create the app in App Store Connect (Apple has no API for this): https://appstoreconnect.apple.com/apps → **+** → New App. ` +
      `Platform iOS, name "${app.name}", language ${cfg.locales[0]}, bundle ID ${cfg.bundle_id}, SKU ${app.slug}. ` +
      `Then put its Apple ID (App Information → Apple ID) in ops/apps/${app.slug}.yml as app_id and run this again.`);
    if (app.products?.length) r.skip('In-app purchases need the app record first.');
    return;
  }
  if (cfg.app_id && String(cfg.app_id) !== rec.id) r.warn(`The fact sheet says app_id ${cfg.app_id}, but Apple says ${rec.id}. Fix ops/apps/${app.slug}.yml.`);
  else if (!cfg.app_id) r.info(`App record found. Add app_id: "${rec.id}" to apps/${app.slug}.yml.`);
  else r.ok(`App record "${rec.attributes?.name}" (${rec.id}) exists.`);

  // 3. In-app purchases
  const products = app.products ?? [];
  if (!products.length) return;
  const iaps = await all(`/v1/apps/${rec.id}/inAppPurchasesV2?limit=200`);
  let territories = null;
  for (const p of products) {
    let iap = iaps.find((x) => x.attributes?.productId === p.id);
    if (iap) r.ok(`In-app purchase ${p.id} exists (status: ${iap.attributes?.state ?? 'unknown'}).`);
    else {
      const made = await r.change(`Create the one-time in-app purchase ${p.id} ("${p.apple_reference_name}")`, () =>
        call('POST', '/v2/inAppPurchases', {
          data: {
            type: 'inAppPurchases',
            attributes: { name: p.apple_reference_name, productId: p.id, inAppPurchaseType: 'NON_CONSUMABLE' },
            relationships: { app: { data: { type: 'apps', id: rec.id } } },
          },
        }));
      iap = made?.data;
      if (!iap) {
        r.skip(`${p.id}: names, price, availability and screenshot come after it's created.`);
        continue;
      }
    }
    await iapNames(call, all, r, iap.id, p, cfg.locales);
    await iapPrice(call, all, r, iap.id, p);
    territories = await iapAvailability(call, all, r, iap.id, p, territories);
    await iapScreenshot(call, r, iap.id, p);
  }
}

// Apple allows only letters, numbers and spaces in an App ID's name.
export const appleName = (s) => String(s).replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

async function iapNames(call, all, r, iapId, p, locales) {
  const locs = await all(`/v2/inAppPurchases/${iapId}/inAppPurchaseLocalizations`);
  for (const locale of locales) {
    const l = locs.find((x) => x.attributes?.locale === locale);
    if (!l) {
      await r.change(`Add the ${locale} name "${p.name}" to ${p.id}`, () =>
        call('POST', '/v1/inAppPurchaseLocalizations', {
          data: {
            type: 'inAppPurchaseLocalizations',
            attributes: { locale, name: p.name, description: p.description },
            relationships: { inAppPurchaseV2: { data: { type: 'inAppPurchases', id: iapId } } },
          },
        }));
    } else if (l.attributes?.name !== p.name || l.attributes?.description !== p.description) {
      await r.change(`Change ${p.id}'s ${locale} name/description from "${l.attributes?.name}" / "${l.attributes?.description}" to "${p.name}" / "${p.description}"`, () =>
        call('PATCH', `/v1/inAppPurchaseLocalizations/${l.id}`, {
          data: { type: 'inAppPurchaseLocalizations', id: l.id, attributes: { name: p.name, description: p.description } },
        }));
    } else r.ok(`${p.id}: ${locale} name and description match.`);
  }
}

// Reads the current US price. Returns a number, null if there's no price yet, or undefined if unreadable.
async function currentUsPrice(call, all, iapId) {
  let sched;
  try {
    sched = await call('GET', `/v2/inAppPurchases/${iapId}/iapPriceSchedule`);
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
  if (!sched?.data?.id) return null;
  for (const kind of ['manualPrices', 'automaticPrices']) {
    try {
      const res = await call('GET', `/v1/inAppPurchasePriceSchedules/${sched.data.id}/${kind}?filter[territory]=USA&include=inAppPurchasePricePoint&limit=50`);
      // A schedule can hold a future price change too; the current one has no end date.
      const current = (res?.data ?? []).find((x) => !x.attributes?.endDate) ?? res?.data?.[0];
      const ppId = current?.relationships?.inAppPurchasePricePoint?.data?.id;
      const pp = (res?.included ?? []).find((x) => x.id === ppId);
      if (pp?.attributes?.customerPrice != null) return Number(pp.attributes.customerPrice);
    } catch {
      // try the other kind
    }
  }
  return undefined;
}

async function iapPrice(call, all, r, iapId, p) {
  const now = await currentUsPrice(call, all, iapId);
  if (now !== null && now !== undefined && cents(now) === cents(p.price_usd)) return r.ok(`${p.id}: price is $${p.price_usd}.`);
  if (now === undefined) return r.warn(`${p.id}: couldn't read the current US price, so it was left alone. Check it in App Store Connect.`);
  const points = await all(`/v2/inAppPurchases/${iapId}/pricePoints?filter[territory]=USA&limit=200`);
  const point = points.find((x) => cents(x.attributes?.customerPrice) === cents(p.price_usd));
  if (!point) return r.error(`${p.id}: Apple has no US price point of exactly $${p.price_usd}. Pick a price Apple offers (they end in .99).`);
  const what = now === null ? `Set ${p.id}'s price to $${p.price_usd} (US base, other countries follow automatically)`
    : `Change ${p.id}'s price from $${now} to $${p.price_usd} (takes effect now; other countries follow automatically)`;
  await r.change(what, () =>
    call('POST', '/v1/inAppPurchasePriceSchedules', {
      data: {
        type: 'inAppPurchasePriceSchedules',
        relationships: {
          inAppPurchase: { data: { type: 'inAppPurchases', id: iapId } },
          baseTerritory: { data: { type: 'territories', id: 'USA' } },
          manualPrices: { data: [{ type: 'inAppPurchasePrices', id: '${price1}' }] },
        },
      },
      included: [{
        type: 'inAppPurchasePrices',
        id: '${price1}',
        attributes: { startDate: null },
        relationships: { inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: point.id } } },
      }],
    }));
}

async function iapAvailability(call, all, r, iapId, p, territories) {
  try {
    const a = await call('GET', `/v2/inAppPurchases/${iapId}/inAppPurchaseAvailability`);
    if (a?.data?.id) {
      r.ok(`${p.id}: country availability is set.`);
      return territories;
    }
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
  territories ??= await all('/v1/territories?limit=200');
  await r.change(`Make ${p.id} available in all ${territories.length} countries, and in new ones as Apple adds them`, () =>
    call('POST', '/v1/inAppPurchaseAvailabilities', {
      data: {
        type: 'inAppPurchaseAvailabilities',
        attributes: { availableInNewTerritories: true },
        relationships: {
          inAppPurchase: { data: { type: 'inAppPurchases', id: iapId } },
          availableTerritories: { data: territories.map((t) => ({ type: 'territories', id: t.id })) },
        },
      },
    }));
  return territories;
}

async function iapScreenshot(call, r, iapId, p) {
  let has = false;
  try {
    const s = await call('GET', `/v2/inAppPurchases/${iapId}/appStoreReviewScreenshot`);
    has = !!s?.data?.id;
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
  if (has) return r.ok(`${p.id}: review screenshot is uploaded.`);
  if (!p.review_screenshot) {
    return r.manual(`${p.id} needs a review screenshot (a picture of the paywall) before Apple will review it. ` +
      `Put a PNG in ops/apps/assets/ and name it as review_screenshot in ops/apps/<app>.yml, or ask Claude to take one.`);
  }
  const file = readFileSync(join(APPS_DIR, p.review_screenshot));
  await r.change(`Upload the review screenshot ${p.review_screenshot} for ${p.id}`, async () => {
    const res = await call('POST', '/v1/inAppPurchaseAppStoreReviewScreenshots', {
      data: {
        type: 'inAppPurchaseAppStoreReviewScreenshots',
        attributes: { fileName: basename(p.review_screenshot), fileSize: file.length },
        relationships: { inAppPurchaseV2: { data: { type: 'inAppPurchases', id: iapId } } },
      },
    });
    const shot = res.data;
    for (const op of shot.attributes?.uploadOperations ?? []) {
      const headers = Object.fromEntries((op.requestHeaders ?? []).map((h) => [h.name, h.value]));
      const part = file.subarray(op.offset, op.offset + op.length);
      const up = await fetch(op.url, { method: op.method, headers, body: part });
      if (!up.ok) throw new Error(`upload of part at byte ${op.offset} failed (${up.status})`);
    }
    await call('PATCH', `/v1/inAppPurchaseAppStoreReviewScreenshots/${shot.id}`, {
      data: {
        type: 'inAppPurchaseAppStoreReviewScreenshots',
        id: shot.id,
        attributes: { uploaded: true, sourceFileChecksum: createHash('md5').update(file).digest('hex') },
      },
    });
  });
}
