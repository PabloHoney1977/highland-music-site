// Offline tests. Every store is replaced by a small fake that remembers what was created,
// so each step is run twice: the first run should create things, the second should find
// everything already there and change nothing. No keys or network needed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { makeJwt } from '../lib/jwt.mjs';
import { listApps, loadApp, validate } from '../lib/factsheet.mjs';
import { Report } from '../lib/report.mjs';
import { resetSecrets } from '../lib/creds.mjs';
import { apple, appleClient, appleName } from '../lib/apple.mjs';
import { google, googleClient, playProduct } from '../lib/google.mjs';
import { revenuecat } from '../lib/revenuecat.mjs';
import { codemagic } from '../lib/codemagic.mjs';
import { parseSteps, parseArgs } from '../ops.mjs';

// ---- helpers ---------------------------------------------------------------

const quiet = () => { const log = console.log; console.log = () => {}; return () => { console.log = log; }; };

// routes: [method, RegExp on "host/path" (no query), handler(match, body, url) → [status, json]]
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const where = u.host + u.pathname;
    let body = init.body;
    if (typeof body === 'string' && body.startsWith('{')) body = JSON.parse(body);
    calls.push({ method, where, body, url });
    for (const [m, re, h] of routes) {
      const match = m === method && where.match(re);
      if (match) {
        const [status, json] = await h(match, body, u);
        return new Response(json === undefined ? '' : JSON.stringify(json), { status });
      }
    }
    return new Response(JSON.stringify({ message: `no fake for ${method} ${where}` }), { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

function withFetch(f, run) {
  const real = globalThis.fetch;
  globalThis.fetch = f;
  const restore = quiet();
  return run().finally(() => { globalThis.fetch = real; restore(); });
}

const lines = (r) => r.sections.flatMap((s) => s.lines);
const has = (r, icon, text) => lines(r).some((l) => l.startsWith(icon) && l.includes(text));

// ---- basics ----------------------------------------------------------------

test('ES256 tokens (Apple) verify with the matching public key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = makeJwt({ alg: 'ES256', kid: 'K1', payload: { iss: 'x' }, privateKeyPem: pem.replace(/\n/g, '\\n') });
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', typ: 'JWT', kid: 'K1' });
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

test('RS256 tokens (Google) verify with the matching public key', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = makeJwt({ alg: 'RS256', payload: { iss: 'sa@x' }, privateKeyPem: pem });
  const [h, p, s] = jwt.split('.');
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), createPublicKey(pem), Buffer.from(s, 'base64url')));
});

test('every fact sheet in apps/ is valid', () => {
  assert.ok(listApps().length >= 5);
  for (const slug of listApps()) assert.deepEqual(validate(loadApp(slug)), [], slug);
});

test('fact sheet checks catch the usual mistakes', () => {
  const bad = {
    name: 'X', repo: 'nope',
    stores: { apple: { bundle_id: 'com.x.y', locales: [], capabilities: ['PUSH'] } },
    products: [{ id: 'a-b', kind: 'subscription', price_usd: '19.99', name: 'N'.repeat(31), description: 'D'.repeat(56) }],
    revenuecat: { secret: 'lower', entitlement: 'pro', offering: 'default', package: '$rc_lifetime' },
  };
  const p = validate(bad).join('\n');
  for (const want of ['repo must', 'locales', '"PUSH"', 'letters, numbers', 'one_time', 'price_usd', '2–30', '1–55', 'apple_reference_name', 'NAME of a GitHub secret']) {
    assert.match(p, new RegExp(want.replace(/[$()]/g, '\\$&')), want);
  }
  assert.throws(() => loadApp('../etc/passwd'), /isn't a fact sheet name/);
});

test('steps and options', () => {
  assert.deepEqual(parseSteps('all'), ['apple', 'google', 'revenuecat', 'codemagic', 'cloudflare']);
  assert.deepEqual(parseSteps('cloudflare, apple'), ['apple', 'cloudflare']);
  assert.throws(() => parseSteps('apples'), /Unknown step/);
  assert.deepEqual(parseArgs(['x', '--apply', '--build', 'ios']).build, 'ios');
  assert.throws(() => parseArgs(['--build', 'mac']), /--build/);
  assert.throws(() => parseArgs(['--branch', 'a;rm']), /odd characters/);
});

test('Apple App ID names lose characters Apple rejects', () => {
  assert.equal(appleName('Highland Piper: Bagpipe Tools'), 'Highland Piper Bagpipe Tools');
});

test('a dry run says "Would", and the summary lists the manual steps first', async () => {
  const r = new Report({ title: 'T', apply: false });
  const restore = quiet();
  r.section('A');
  const out = await r.change('Create a thing', () => { throw new Error('must not run'); });
  r.manual('Click the button');
  restore();
  assert.equal(out, null);
  assert.ok(has(r, '📝', 'Would create a thing'));
  const md = r.markdown();
  assert.ok(md.indexOf('For you to do by hand') < md.indexOf('## A'));
});

// ---- Apple -----------------------------------------------------------------

function appleEnv() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  process.env.ASC_KEY_ID = 'KEY';
  process.env.ASC_ISSUER_ID = 'ISS';
  process.env.ASC_KEY_CONTENT = privateKey.export({ type: 'pkcs8', format: 'pem' });
  resetSecrets();
}

