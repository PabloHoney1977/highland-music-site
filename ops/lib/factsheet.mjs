// Reads and checks an app's fact sheet (apps/<slug>.yml). See apps/_template.yml for every field.
// Checks are offline and run on every push, so a typo is caught before anything talks to a store.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const APPS_DIR = join(ROOT, 'apps');

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const BUNDLE = /^[A-Za-z0-9.-]+\.[A-Za-z0-9.-]+$/;
const PRODUCT_ID = /^[A-Za-z0-9._]+$/; // what both stores accept
const CAPS = new Set([
  'ICLOUD', 'IN_APP_PURCHASE', 'GAME_CENTER', 'PUSH_NOTIFICATIONS', 'WALLET', 'INTER_APP_AUDIO', 'MAPS',
  'ASSOCIATED_DOMAINS', 'PERSONAL_VPN', 'APP_GROUPS', 'HEALTHKIT', 'HOMEKIT', 'WIRELESS_ACCESSORY_CONFIGURATION',
  'APPLE_PAY', 'DATA_PROTECTION', 'SIRIKIT', 'NETWORK_EXTENSIONS', 'MULTIPATH', 'HOT_SPOT', 'NFC_TAG_READING',
  'CLASSKIT', 'AUTOFILL_CREDENTIAL_PROVIDER', 'ACCESS_WIFI_INFORMATION', 'NETWORK_CUSTOM_PROTOCOL',
  'COREMEDIA_HLS_LOW_LATENCY', 'SYSTEM_EXTENSION_INSTALL', 'USER_MANAGEMENT', 'APPLE_ID_AUTH',
]);

export function listApps() {
  return readdirSync(APPS_DIR)
    .filter((f) => f.endsWith('.yml') && !f.startsWith('_'))
    .map((f) => f.slice(0, -4))
    .sort();
}

export function loadApp(slug) {
  if (!SLUG.test(slug || '')) throw new Error(`"${slug}" isn't a fact sheet name. Use one of: ${listApps().join(', ')}`);
  const path = join(APPS_DIR, `${slug}.yml`);
  if (!existsSync(path)) throw new Error(`No fact sheet apps/${slug}.yml. Use one of: ${listApps().join(', ')}`);
  const app = YAML.parse(readFileSync(path, 'utf8')) ?? {};
  app.slug = slug;
  return app;
}

// Returns a list of problems in plain English; empty means the sheet is fine.
export function validate(app) {
  const p = [];
  const need = (cond, msg) => { if (!cond) p.push(msg); };

  need(typeof app.name === 'string' && app.name.trim(), 'name is missing');
  need(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(app.repo || ''), 'repo must look like Owner/repo-name');

  const apple = app.stores?.apple;
  if (apple) {
    need(BUNDLE.test(apple.bundle_id || ''), 'stores.apple.bundle_id must look like com.pablohoney.something');
    if (apple.app_id != null) need(/^\d+$/.test(String(apple.app_id)), 'stores.apple.app_id must be the number from App Store Connect → App Information → Apple ID');
    need(Array.isArray(apple.locales) && apple.locales.length > 0, 'stores.apple.locales needs at least one language, e.g. [en-US]');
    for (const c of apple.capabilities ?? []) need(CAPS.has(c), `stores.apple.capabilities: "${c}" isn't one of Apple's capability names`);
  }
  const google = app.stores?.google;
  if (google) need(BUNDLE.test(google.package || ''), 'stores.google.package must look like com.pablohoney.something');

  const products = app.products ?? [];
  need(Array.isArray(products), 'products must be a list');
  const seen = new Set();
  for (const [i, pr] of products.entries()) {
    const at = `products[${i}]${pr?.id ? ` (${pr.id})` : ''}`;
    need(PRODUCT_ID.test(pr?.id || ''), `${at}: id may only use letters, numbers, dots and underscores`);
    need(!seen.has(pr?.id), `${at}: the same id is listed twice`);
    seen.add(pr?.id);
    need(pr?.kind === 'one_time', `${at}: kind must be one_time (subscriptions aren't supported yet)`);
    need(typeof pr?.price_usd === 'number' && pr.price_usd > 0, `${at}: price_usd must be a number like 19.99`);
    need(typeof pr?.name === 'string' && pr.name.length >= 2 && pr.name.length <= 30, `${at}: name must be 2–30 characters (Apple's limit)`);
    need(typeof pr?.description === 'string' && pr.description.length <= 55 && pr.description.length > 0,
      `${at}: description must be 1–55 characters (Apple's limit) — it's ${pr?.description?.length ?? 0}`);
    if (apple) need(typeof pr?.apple_reference_name === 'string' && pr.apple_reference_name.length <= 64,
      `${at}: apple_reference_name is needed (up to 64 characters; only you see it in App Store Connect)`);
    if (pr?.review_screenshot) need(existsSync(join(APPS_DIR, pr.review_screenshot)),
      `${at}: review_screenshot apps/${pr.review_screenshot} doesn't exist`);
  }

  const rc = app.revenuecat;
  if (rc) {
    need(/^[A-Z0-9_]+$/.test(rc.secret || ''), 'revenuecat.secret must be the NAME of a GitHub secret, like REVENUECAT_KEY_ARCHTONE');
    need(PRODUCT_ID.test(rc.entitlement || ''), 'revenuecat.entitlement is missing');
    need(typeof rc.offering === 'string' && rc.offering, 'revenuecat.offering is missing (usually "default")');
    need(typeof rc.package === 'string' && rc.package, 'revenuecat.package is missing (usually "$rc_lifetime")');
    need(products.length > 0, 'revenuecat is set up but products is empty');
  }

  const cm = app.codemagic;
  if (cm) need(cm.workflows && typeof cm.workflows === 'object' && Object.keys(cm.workflows).length,
    'codemagic.workflows needs at least one entry, e.g. ios: ios-app-store');

  const cf = app.cloudflare;
  if (cf?.pages) {
    need(/^[a-z0-9-]+$/.test(cf.pages.project || ''), 'cloudflare.pages.project must be lower-case letters, numbers and dashes');
    need(typeof cf.pages.output_dir === 'string', 'cloudflare.pages.output_dir is missing (use "." for a plain site)');
  }

  return p;
}

// Prices are compared in cents so 19.99 and "19.99" and 19.990 all match.
export const cents = (x) => Math.round(Number(x) * 100);
