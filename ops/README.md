# ops/ — the control panel

One place that wires every Highland Music app up to **Apple, Google Play, RevenueCat, Codemagic and Cloudflare**,
so a new app (or a change like a price rise) doesn't mean an afternoon of clicking through five websites.

## How it works

- Each app has a **fact sheet** in [`apps/`](apps/): its bundle ID, product, price, entitlement, build workflows, website.
  It's the single place those facts live. [`apps/_template.yml`](apps/_template.yml) explains every line.
- The keys for every service are stored **once**, as secrets in the highland-music-site repo ([SETUP.md](SETUP.md), about 20 minutes).
  The repo is public (it's also the company website), so the action's run logs are public: they never contain a key,
  only ids, prices and states the stores show publicly anyway.
- The **"Wire up an app"** action reads a fact sheet, checks each service, and fixes whatever doesn't match.
  Claude starts it and reads the result; you can too, from GitHub → **Actions** → **Wire up an app** → **Run workflow**
  (works in the GitHub phone app).
- **It changes nothing unless "apply" is ticked.** Without it you get a checklist of what's right (✅), what it would
  change (📝), and what only a person can do (👉).
- Running it again is always safe: anything that already exists is left alone.

## What it does, per service

| Service | Automatic | Still by hand (no API exists) |
|---|---|---|
| Apple | App ID + capabilities; one-time in-app purchase: create, names, price, all countries, review screenshot | Create the app record once; App Privacy; press Release |
| Google Play | One-time product: create, price, name | Create the app once; upload the very first .aab; the content forms |
| RevenueCat | App Store + Play apps, products, entitlement, offering, package; shows the `appl_`/`goog_` keys for the app's code | Upload the In-App Purchase key / service-account file once per app |
| Codemagic | Finds the app; starts a build and reports which step failed | Add the app once (Add application → GitHub) |
| Cloudflare | Creates a Pages site from the repo; checks Workers and databases | — |

Not yet: subscriptions (Sawdust School), age rating, and store listing text. Archtone's listing and submission are
already automated in its own repo (`store/store.yml` + fastlane); the plan is to share that with the other apps.

## Running it yourself (optional)

```sh
cd ops
npm ci
npm test                         # offline tests, no keys needed
node ops.mjs check               # check every fact sheet
node ops.mjs highland-piper      # dry run, every service (needs the keys as environment variables)
node ops.mjs highland-piper revenuecat --apply
node ops.mjs archtone codemagic --apply --build ios
```