function fakeApple() {
  const s = { bundles: [], caps: [], apps: [], iaps: [], locs: [], sched: null, usPrice: null, avail: false, shot: false };
  const A = 'api\\.appstoreconnect\\.apple\\.com';
  const R = (p) => new RegExp(`^${A}${p}$`);
  const f = fakeFetch([
    ['GET', R('/v1/bundleIds'), () => [200, { data: s.bundles }]],
    ['POST', R('/v1/bundleIds'), (_, b) => { const x = { id: 'B1', attributes: b.data.attributes }; s.bundles.push(x); return [201, { data: x }]; }],
    ['GET', R('/v1/bundleIds/B1/bundleIdCapabilities'), () => [200, { data: s.caps }]],
    ['POST', R('/v1/bundleIdCapabilities'), (_, b) => { s.caps.push({ attributes: b.data.attributes }); return [201, { data: {} }]; }],
    ['GET', R('/v1/apps'), () => [200, { data: s.apps }]],
    ['GET', R('/v1/apps/6843668828/inAppPurchasesV2'), () => [200, { data: s.iaps }]],
    ['POST', R('/v2/inAppPurchases'), (_, b) => { const x = { id: 'IAP1', attributes: { ...b.data.attributes, state: 'MISSING_METADATA' } }; s.iaps.push(x); return [201, { data: x }]; }],
    ['GET', R('/v2/inAppPurchases/IAP1/inAppPurchaseLocalizations'), () => [200, { data: s.locs }]],
    ['POST', R('/v1/inAppPurchaseLocalizations'), (_, b) => { s.locs.push({ id: `L${s.locs.length}`, attributes: b.data.attributes }); return [201, { data: {} }]; }],
    ['PATCH', R('/v1/inAppPurchaseLocalizations/(\\w+)'), (m, b) => { Object.assign(s.locs.find((l) => l.id === m[1]).attributes, b.data.attributes); return [200, { data: {} }]; }],
    ['GET', R('/v2/inAppPurchases/IAP1/iapPriceSchedule'), () => (s.sched ? [200, { data: { id: 'S1' } }] : [404, { errors: [{ detail: 'none' }] }])],
    ['GET', R('/v1/inAppPurchasePriceSchedules/S1/manualPrices'), () => [200, {
      data: [{ id: 'P', attributes: {}, relationships: { inAppPurchasePricePoint: { data: { id: 'PP' } } } }],
      included: [{ id: 'PP', attributes: { customerPrice: String(s.usPrice) } }],
    }]],
    ['GET', R('/v2/inAppPurchases/IAP1/pricePoints'), () => [200, { data: [
      { id: 'pp1499', attributes: { customerPrice: '14.99' } }, { id: 'pp1999', attributes: { customerPrice: '19.99' } }] }]],
    ['POST', R('/v1/inAppPurchasePriceSchedules'), (_, b) => {
      s.sched = true;
      s.usPrice = b.included[0].relationships.inAppPurchasePricePoint.data.id === 'pp1999' ? 19.99 : 14.99;
      return [201, { data: {} }];
    }],
    ['GET', R('/v2/inAppPurchases/IAP1/inAppPurchaseAvailability'), () => (s.avail ? [200, { data: { id: 'AV' } }] : [404, {}])],
    ['GET', R('/v1/territories'), () => [200, { data: [{ id: 'USA' }, { id: 'GBR' }] }]],
    ['POST', R('/v1/inAppPurchaseAvailabilities'), () => { s.avail = true; return [201, { data: {} }]; }],
    ['GET', R('/v2/inAppPurchases/IAP1/appStoreReviewScreenshot'), () => [200, { data: s.shot ? { id: 'SS' } : null }]],
  ]);
  return { s, f };
}

