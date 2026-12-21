// RevenueCat (REST API v2). What this step does, for the app's RevenueCat project:
//   1. An App Store app and a Play Store app inside the project (for each store in the fact sheet).
//   2. Each product, once per store app.
//   3. The entitlement (e.g. "pro"), with every product attached.
//   4. The offering (usually "default") and its package (usually "$rc_lifetime"), holding the products.
//   5. Prints the public SDK keys (appl_…, goog_…) — those go in the app's code.
// What it can't do: upload the In-App Purchase key / service-account file that lets
// RevenueCat check receipts. That's a dashboard upload, listed as a manual step when needed.
//
// Secret: each RevenueCat project has its own secret key, so the fact sheet names it
// (revenuecat.secret, e.g. REVENUECAT_KEY_ARCHTONE).

import { request } from './http.mjs';
import { secret } from './creds.mjs';

const BASE = 'https://api.revenuecat.com/v2';

export function revenuecatClient(secretName) {
  const key = secret(secretName);
  if (!key) return null;
  const call = (method, path, body) => request(method, BASE + path, { headers: { authorization: `Bearer ${key}` }, body });
  const all = async (path) => {
    const items = [];
    let next = path + (path.includes('?') ? '&' : '?') + 'limit=100';
    while (next) {
      const page = await call('GET', next);
      items.push(...(page?.items ?? []));
      // next_page is a full path starting with /v2
      next = page?.next_page ? page.next_page.replace(/^\/v2/, '') : null;
    }
    return items;
  };
  return { call, all };
}

const STORES = [
  { key: 'apple', type: 'app_store', label: 'App Store', field: 'app_store', idField: 'bundle_id', cfgField: 'bundle_id', sdkPrefix: 'appl_' },
  { key: 'google', type: 'play_store', label: 'Play Store', field: 'play_store', idField: 'package_name', cfgField: 'package', sdkPrefix: 'goog_' },
];

