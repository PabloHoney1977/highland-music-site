# One-time setup: give the control panel its keys (about 20 minutes)

You do this **once**. Every app, including future ones, uses the same keys (except RevenueCat, which has one key per project).

**How to add a secret** (you'll do this for each key below):
open **https://github.com/PabloHoney1977/highland-music-site/settings/secrets/actions/new** →
type the **Name** exactly as shown → paste the value into **Secret** → **Add secret**.
GitHub never shows a secret again, and hides it in logs. Never paste a key into a chat.

You can do these in any order, and skip any service you don't use yet.
After each one, tell Claude "the Apple key is in" (etc.) and it will run a dry run to check it works.

---

## 1. Apple — App Store Connect API key (5 min)

1. Open **https://appstoreconnect.apple.com/access/integrations/api** → **Team Keys** tab → **+** (or **Generate API Key**).
2. Name: `highland-ops`. Access: **App Manager**. → **Generate**.
3. Click **Download API Key**. ⚠️ Apple lets you download it **only once**. Save the `.p8` file somewhere safe
   (e.g. `OneDrive\Documents\Highland Music keys\`).
4. Add three secrets:

| Name | Value |
|---|---|
| `ASC_KEY_ID` | the **Key ID** in the row for your new key (10 letters/numbers) |
| `ASC_ISSUER_ID` | the **Issuer ID** shown above the table (a long code with dashes) |
| `ASC_KEY_CONTENT` | open the `.p8` file in Notepad and copy **everything**, including the `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----` lines |

## 2. Google Play — service account (10 min)

Skip this until you have the Google Play developer account.

1. **https://console.cloud.google.com/projectcreate** → Project name `play-publishing` → **Create**.
2. **https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com** → make sure `play-publishing` is
   selected at the top → **Enable**.
3. **https://console.cloud.google.com/iam-admin/serviceaccounts** → **+ Create service account** → name
   `highland-ops` → **Create and continue** → skip the roles → **Done**.
4. Click the new account → **Keys** tab → **Add key** → **Create new key** → **JSON** → **Create**. A `.json` file
   downloads. Save it with the Apple key. Copy the account's email (it ends in `iam.gserviceaccount.com`).
5. **https://play.google.com/console** → **Users and permissions** → **Invite new users** → paste that email →
   **Account permissions** tab → tick **Admin (all permissions)** → **Invite user**.
6. Add the secret `PLAY_JSON_KEY_DATA` → open the `.json` file in Notepad and paste **all** of it.

## 3. RevenueCat — one key per app project (2 min each)

For each app's RevenueCat project:

1. **https://app.revenuecat.com** → pick the project → **Project settings** → **API keys** → **+ New secret API key**.
2. Name `highland-ops`, version **V2**. Give **Project configuration** "Read & write"; leave the rest read-only.
   → **Generate**, then copy the key (starts with `sk_`).
3. Add it as a secret with this name:

| Project | Secret name |
|---|---|
| Highland Ear (Highland Piper) | `REVENUECAT_KEY_HIGHLAND_PIPER` |
| Archtone's project | `REVENUECAT_KEY_ARCHTONE` |
| a future app | whatever its fact sheet says under `revenuecat: secret:` |

## 4. Codemagic — API token (1 min)

1. **https://codemagic.io** → your profile picture (bottom left) → **User settings** → **Integrations** →
   **Codemagic API** → **Show** → copy.
2. Add the secret `CODEMAGIC_TOKEN`.

## 5. Cloudflare — API token (3 min, optional)

Claude sessions can already reach Cloudflare. This is only needed when the action itself runs Cloudflare checks.

1. **https://dash.cloudflare.com/profile/api-tokens** → **Create Token** → **Create Custom Token** (at the bottom).
2. Name `highland-ops`. Add these permission rows (all **Account**):
   **Cloudflare Pages · Edit**, **Workers Scripts · Read**, **D1 · Read**, **Account Settings · Read**.
   Account Resources: **Include** your account. → **Continue to summary** → **Create Token** → copy it.
3. Add the secret `CLOUDFLARE_API_TOKEN`.

---

## Which secrets exist

Check at **https://github.com/PabloHoney1977/highland-music-site/settings/secrets/actions**:

`ASC_KEY_ID` · `ASC_ISSUER_ID` · `ASC_KEY_CONTENT` · `PLAY_JSON_KEY_DATA` · `REVENUECAT_KEY_HIGHLAND_PIPER` ·
`REVENUECAT_KEY_ARCHTONE` · `CODEMAGIC_TOKEN` · `CLOUDFLARE_API_TOKEN`

If a key is ever lost or leaked: delete it in that service (Apple: Revoke; Google: delete the key; RevenueCat: delete;
Codemagic: regenerate; Cloudflare: Roll), make a new one, and replace the secret here. Nothing else needs to change.