const appleApp = () => ({ ...loadApp('highland-piper'), stores: { apple: { ...loadApp('highland-piper').stores.apple, capabilities: ['PUSH_NOTIFICATIONS'] } } });

test('Apple: brand-new app — creates the App ID, then asks a person to create the app record', async () => {
  appleEnv();
  const { s, f } = fakeApple();
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => apple(appleApp(), r, appleClient()));
  assert.equal(s.bundles[0].attributes.identifier, 'com.pablohoney.highlandear');
  assert.equal(s.caps[0].attributes.capabilityType, 'PUSH_NOTIFICATIONS');
  assert.ok(r.todo.some((t) => t.includes('New App')));
  assert.ok(f.calls.every((c) => c.method === 'GET' || c.where.includes('bundleId')), 'nothing beyond the App ID is created');
  assert.match(f.calls[0].url, /filter%5Bidentifier%5D=|filter\[identifier\]=/);
});

test('Apple: app record exists — builds the whole in-app purchase, then a second run changes nothing', async () => {
  appleEnv();
  const { s, f } = fakeApple();
  s.bundles.push({ id: 'B1', attributes: { identifier: 'com.pablohoney.highlandear' } });
  s.caps.push({ attributes: { capabilityType: 'PUSH_NOTIFICATIONS' } });
  s.apps.push({ id: '6843668828', attributes: { bundleId: 'com.pablohoney.highlandear', name: 'Highland Piper' } });
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => apple(appleApp(), r, appleClient()));
  assert.equal(r.errors, 0, lines(r).join('\n'));
  assert.equal(s.iaps[0].attributes.inAppPurchaseType, 'NON_CONSUMABLE');
  assert.deepEqual(s.locs.map((l) => l.attributes.locale), ['en-GB', 'en-US']);
  assert.equal(s.usPrice, 19.99);
  assert.ok(s.avail);
  assert.ok(r.todo.some((t) => t.includes('review screenshot')));

  const writes = () => f.calls.filter((c) => c.method !== 'GET').length;
  const before = writes();
  const r2 = new Report({ title: 'T', apply: true });
  await withFetch(f, () => apple(appleApp(), r2, appleClient()));
  assert.equal(writes(), before, 'second run must not change anything');
  assert.ok(has(r2, '✅', 'price is $19.99'));
});

test('Apple: a live product with an old price and old name — dry run reports both and changes nothing', async () => {
  appleEnv();
  const { s, f } = fakeApple();
  s.bundles.push({ id: 'B1', attributes: { identifier: 'com.pablohoney.highlandear' } });
  s.caps.push({ attributes: { capabilityType: 'PUSH_NOTIFICATIONS' } });
  s.apps.push({ id: '6843668828', attributes: { bundleId: 'com.pablohoney.highlandear' } });
  s.iaps.push({ id: 'IAP1', attributes: { productId: 'highland_ear_pro_unlock', state: 'APPROVED' } });
  s.locs.push({ id: 'L0', attributes: { locale: 'en-GB', name: 'Highland Ear Pro', description: 'old' } });
  s.sched = true; s.usPrice = 14.99; s.avail = true; s.shot = true;
  const r = new Report({ title: 'T', apply: false });
  await withFetch(f, () => apple(appleApp(), r, appleClient()));
  assert.ok(has(r, '📝', 'from $14.99 to $19.99'));
  assert.ok(has(r, '📝', '"Highland Ear Pro"'));
  assert.ok(has(r, '📝', 'en-US'));
  assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 0);
});

