import {instructionsFor, tasks} from "./prompts.ts";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_OCR_BODY = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 1024;
const MAX_TEXT_BYTES = 24000;
const MAX_TEXT_BODY = MAX_TEXT_BYTES + 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

export type Config = {
  supabaseUrl: string;
  publishableKey: string;
  serverKey: string;
  openaiKey: string;
  origins: string[];
  model: string;
  userLimit: number;
  serviceLimit: number;
  aiEnabled: boolean;
};

type Fetch = typeof globalThis.fetch;
type ObjectRecord = Record<string, unknown>;
type Quota = {
  allowed: boolean;
  denial: "USER_LIMIT" | "SERVICE_LIMIT" | null;
  limit: number;
  used: number;
  remaining: number;
  resetsAt: string;
  serviceAvailable: boolean;
};

class RequestProblem extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function object(value: unknown): ObjectRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestProblem("INVALID_INPUT", "요청 형식을 확인해 주세요.", 400);
  }
  return value as ObjectRecord;
}

async function readBody(request: Request): Promise<ObjectRecord> {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_OCR_BODY)) {
    throw new RequestProblem("TOO_LARGE", "선택한 범위가 커요. 코드 영역을 작게 선택해 주세요.", 413);
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
    throw new RequestProblem("INVALID_INPUT", "요청 형식을 확인해 주세요.", 415);
  }
  if (!request.body) throw new RequestProblem("INVALID_INPUT", "요청 내용이 비어 있어요.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > MAX_OCR_BODY) {
        void reader.cancel().catch(() => {});
        throw new RequestProblem("TOO_LARGE", "선택한 범위가 커요. 코드 영역을 작게 선택해 주세요.", 413);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const content = new Uint8Array(size);
  let start = 0;
  for (const chunk of chunks) {
    content.set(chunk, start);
    start += chunk.length;
  }
  try {
    return object(JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(content)));
  } catch {
    throw new RequestProblem("INVALID_INPUT", "요청 형식을 확인해 주세요.", 400);
  }
}

function checkInput(body: ObjectRecord): {task:string; input:string} {
  const {task} = body;
  if (typeof task !== "string" || !Object.hasOwn(tasks, task)) {
    throw new RequestProblem("INVALID_TASK", "지원하는 CodeMentor 기능을 선택해 주세요.", 400);
  }
  const field = task === "ocr" ? "image" : "input";
  if (Object.keys(body).some((name) => name !== "task" && name !== field)) {
    throw new RequestProblem("INVALID_INPUT", "요청 형식을 확인해 주세요.", 400);
  }
  const input = body[field];
  if (typeof input !== "string" || !input.trim()) {
    throw new RequestProblem("INVALID_INPUT", "선택한 이미지 또는 코드가 비어 있어요.", 400);
  }

  if (task === "ocr") {
    const prefix = "data:image/png;base64,";
    const payload = input.slice(prefix.length);
    const padded = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
    if (payload.length / 4 * 3 - padded > MAX_IMAGE_BYTES) {
      throw new RequestProblem("TOO_LARGE", "선택한 범위가 커요. 코드 영역을 작게 선택해 주세요.", 413);
    }
    if (!input.startsWith(prefix) || !payload.startsWith("iVBORw0KGgo") || payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
      throw new RequestProblem("INVALID_IMAGE", "선택한 코드의 PNG 이미지가 필요해요.", 400);
    }
  } else if (input.length > MAX_TEXT_BODY || new TextEncoder().encode(input).byteLength > MAX_TEXT_BYTES) {
    throw new RequestProblem("TOO_LARGE", "코드 또는 대화가 길어요. 학습할 부분을 짧게 선택해 주세요.", 413);
  }
  return {task, input};
}

function quotaFrom(value: unknown): Quota {
  const q = object(value);
  if (typeof q.allowed !== "boolean" || (q.denial !== null && q.denial !== "USER_LIMIT" && q.denial !== "SERVICE_LIMIT") ||
    q.allowed !== (q.denial === null) ||
    typeof q.limit !== "number" || !Number.isInteger(q.limit) || q.limit < 3 ||
    typeof q.used !== "number" || !Number.isInteger(q.used) || q.used < 0 ||
    typeof q.remaining !== "number" || q.remaining !== Math.max(0, q.limit - q.used) ||
    typeof q.resetsAt !== "string" || !Number.isFinite(Date.parse(q.resetsAt)) ||
    typeof q.serviceAvailable !== "boolean") {
    throw new Error("Unexpected quota format");
  }
  return q as Quota;
}

function publicQuota(q: Quota) {
  return {limit:q.limit, used:q.used, remaining:q.remaining, resetsAt:q.resetsAt, serviceAvailable:q.serviceAvailable};
}

function capRetry(q: Quota): string {
  return String(Math.max(1, Math.ceil((Date.parse(q.resetsAt) - Date.now()) / 1000)));
}

