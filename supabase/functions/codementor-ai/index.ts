import {createHandler} from "./handler.ts";

function env(name: string) { return Deno.env.get(name)?.trim() ?? ""; }

function firstKey(name: string, prefix: string) {
  const value = env(name);
  if (!value) return "";
  try {
    const parsed = JSON.parse(value);
    const choices = [parsed.default, ...Object.values(parsed)];
    return choices.find((key): key is string => typeof key === "string" && key.startsWith(prefix)) || "";
  } catch {
    return "";
  }
}

function apiOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /^[a-z0-9]+\.supabase\.co$/.test(url.hostname)
      && !url.username && !url.password && !url.port ? url.origin : "";
  } catch {
    return "";
  }
}

function boundedNumber(name: string, initial: number, min: number, max: number) {
  const text = env(name);
  if (!text) return initial;
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(value) || value < min || value > max) throw new Error("Invalid configuration: " + name);
  return value;
}

const userLimit = boundedNumber("CODEMENTOR_USER_DAILY_UNITS",30,3,100000);
const serviceLimit = boundedNumber("CODEMENTOR_SERVICE_DAILY_UNITS",600,userLimit,10000000);
if (serviceLimit < userLimit) throw new Error("Service daily quota must cover at least one user daily quota.");
const model = env("CODEMENTOR_MODEL") || "gpt-6-luna";
if (!/^gpt-[a-z0-9][a-z0-9.-]{0,63}$/i.test(model)) throw new Error("Invalid CODEMENTOR_MODEL.");
const origins = env("CODEMENTOR_EXTENSION_IDS").split(",").map((id) => id.trim()).filter(Boolean);
if (origins.some((id) => !/^[a-p]{32}$/.test(id))) throw new Error("Invalid CODEMENTOR_EXTENSION_IDS.");

Deno.serve(createHandler({
  supabaseUrl:apiOrigin(env("SUPABASE_URL")),
  publishableKey:firstKey("SUPABASE_PUBLISHABLE_KEYS","sb_publishable_") || env("SUPABASE_ANON_KEY"),
  serverKey:firstKey("SUPABASE_SECRET_KEYS","sb_secret_") || env("SUPABASE_SERVICE_ROLE_KEY"),
  openaiKey:env("OPENAI_API_KEY"),
  origins:origins.map((id) => "chrome-extension://" + id),
  model,userLimit,serviceLimit,
  aiEnabled:env("CODEMENTOR_AI_ENABLED") !== "false",
}));