test('Apple: missing keys give a plain instruction, not a crash', async () => {
  delete process.env.ASC_KEY_ID;
  resetSecrets();
  const r = new Report({ title: 'T', apply: false });
  const restore = quiet();
  await apple(appleApp(), r, appleClient());
  restore();
  assert.ok(has(r, '❌', 'ASC_KEY_ID'));
});

// ---- Google ----------------------------------------------------------------

function googleEnv() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.PLAY_JSON_KEY_DATA = JSON.stringify({ client_email: 'sa@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  resetSecrets();
}

function fakeGoogle({ appExists }) {
  const s = { products: {} };
  const P = '^androidpublisher\\.googleapis\\.com/androidpublisher/v3/applications/com\\.pablohoney\\.highlandear';
  const f = fakeFetch([
    ['POST', /^oauth2\.googleapis\.com\/token$/, (_, b) => (String(b).includes('jwt-bearer') ? [200, { access_token: 'T', expires_in: 3600 }] : [400, { error: 'invalid_grant' }])],
    ['POST', new RegExp(`${P}/edits$`), () => (appExists ? [200, { id: 'E1' }] : [404, { error: { message: 'Package not found: com.pablohoney.highlandear.' } }])],
    ['DELETE', new RegExp(`${P}/edits/E1$`), () => [204]],
    ['GET', new RegExp(`${P}/inappproducts/(\\w+)$`), (m) => (s.products[m[1]] ? [200, s.products[m[1]]] : [404, { error: { message: 'not found' } }])],
    ['POST', new RegExp(`${P}/inappproducts$`), (_, b) => { s.products[b.sku] = b; return [200, b]; }],
    ['PUT', new RegExp(`${P}/inappproducts/(\\w+)$`), (m, b) => { s.products[m[1]] = b; return [200, b]; }],
  ]);
  return { s, f };
}

test('Google: the app isn\'t in Play yet — one manual step, nothing created', async () => {
  googleEnv();
  const { f } = fakeGoogle({ appExists: false });
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => google(loadApp('highland-piper'), r, googleClient()));
  assert.ok(r.todo.some((t) => t.includes('Create app')));
  assert.equal(r.errors, 0);
});

test('Google: creates the product at $19.99, then a second run finds it matching', async () => {
  googleEnv();
  const { s, f } = fakeGoogle({ appExists: true });
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => google(loadApp('highland-piper'), r, googleClient()));
  assert.equal(s.products.highland_ear_pro_unlock.defaultPrice.priceMicros, '19990000');
  const r2 = new Report({ title: 'T', apply: true });
  await withFetch(f, () => google(loadApp('highland-piper'), r2, googleClient()));
  assert.ok(has(r2, '✅', 'exists and matches'));
});

test('Google: a price change drops the old per-country prices so Google recalculates them', async () => {
  googleEnv();
  const { s, f } = fakeGoogle({ appExists: true });
  const p = loadApp('highland-piper').products[0];
  s.products[p.id] = { ...playProduct('com.pablohoney.highlandear', { ...p, price_usd: 14.99 }), prices: { GB: { priceMicros: '1', currency: 'GBP' } } };
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => google(loadApp('highland-piper'), r, googleClient()));
  assert.ok(has(r, '🛠️', 'price $14.99 → $19.99'));
  assert.equal(s.products[p.id].prices, undefined);
  assert.equal(s.products[p.id].defaultPrice.priceMicros, '19990000');
});

// ---- RevenueCat --------------------------------------------------------------

