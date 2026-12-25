import assert from "node:assert/strict";
import test from "node:test";
import {createHandler} from "../supabase/functions/codementor-ai/handler.ts";

const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const token = "verified.user.session_1234567890";
const user = "01234567-ab89-4012-8123-0123456789ab";
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ySiwAAAAASUVORK5CYII=";
const endpoint = "https://sampleprojectabc.supabase.co/functions/v1/codementor-ai";
const config = {
  origins:[origin],supabaseUrl:"https://sampleprojectabc.supabase.co",
  publishableKey:"sb_publishable_placeholder",serverKey:"sb_secret_fixture",
  openaiKey:"secret-provider-only",model:"gpt-6-luna",userLimit:30,serviceLimit:600,aiEnabled:true,
};
const baseQuota = {allowed:true,denial:null,limit:30,used:3,remaining:27,resetsAt:"2026-12-17T15:00:00Z",serviceAvailable:true};
const asResponse = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});

function request(body, {method, headers = {}} = {}) {
  const values = {origin,authorization:"Bearer " + token,"content-type":"application/json",...headers};
  for (const name in values) if (values[name] === null) delete values[name];
  return new Request(endpoint,{method:method || (body ? "POST" : "GET"),headers:values,body:body === undefined ? undefined : JSON.stringify(body)});
}

function fake(back = {}) {
  const calls = [];
  const handler = createHandler({...config,...back.config},async (url, options) => {
    calls.push({url,options,body:options.body ? JSON.parse(options.body) : null});
    if (url.endsWith("/auth/v1/user")) return asResponse(back.identity ?? {id:user,app_metadata:{provider:"google"}},back.authStatus ?? 200);
    if (url.endsWith("/codementor_quota")) return asResponse(back.quota ?? baseQuota,back.quotaStatus ?? 200);
    assert.equal(url,"https://api.openai.com/v1/responses");
    return asResponse(back.openai ?? {output:[{content:[{type:"output_text",text:"비교할 설명"}]}]},back.providerStatus ?? 200);
  });
  return {calls,handler};
}

test("the expected extension can preflight; external origin never reaches auth",async()=>{
  const a=fake();
  const preflight=await a.handler(request(undefined,{method:"OPTIONS",headers:{authorization:null}}));
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get("access-control-allow-origin"),origin);
  assert.match(preflight.headers.get("access-control-allow-headers"),/apikey/i);
  const blocked=await a.handler(request({task:"hint",input:"x"},{headers:{origin:"https://other.example"}}));
  assert.equal(blocked.status,403);
  assert.equal(a.calls.length,0);
});

test("anonymous and unverified requests never reserve usage",async()=>{
  const a=fake({authStatus:401});
  assert.equal((await a.handler(request({task:"hint",input:"x"},{headers:{authorization:null}}))).status,401);
  assert.equal(a.calls.length,0);
  assert.equal((await a.handler(request({task:"hint",input:"x"}))).status,401);
  assert.equal(a.calls.length,1);
  const b=fake({identity:{id:user,is_anonymous:true,app_metadata:{provider:"google"}}});
  assert.equal((await b.handler(request({task:"answer",input:"x"}))).status,401);
  assert.equal(b.calls.length,1);
});

test("a Google session can read quota without spending",async()=>{
  const a=fake();
  const response=await a.handler(request());
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.quota,{limit:30,used:3,remaining:27,resetsAt:baseQuota.resetsAt,serviceAvailable:true});
  assert.equal(a.calls[1].body.p_units,0);
  assert.equal(a.calls.length,2);
});

test("invalid or oversized input never reserves a unit",async()=>{
  const a=fake();
  for (const data of [{task:"custom",input:"x"},{task:"hint",input:"x",model:"untrusted"},{task:"hint",input:"x",userId:user},
    {task:"ocr",image:"https://example.com/image.png"},{task:"hint",input:""},{task:"hint",input:"한".repeat(9000)}]) {
    const response=await a.handler(request(data));
    assert.ok([400,413].includes(response.status),data.task);
  }
  assert.ok(a.calls.every((call)=>call.url.endsWith("/auth/v1/user")));
});

test("text request is metered and the API credential stays server-side",async()=>{
  const a=fake();
  const response=await a.handler(request({task:"answer",input:"print(4)"}));
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.text,"비교할 설명");
  assert.equal(body.quota.remaining,27);
  assert.equal(a.calls[0].options.headers.Authorization,"Bearer "+token);
  assert.deepEqual(a.calls[1].body,{p_user_id:user,p_units:1,p_user_limit:30,p_service_limit:600});
  assert.equal(a.calls[1].options.headers.apikey,config.serverKey);
  assert.equal(a.calls[2].options.headers.Authorization,"Bearer "+config.openaiKey);
  assert.equal(a.calls[2].body.store,false);
  assert.equal(a.calls[2].body.model,config.model);
  assert.ok(!JSON.stringify(body).includes(config.openaiKey));
});

test("OCR reserves three units and sends only the selected image",async()=>{
  const a=fake();
  const response=await a.handler(request({task:"ocr",image}));
  assert.equal(response.status,200);
  assert.equal(a.calls[1].body.p_units,3);
  const upstream=a.calls[2].body;
  assert.equal(upstream.input[0].content[1].image_url,image);
  assert.equal(upstream.text.format.type,"json_schema");
  assert.equal(upstream.store,false);
});

test("user and service cap prevent upstream calls",async()=>{
  for (const denial of ["USER_LIMIT","SERVICE_LIMIT"]) {
    const a=fake({quota:{...baseQuota,allowed:false,denial}});
    const response=await a.handler(request({task:"answer",input:"print(4)"}));
    assert.equal(response.status,429);
    assert.equal((await response.json()).error.code,denial);
    assert.ok(response.headers.get("retry-after"));
    assert.equal(a.calls.length,2);
  }
});

test("auth or quota outage fails closed",async()=>{
  for (const failure of [{authStatus:500},{quotaStatus:500},{quota:{allowed:true}}]) {
    const a=fake(failure);
    assert.equal((await a.handler(request({task:"hint",input:"x"}))).status,503);
    assert.ok(a.calls.length <= 2);
  }
});

test("an upstream failure does not retry or undo the reservation",async()=>{
  const a=fake({providerStatus:429});
  const response=await a.handler(request({task:"hint",input:"x"}));
  assert.equal(response.status,502);
  assert.equal((await response.json()).quota.used,3);
  assert.equal(a.calls.length,3);
});

test("AI can be paused without losing status or making model requests",async()=>{
  const a=fake({config:{aiEnabled:false}});
  let r=await a.handler(request({task:"hint",input:"x"}));
  assert.equal(r.status,503);
  assert.equal(a.calls.length,1);
  r=await a.handler(request());
  assert.equal((await r.json()).aiEnabled,false);
});

test("a request with no Origin is still authenticated by user JWT",async()=>{
  const a=fake();
  assert.equal((await a.handler(request({task:"hint",input:"x"},{headers:{origin:null,authorization:null}}))).status,401);
  assert.equal(a.calls.length,0);
  assert.equal((await a.handler(request({task:"hint",input:"x"},{headers:{origin:null}}))).status,200);
  assert.equal(a.calls.length,3);
});