export function createHandler(config: Config, fetcher: Fetch = fetch) {
  const project = config.supabaseUrl;
  const allowedOrigins = new Set(config.origins.filter((origin) => APP_ORIGIN.test(origin)));

  async function verifyUser(token: string): Promise<string> {
    const response = await fetcher(project + "/auth/v1/user", {
      method:"GET", headers:{apikey:config.publishableKey, Authorization:"Bearer " + token},
      signal:AbortSignal.timeout(8000), redirect:"error",
    });
    if ([400,401,403].includes(response.status)) {
      throw new RequestProblem("AUTH_REQUIRED", "구글 계정으로 다시 로그인해 주세요.", 401);
    }
    if (!response.ok) throw new Error("Supabase Auth unavailable");
    const user = object(await response.json());
    const metadata = user.app_metadata as {provider?: string; providers?: string[]} | undefined;
    const google = metadata?.provider === "google" || (Array.isArray(metadata?.providers) && metadata.providers.includes("google"));
    if (typeof user.id !== "string" || !UUID.test(user.id) || user.is_anonymous === true || !google) {
      throw new RequestProblem("AUTH_REQUIRED", "구글 계정으로 로그인해 주세요.", 401);
    }
    return user.id;
  }

  async function quota(user: string, units: number): Promise<Quota> {
    const headers: Record<string, string> = {apikey:config.serverKey,"Content-Type":"application/json"};
    if (!config.serverKey.startsWith("sb_secret_")) headers.Authorization = "Bearer " + config.serverKey;
    const response = await fetcher(project + "/rest/v1/rpc/codementor_quota", {
      method:"POST", headers, redirect:"error", signal:AbortSignal.timeout(8000),
      body:JSON.stringify({p_user_id:user,p_units:units,p_user_limit:config.userLimit,p_service_limit:config.serviceLimit}),
    });
    if (!response.ok) throw new Error("Quota unavailable");
    return quotaFrom(await response.json());
  }

  async function provider(task: string, input: string): Promise<string> {
    const rule = tasks[task];
    const content = task === "ocr"
      ? [{type:"input_text",text:"Transcribe the selected code from this image."},{type:"input_image",image_url:input,detail:"high"}]
      : [{type:"input_text",text:input}];
    const body = {
      model:config.model, store:false, instructions:instructionsFor(task),
      input:[{role:"user",content}], max_output_tokens:rule.tokens,
      ...(config.model.startsWith("gpt-6") ? {reasoning:{effort:"low"}} : {}),
      ...(rule.schema ? {text:{format:{type:"json_schema",name:"codementor_" + task,strict:true,schema:rule.schema}}} : {}),
    };
    const response = await fetcher("https://api.openai.com/v1/responses",{
      method:"POST", headers:{Authorization:"Bearer " + config.openaiKey,"Content-Type":"application/json"},
      body:JSON.stringify(body), signal:AbortSignal.timeout(45000), redirect:"error",
    });
    if (!response.ok) throw new Error("Model provider unavailable");
    const result = await response.json();
    if (result.status === "incomplete" || result.status === "failed") throw new Error("Model provider returned incomplete result");
    const pieces: string[] = [];
    for (const item of Array.isArray(result.output) ? result.output : []) {
      for (const part of Array.isArray(item.content) ? item.content : []) {
        if (part.type === "output_text" && typeof part.text === "string") pieces.push(part.text);
      }
    }
    const text = (typeof result.output_text === "string" ? result.output_text : pieces.join("\n")).trim();
    if (!text) throw new Error("Empty model response");
    return text;
  }

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("origin");
    const headers = new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Vary":"Origin"});
    const send = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers});
    const fail = (status: number, code: string, message: string, usage?: Quota) =>
      send(status,{ok:false,error:{code,message},...(usage ? {quota:publicQuota(usage)} : {})});

    if (origin && !allowedOrigins.has(origin)) return fail(403,"ORIGIN","등록된 CodeMentor 확장 프로그램에서 열어주세요.");
    if (origin) headers.set("Access-Control-Allow-Origin",origin);
    if (request.method === "OPTIONS") {
      headers.set("Access-Control-Allow-Methods","GET, POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers","authorization, apikey, content-type");
      headers.set("Access-Control-Max-Age","600");
      return new Response(null,{status:204,headers});
    }

    if (request.method !== "GET" && request.method !== "POST") {
      headers.set("Allow","GET, POST, OPTIONS");
      return fail(405,"METHOD","요청 방식을 확인해 주세요.");
    }
    if (!project || !config.publishableKey || !config.serverKey || !allowedOrigins.size) {
      return fail(503,"NOT_CONFIGURED","CodeMentor 서버를 준비 중이에요.");
    }
    const match = (request.headers.get("authorization") ?? "").match(/^Bearer ([A-Za-z0-9._-]{20,4096})$/i);
    if (!match) return fail(401,"AUTH_REQUIRED","구글 계정으로 로그인해 주세요.");

    let reserved: Quota | undefined;
    try {
      const user = await verifyUser(match[1]);
      if (request.method === "GET") {
        const q = await quota(user,0);
        return send(200,{ok:true,quota:publicQuota(q),aiEnabled:config.aiEnabled && Boolean(config.openaiKey)});
      }
      if (!config.aiEnabled || !config.openaiKey) return fail(503,"AI_PAUSED","AI 사용을 잠시 멈췄어요. Python 실행 추적은 무료로 계속할 수 있어요.");

      const {task,input} = checkInput(await readBody(request));
      reserved = await quota(user,tasks[task].units);
      if (!reserved.allowed) {
        headers.set("Retry-After",capRetry(reserved));
        if (reserved.denial === "USER_LIMIT") return fail(429,"USER_LIMIT","오늘 사용할 수 있는 AI 횟수를 모두 사용했어요.",reserved);
        return fail(429,"SERVICE_LIMIT","오늘 서비스의 AI 사용량이 한도에 도달했어요.",reserved);
      }

      const text = await provider(task,input);
      return send(200,{ok:true,text,quota:publicQuota(reserved)});
    } catch (error) {
      if (error instanceof RequestProblem && !reserved) return fail(error.status,error.code,error.message);
      if (reserved) return fail(502,"AI_UNAVAILABLE","AI 응답을 가져오지 못했어요. 잠시 뒤 다시 시도해 주세요.",reserved);
      return fail(503,"SERVICE_UNAVAILABLE","사용량이나 로그인 상태를 확인할 수 없어요. 잠시 뒤 다시 시도해 주세요.");
    }
  };
}