function fakeRevenueCat() {
  const s = { apps: [], products: [], ents: [], entProducts: {}, offerings: [], packages: {}, pkgProducts: {}, n: 0 };
  const id = (p) => `${p}${++s.n}`;
  const R = (p) => new RegExp(`^api\\.revenuecat\\.com/v2/projects${p}$`);
  const f = fakeFetch([
    ['GET', R(''), () => [200, { items: [{ id: 'proj1', name: 'Highland Ear' }] }]],
    ['GET', R('/proj1/apps'), () => [200, { items: s.apps }]],
    ['POST', R('/proj1/apps'), (_, b) => { const a = { id: id('app'), ...b }; s.apps.push(a); return [201, a]; }],
    ['GET', R('/proj1/apps/(\\w+)/public_api_keys'), (m) => [200, { items: [{ key: `${s.apps.find((a) => a.id === m[1]).type === 'app_store' ? 'appl' : 'goog'}_KEY` }] }]],
    ['GET', R('/proj1/products'), () => [200, { items: s.products }]],
    ['POST', R('/proj1/products'), (_, b) => { const p = { id: id('prod'), ...b }; s.products.push(p); return [201, p]; }],
    ['GET', R('/proj1/entitlements'), () => [200, { items: s.ents }]],
    ['POST', R('/proj1/entitlements'), (_, b) => { const e = { id: id('ent'), ...b }; s.ents.push(e); return [201, e]; }],
    ['GET', R('/proj1/entitlements/(\\w+)/products'), (m) => [200, { items: (s.entProducts[m[1]] ?? []).map((pid) => ({ id: pid })) }]],
    ['POST', R('/proj1/entitlements/(\\w+)/actions/attach_products'), (m, b) => { (s.entProducts[m[1]] ??= []).push(...b.product_ids); return [200, {}]; }],
    ['GET', R('/proj1/offerings'), () => [200, { items: s.offerings }]],
    ['POST', R('/proj1/offerings'), (_, b) => { const o = { id: id('ofr'), is_current: false, ...b }; s.offerings.push(o); return [201, o]; }],
    ['POST', R('/proj1/offerings/(ofr\\d+)'), (m, b) => { Object.assign(s.offerings.find((o) => o.id === m[1]), b); return [200, {}]; }],
    ['GET', R('/proj1/offerings/(\\w+)/packages'), (m) => [200, { items: s.packages[m[1]] ?? [] }]],
    ['POST', R('/proj1/offerings/(\\w+)/packages'), (m, b) => { const p = { id: id('pkg'), ...b }; (s.packages[m[1]] ??= []).push(p); return [201, p]; }],
    ['GET', R('/proj1/packages/(\\w+)/products'), (m) => [200, { items: (s.pkgProducts[m[1]] ?? []).map((pid) => ({ product: { id: pid }, eligibility_criteria: 'all' })) }]],
    ['POST', R('/proj1/packages/(\\w+)/actions/attach_products'), (m, b) => { (s.pkgProducts[m[1]] ??= []).push(...b.products.map((x) => x.product_id)); return [200, {}]; }],
  ]);
  return { s, f };
}

test('RevenueCat: an empty project gets apps, products, entitlement, offering and package — then a second run changes nothing', async () => {
  process.env.REVENUECAT_KEY_HIGHLAND_PIPER = 'sk_test';
  resetSecrets();
  const { s, f } = fakeRevenueCat();
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => revenuecat(loadApp('highland-piper'), r));
  assert.equal(r.errors, 0, lines(r).join('\n'));
  assert.deepEqual(s.apps.map((a) => a.type), ['app_store', 'play_store']);
  assert.equal(s.products.length, 2, 'one product per store');
  assert.equal(s.ents[0].lookup_key, 'highland_ear_pro');
  assert.equal(s.entProducts[s.ents[0].id].length, 2);
  assert.ok(s.offerings[0].is_current);
  const pkg = s.packages[s.offerings[0].id][0];
  assert.equal(pkg.lookup_key, '$rc_lifetime');
  assert.equal(s.pkgProducts[pkg.id].length, 2);
  assert.ok(has(r, 'ℹ️', 'appl_KEY'));
  assert.equal(r.todo.length, 2, 'the two key uploads are manual');
  assert.equal(f.calls[0].url.includes('limit=100'), true);

  const writes = () => f.calls.filter((c) => c.method !== 'GET').length;
  const before = writes();
  const r2 = new Report({ title: 'T', apply: true });
  await withFetch(f, () => revenuecat(loadApp('highland-piper'), r2));
  assert.equal(writes(), before, 'second run must not change anything');
  assert.equal(r2.todo.length, 0);
});

