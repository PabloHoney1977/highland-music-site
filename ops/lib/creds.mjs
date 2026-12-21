// Where keys come from. In GitHub Actions the workflow hands over every repo secret at once
// as SECRETS_JSON, so a fact sheet can name its own secret (each RevenueCat project has its
// own key). Run locally, plain environment variables work too and win over SECRETS_JSON.
// Keys are never printed: GitHub also masks them in logs.

let fromJson;

export function secret(name) {
  if (!name) return null;
  if (fromJson === undefined) {
    fromJson = {};
    try {
      Object.assign(fromJson, JSON.parse(process.env.SECRETS_JSON || '{}'));
    } catch {
      // A malformed SECRETS_JSON just means no secrets from there.
    }
  }
  const v = process.env[name] ?? fromJson[name];
  return v != null && String(v).trim() !== '' ? String(v) : null;
}

// For tests.
export function resetSecrets() {
  fromJson = undefined;
}
