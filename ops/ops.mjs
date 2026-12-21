#!/usr/bin/env -S node --disable-warning=UNDICI-EHPA
// Wire an app up to the stores and services, from its fact sheet in apps/.
//
//   node ops.mjs list                      the apps that have a fact sheet
//   node ops.mjs check                     check every fact sheet (offline, no keys needed)
//   node ops.mjs <app> [steps] [options]   look at (and with --apply, fix) one app
//
//   steps    all (default), or any of: apple,google,revenuecat,codemagic,cloudflare
//   --apply           make the changes. Without it nothing is changed: it only reports.
//   --build ios|android|both   start a Codemagic build (needs --apply)
//   --branch NAME     branch to build (default main)
//   --no-wait         don't wait for the build to finish
//
// Normally run from GitHub → Actions → "Wire up an app" (see README.md).

import { appendFileSync } from 'node:fs';
import { listApps, loadApp, validate } from './lib/factsheet.mjs';
import { Report } from './lib/report.mjs';
import { apple } from './lib/apple.mjs';
import { google } from './lib/google.mjs';
import { revenuecat } from './lib/revenuecat.mjs';
import { codemagic } from './lib/codemagic.mjs';
import { cloudflare } from './lib/cloudflare.mjs';

export const STEPS = ['apple', 'google', 'revenuecat', 'codemagic', 'cloudflare'];

export function parseArgs(argv) {
  const opts = { apply: false, build: 'none', branch: 'main', wait: true, positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--no-wait') opts.wait = false;
    else if (a === '--build') opts.build = argv[++i];
    else if (a === '--branch') opts.branch = argv[++i];
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else opts.positional.push(a);
  }
  if (!['none', 'ios', 'android', 'both'].includes(opts.build)) throw new Error('--build must be ios, android or both');
  if (!/^[A-Za-z0-9._/-]+$/.test(opts.branch)) throw new Error('--branch has odd characters');
  return opts;
}

export function parseSteps(text) {
  const raw = (text ?? 'all').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!raw.length || raw.includes('all')) return [...STEPS];
  for (const s of raw) if (!STEPS.includes(s)) throw new Error(`Unknown step "${s}". Use all, or any of: ${STEPS.join(', ')}`);
  return STEPS.filter((s) => raw.includes(s)); // always in the same order
}

function writeSummary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [cmd, stepText] = opts.positional;

  if (!cmd || cmd === 'help') {
    console.log('Usage: node ops.mjs list | check | <app> [steps] [--apply] [--build ios|android|both] [--branch main] [--no-wait]');
    return 0;
  }
  if (cmd === 'list') {
    for (const slug of listApps()) console.log(`${slug.padEnd(20)} ${loadApp(slug).name}`);
    return 0;
  }
  if (cmd === 'check') {
    let bad = 0;
    for (const slug of listApps()) {
      const problems = validate(loadApp(slug));
      if (problems.length) {
        bad++;
        console.log(`❌ apps/${slug}.yml`);
        for (const p of problems) console.log(`   - ${p}`);
      } else console.log(`✅ apps/${slug}.yml`);
    }
    return bad ? 1 : 0;
  }

  const app = loadApp(cmd);
  const problems = validate(app);
  if (problems.length) {
    console.log(`apps/${cmd}.yml has problems — fix them first:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    writeSummary(`# ${app.name}\n\n**apps/${cmd}.yml has problems:**\n\n${problems.map((p) => `- ${p}`).join('\n')}`);
    return 1;
  }
  const steps = parseSteps(stepText);
  if (opts.build !== 'none' && !steps.includes('codemagic')) steps.push('codemagic');

  const r = new Report({ title: `${app.name} — ${opts.apply ? 'wire-up' : 'dry run'}`, apply: opts.apply });
  const run = {
    apple: () => apple(app, r),
    google: () => google(app, r),
    revenuecat: () => revenuecat(app, r),
    codemagic: () => codemagic(app, r, { build: opts.build, branch: opts.branch, wait: opts.wait }),
    cloudflare: () => cloudflare(app, r),
  };
  for (const s of steps) {
    try {
      await run[s]();
    } catch (e) {
      // One service failing must not hide what the others found.
      r.error(`Stopped early: ${e.message}`);
    }
  }
  const md = r.markdown();
  writeSummary(md);
  console.log(`\n${r.errors ? `${r.errors} problem(s).` : 'No problems.'} ${r.todo.length ? `${r.todo.length} thing(s) to do by hand.` : ''}`);
  return r.errors ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`❌ ${e.message}`);
    process.exit(1);
  });
}
