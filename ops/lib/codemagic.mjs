// Codemagic (REST API). What this step does:
//   1. Finds the app's Codemagic project by its GitHub repo. Adding a private repo to
//      Codemagic goes through their GitHub connection, so if it's missing that's one manual click.
//   2. With --build, starts a build and (unless --no-wait) waits for it, so the result —
//      including the failing step — shows up right here in the report.
//
// Secret: CODEMAGIC_TOKEN (Codemagic → User settings → Integrations → Codemagic API).
// Shared Apple signing keys belong in Codemagic's team-level variable group
// "appstore_credentials", set once for every app (see ops/SETUP.md).

import { request } from './http.mjs';
import { secret } from './creds.mjs';

const BASE = 'https://api.codemagic.io';
const DONE = new Set(['finished', 'failed', 'canceled', 'timeout', 'skipped', 'warning']);

export function codemagicClient() {
  const tok = secret('CODEMAGIC_TOKEN');
  if (!tok) return null;
  return { call: (method, path, body) => request(method, BASE + path, { headers: { 'x-auth-token': tok }, body }) };
}

export async function codemagic(app, r, { client, build = 'none', branch = 'main', wait = true, pollMs = 30000, maxMinutes = 90 } = {}) {
  r.section('Codemagic');
  const cm = app.codemagic;
  if (!cm) return r.skip('This app has no Codemagic section in its fact sheet.');
  client ??= codemagicClient();
  if (!client) return r.error('Codemagic key is missing. Add the GitHub secret CODEMAGIC_TOKEN (see ops/SETUP.md, step 4).');
  const { call } = client;

  const res = await call('GET', '/apps');
  const want = app.repo.toLowerCase();
  const cmApp = (res?.applications ?? []).find((a) => {
    const url = String(a.repository?.htmlUrl ?? a.repository?.url ?? '').toLowerCase();
    return url.endsWith(`/${want}`) || url.endsWith(`/${want}.git`) || url.includes(`:${want}.git`);
  });
  if (!cmApp) {
    r.manual(`Add the app to Codemagic: https://codemagic.io/apps → **Add application** → GitHub → ${app.repo} → project type **Capacitor** (or Other). It reads codemagic.yaml by itself.`);
    if (build !== 'none') r.skip('No build started — the app isn\'t in Codemagic yet.');
    return;
  }
  r.ok(`Codemagic app "${cmApp.appName}" is connected to ${app.repo}: https://codemagic.io/app/${cmApp._id}`);

  if (build === 'none') return;
  const which = build === 'both' ? Object.keys(cm.workflows) : [build];
  const started = [];
  for (const platform of which) {
    const workflowId = cm.workflows[platform];
    if (!workflowId) {
      r.error(`No ${platform} workflow in the fact sheet (codemagic.workflows.${platform}).`);
      continue;
    }
    const out = await r.change(`Start the ${platform} build (workflow ${workflowId}, branch ${branch})`, () =>
      call('POST', '/builds', { appId: cmApp._id, workflowId, branch }));
    if (out?.buildId) {
      const link = `https://codemagic.io/app/${cmApp._id}/build/${out.buildId}`;
      r.info(`${platform} build: ${link}`);
      started.push({ platform, id: out.buildId, link });
    }
  }
  if (!wait) return;

  const deadline = Date.now() + maxMinutes * 60000;
  for (const b of started) {
    let status = 'queued';
    let detail = null;
    while (!DONE.has(status) && Date.now() < deadline) {
      await new Promise((ok) => setTimeout(ok, pollMs));
      try {
        detail = (await call('GET', `/builds/${b.id}`))?.build;
        status = detail?.status ?? status;
      } catch (e) {
        console.log(`(still waiting; status check failed: ${e.message})`);
      }
    }
    if (status === 'finished') r.ok(`${b.platform} build finished: ${b.link}`);
    else if (!DONE.has(status)) r.warn(`${b.platform} build is still ${status} after ${maxMinutes} minutes: ${b.link}`);
    else {
      const failedStep = (detail?.buildActions ?? []).find((s) => s.status === 'failed');
      r.error(`${b.platform} build ${status}${failedStep ? ` at the step "${failedStep.name}"` : ''}${detail?.message ? `: ${detail.message}` : ''}. Log: ${b.link}`);
    }
  }
}
