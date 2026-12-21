// Cloudflare (API v4). What this step does:
//   1. Pages site — creates it, connected to the GitHub repo, if missing. Every push to the
//      production branch then redeploys it. (Needs Cloudflare's GitHub app to see the repo.)
//   2. Workers — checks they exist. Workers are deployed from their repo with `wrangler deploy`,
//      not created here.
//   3. D1 databases — checks they exist.
//
// Secrets: CLOUDFLARE_API_TOKEN (and optionally CLOUDFLARE_ACCOUNT_ID). Inside a Claude
// session the network proxy adds the key itself, so the step runs there with no secret.

import { request, isNotFound } from './http.mjs';
import { secret } from './creds.mjs';

const BASE = 'https://api.cloudflare.com/client/v4';

export function cloudflareClient() {
  const tok = secret('CLOUDFLARE_API_TOKEN');
  const headers = tok ? { authorization: `Bearer ${tok}` } : {};
  const call = (method, path, body) => request(method, BASE + path, { headers, body });
  return { call, hasToken: !!tok };
}

export async function cloudflare(app, r, client = cloudflareClient()) {
  r.section('Cloudflare');
  const cf = app.cloudflare;
  if (!cf) return r.skip('This app has no Cloudflare section in its fact sheet.');
  const { call } = client;

  let account = secret('CLOUDFLARE_ACCOUNT_ID');
  if (!account) {
    try {
      account = (await call('GET', '/accounts'))?.result?.[0]?.id;
    } catch (e) {
      return r.error(`Couldn't reach Cloudflare: ${e.message}. Add the GitHub secret CLOUDFLARE_API_TOKEN (see ops/SETUP.md, step 5).`);
    }
    if (!account) return r.error('The Cloudflare key can\'t see any account.');
  }
  const A = `/accounts/${account}`;

  if (cf.pages) {
    const pg = cf.pages;
    const branch = pg.branch ?? 'main';
    let have = null;
    try {
      have = (await call('GET', `${A}/pages/projects/${pg.project}`))?.result;
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    if (have) {
      const src = have.source?.config;
      r.ok(`Pages site "${pg.project}" exists: https://${have.subdomain}` +
        (src ? ` (deploys from ${src.owner}/${src.repo_name}, branch ${src.production_branch})` : ' (not connected to GitHub — deployed by upload)'));
      for (const d of have.domains ?? []) if (!d.endsWith('.pages.dev')) r.info(`Custom domain: ${d}`);
    } else {
      const [owner, repo] = app.repo.split('/');
      await r.change(`Create the Pages site "${pg.project}" from ${app.repo} (branch ${branch}, build "${pg.build_command ?? 'none'}", output ${pg.output_dir})`, () =>
        call('POST', `${A}/pages/projects`, {
          name: pg.project,
          production_branch: branch,
          build_config: { build_command: pg.build_command ?? '', destination_dir: pg.output_dir },
          source: { type: 'github', config: { owner, repo_name: repo, production_branch: branch, deployments_enabled: true, production_deployments_enabled: true } },
        }).catch((e) => {
          // Cloudflare's wording when its GitHub app isn't allowed to see the repo is
          // "linked to a repository that no longer exists" — misleading, so say what to click.
          if (/repositor/i.test(e.message)) throw new Error(`Cloudflare's GitHub connection can't see ${app.repo}. ` +
            `Give it access: https://github.com/settings/installations → Cloudflare Workers and Pages → Configure → ` +
            `Repository access → add ${repo} → Save. Then run this again.`);
          throw e;
        }));
    }
  }

  if (cf.workers?.length) {
    const scripts = new Set(((await call('GET', `${A}/workers/scripts`))?.result ?? []).map((s) => s.id));
    for (const w of cf.workers) {
      if (scripts.has(w)) r.ok(`Worker "${w}" is deployed.`);
      else r.manual(`Worker "${w}" isn't deployed. Deploy it from ${app.repo} with \`npx wrangler deploy\` (Claude can do this in a session).`);
    }
  }

  if (cf.d1?.length) {
    try {
      const dbs = new Set(((await call('GET', `${A}/d1/database`))?.result ?? []).map((d) => d.name));
      for (const d of cf.d1) {
        if (dbs.has(d)) r.ok(`D1 database "${d}" exists.`);
        else r.manual(`D1 database "${d}" doesn't exist. See ${app.repo}'s db/README.md before creating it.`);
      }
    } catch (e) {
      r.warn(`Couldn't list D1 databases — the Cloudflare key probably lacks D1 permission (${e.message}).`);
    }
  }
}