test('RevenueCat: never takes "current" away from another offering', async () => {
  process.env.REVENUECAT_KEY_HIGHLAND_PIPER = 'sk_test';
  resetSecrets();
  const { s, f } = fakeRevenueCat();
  s.offerings.push({ id: 'ofr90', lookup_key: 'black_friday', is_current: true });
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => revenuecat(loadApp('highland-piper'), r));
  assert.ok(s.offerings.find((o) => o.lookup_key === 'black_friday').is_current);
  assert.ok(has(r, '⚠️', 'Another offering is the current one'));
});

// ---- Codemagic ---------------------------------------------------------------

test('Codemagic: finds the app by repo, starts a build and reports where it failed', async () => {
  let polls = 0;
  const f = fakeFetch([
    ['GET', /^api\.codemagic\.io\/apps$/, () => [200, { applications: [
      { _id: 'other', appName: 'X', repository: { htmlUrl: 'https://github.com/PabloHoney1977/Jazz-Guitar-App' } },
      { _id: 'cm1', appName: 'Bagpipe-ear-training', repository: { htmlUrl: 'https://github.com/PabloHoney1977/Bagpipe-ear-training' } }] }]],
    ['POST', /^api\.codemagic\.io\/builds$/, (_, b) => (b.appId === 'cm1' && b.workflowId === 'ios-app-store' ? [200, { buildId: 'b1' }] : [400, { message: 'wrong' }])],
    ['GET', /^api\.codemagic\.io\/builds\/b1$/, () => [200, { build: { status: ++polls < 2 ? 'building' : 'failed', buildActions: [{ name: 'Build and sign IPA', status: 'failed' }] } }]],
  ]);
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => codemagic(loadApp('highland-piper'), r, { client: { call: (m, p, b) => import('../lib/http.mjs').then(({ request }) => request(m, `https://api.codemagic.io${p}`, { body: b })) }, build: 'ios', pollMs: 1 }));
  assert.ok(has(r, '✅', 'https://codemagic.io/app/cm1'));
  assert.ok(has(r, '❌', 'at the step "Build and sign IPA"'));
});

test('Codemagic: an app that isn\'t connected yet becomes one manual step', async () => {
  const f = fakeFetch([['GET', /^api\.codemagic\.io\/apps$/, () => [200, { applications: [] }]]]);
  const r = new Report({ title: 'T', apply: true });
  await withFetch(f, () => codemagic(loadApp('archtone'), r, { client: { call: (m, p) => import('../lib/http.mjs').then(({ request }) => request(m, `https://api.codemagic.io${p}`)) }, build: 'ios' }));
  assert.ok(r.todo.some((t) => t.includes('Add application')));
  assert.ok(has(r, '⏭️', 'No build started'));
});

test('the GitHub workflow\'s app menu lists exactly the fact sheets in apps/', async () => {
  const { readFileSync } = await import('node:fs');
  const YAML = (await import('yaml')).default;
  const wf = YAML.parse(readFileSync(new URL('../../.github/workflows/wire-up.yml', import.meta.url), 'utf8'));
  assert.deepEqual([...wf.on.workflow_dispatch.inputs.app.options].sort(), listApps());
});

test('Cloudflare: a repo its GitHub app can\'t see gets a plain instruction, not Cloudflare\'s wording', async () => {
  const { cloudflare } = await import('../lib/cloudflare.mjs');
  const { request } = await import('../lib/http.mjs');
  const f = fakeFetch([
    ['GET', /^api\.cloudflare\.com\/client\/v4\/accounts$/, () => [200, { result: [{ id: 'acc' }] }]],
    ['GET', /\/pages\/projects\/piobaireachd-lab$/, () => [404, { errors: [{ message: 'not found' }] }]],
    ['POST', /\/pages\/projects$/, () => [401, { errors: [{ message: 'The project is linked to a repository that no longer exists' }] }]],
  ]);
  const r = new Report({ title: 'T', apply: true });
  const client = { call: (m, p, b) => request(m, `https://api.cloudflare.com/client/v4${p}`, { body: b }) };
  await withFetch(f, () => cloudflare(loadApp('piobaireachd-lab'), r, client));
  assert.ok(has(r, '❌', 'github.com/settings/installations'));
});
