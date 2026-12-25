import {readFileSync, writeFileSync} from "node:fs";

const [projectInput, publishableKey, privacyInput, ...extra] = process.argv.slice(2);
if (!projectInput || !publishableKey || extra.length) {
  console.error("Usage: node scripts/configure-extension.mjs SUPABASE_URL SUPABASE_PUBLISHABLE_KEY [PRIVACY_HTTPS_URL]");
  process.exit(1);
}

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("An HTTPS URL without credentials is required.");
  return url;
}

try {
  const project = httpsUrl(projectInput);
  if (!/^[a-z0-9]+\.supabase\.co$/.test(project.hostname) || project.port || project.pathname !== "/" || project.search || project.hash) {
    throw new Error("Use the project's https://PROJECT_REF.supabase.co URL.");
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) {
    throw new Error("Use the Supabase publishable key (sb_publishable_…). Server-side keys belong in the backend only.");
  }
  const privacyUrl = privacyInput ? httpsUrl(privacyInput).href : "";
  const manifestPath = new URL("../extension/manifest.json", import.meta.url);
  const configPath = new URL("../extension/public-config.js", import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.host_permissions = [project.origin + "/*"];
  const config = {supabaseUrl:project.origin,publishableKey,privacyUrl};
  writeFileSync(configPath, "globalThis.CodeMentorPublicConfig = Object.freeze(" + JSON.stringify(config,null,2) + ");\n");
  writeFileSync(manifestPath, JSON.stringify(manifest,null,2) + "\n");
  console.log("CodeMentor extension configured for " + project.origin);
  console.log("Reload the extension and match its Chrome ID in Supabase before testing Google sign-in.");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