export async function revenuecat(app, r, client) {
  r.section('RevenueCat');
  const rc = app.revenuecat;
  if (!rc) return r.skip('This app has no RevenueCat section in its fact sheet.');
  client ??= revenuecatClient(rc.secret);
  if (!client) return r.error(`RevenueCat key is missing. Add the GitHub secret ${rc.secret} (see ops/SETUP.md, step 3).`);
  const { call, all } = client;

  // The key belongs to one project, so normally exactly one comes back.
  const projects = await all('/projects');
  const project = rc.project ? projects.find((p) => p.name === rc.project) ?? projects[0] : projects[0];
  if (!project) return r.error(`The key in ${rc.secret} can't see any RevenueCat project.`);
  if (rc.project && project.name !== rc.project) r.warn(`No project named "${rc.project}"; using "${project.name}".`);
  else r.ok(`Project "${project.name}".`);
  const P = `/projects/${project.id}`;

  // 1. Store apps
  const existingApps = await all(`${P}/apps`);
  const storeApps = []; // { store, id|null }
  for (const s of STORES) {
    const cfg = app.stores?.[s.key];
    if (!cfg) continue;
    const want = cfg[s.cfgField];
    let a = existingApps.find((x) => x.type === s.type && x[s.field]?.[s.idField] === want);
    if (a) r.ok(`${s.label} app for ${want} exists.`);
    else {
      a = await r.change(`Add the ${s.label} app for ${want}`, () =>
        call('POST', `${P}/apps`, { name: `${app.name} (${s.label})`, type: s.type, [s.field]: { [s.idField]: want } }));
      r.manual(s.key === 'apple'
        ? `In RevenueCat → ${app.name} (App Store) → App settings, upload the **In-App Purchase key** (.p8) so RevenueCat can check purchases. The same key works for every app.`
        : `In RevenueCat → ${app.name} (Play Store) → App settings, upload the **service-account JSON** so RevenueCat can check purchases.`);
    }
    storeApps.push({ store: s, id: a?.id ?? null });
  }

  // 2. Products, one per store app
  const existingProducts = await all(`${P}/products`);
  const productIds = []; // RevenueCat ids, for attaching
  for (const sa of storeApps) {
    for (const p of app.products ?? []) {
      const have = sa.id && existingProducts.find((x) => x.app_id === sa.id && x.store_identifier === p.id);
      if (have) {
        r.ok(`${sa.store.label} product ${p.id} exists.`);
        productIds.push(have.id);
        continue;
      }
      const made = await r.change(`Add the ${sa.store.label} product ${p.id}`, () => {
        if (!sa.id) throw new Error(`the ${sa.store.label} app wasn't created`);
        return call('POST', `${P}/products`, { store_identifier: p.id, app_id: sa.id, type: 'non_consumable', display_name: p.name });
      });
      if (made?.id) productIds.push(made.id);
    }
  }

  // 3. Entitlement
  const ents = await all(`${P}/entitlements`);
  let ent = ents.find((e) => e.lookup_key === rc.entitlement);
  if (ent) r.ok(`Entitlement "${rc.entitlement}" exists.`);
  else ent = await r.change(`Create the entitlement "${rc.entitlement}"`, () =>
    call('POST', `${P}/entitlements`, { lookup_key: rc.entitlement, display_name: rc.entitlement_name ?? rc.entitlement }));
  if (ent?.id) {
    const attached = new Set((await all(`${P}/entitlements/${ent.id}/products`)).map((x) => x.id));
    const missing = productIds.filter((id) => !attached.has(id));
    if (missing.length) await r.change(`Attach ${missing.length} product(s) to "${rc.entitlement}"`, () =>
      call('POST', `${P}/entitlements/${ent.id}/actions/attach_products`, { product_ids: missing }));
    else if (productIds.length) r.ok(`Every product is attached to "${rc.entitlement}".`);
  } else if (!r.apply && app.products?.length) r.info(`Products get attached to "${rc.entitlement}" once it exists.`);

  // 4. Offering + package
  const offerings = await all(`${P}/offerings`);
  let off = offerings.find((o) => o.lookup_key === rc.offering);
  if (off) r.ok(`Offering "${rc.offering}" exists${off.is_current ? ' and is the current one' : ''}.`);
  else off = await r.change(`Create the offering "${rc.offering}"`, () =>
    call('POST', `${P}/offerings`, { lookup_key: rc.offering, display_name: rc.offering_name ?? 'Default' }));
  if (off?.id && !off.is_current) {
    // Only claim "current" when nothing else has it — switching a live app's paywall is a person's call.
    if (offerings.some((o) => o.is_current && o.id !== off.id)) r.warn(`Another offering is the current one, so "${rc.offering}" was left as it is.`);
    else await r.change(`Make "${rc.offering}" the current offering`, () => call('POST', `${P}/offerings/${off.id}`, { is_current: true }));
  }
  if (off?.id) {
    const pkgs = await all(`${P}/offerings/${off.id}/packages`);
    let pkg = pkgs.find((x) => x.lookup_key === rc.package);
    if (pkg) r.ok(`Package "${rc.package}" exists.`);
    else pkg = await r.change(`Create the package "${rc.package}" in "${rc.offering}"`, () =>
      call('POST', `${P}/offerings/${off.id}/packages`, { lookup_key: rc.package, display_name: rc.package_name ?? 'Lifetime', position: 1 }));
    if (pkg?.id) {
      const inPkg = new Set((await all(`${P}/packages/${pkg.id}/products`)).map((x) => x.product?.id ?? x.id));
      const missing = productIds.filter((id) => !inPkg.has(id));
      if (missing.length) await r.change(`Put ${missing.length} product(s) in the "${rc.package}" package`, () =>
        call('POST', `${P}/packages/${pkg.id}/actions/attach_products`, {
          products: missing.map((product_id) => ({ product_id, eligibility_criteria: 'all' })),
        }));
      else if (productIds.length) r.ok(`Every product is in "${rc.package}".`);
    }
  }

  // 5. Public SDK keys (safe to ship in the app)
  for (const sa of storeApps) {
    if (!sa.id) continue;
    try {
      const keys = await all(`${P}/apps/${sa.id}/public_api_keys`);
      const k = keys.find((x) => String(x.key).startsWith(sa.store.sdkPrefix)) ?? keys[0];
      if (k) r.info(`${sa.store.label} SDK key for the app's code: \`${k.key}\``);
    } catch (e) {
      r.warn(`Couldn't read the ${sa.store.label} SDK key: ${e.message}`);
    }
  }
}
