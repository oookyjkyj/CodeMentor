import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {webcrypto} from "node:crypto";
import vm from "node:vm";

const worker = readFileSync(new URL("../extension/public-worker.js",import.meta.url),"utf8");
const service = "https://sampleprojectabc.supabase.co";
const callback = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/auth";
const id = "01234567-ab89-4012-8123-0123456789ab";
const localKey = "codeMentorPublicSession";

function fixture({config=true,wrongRedirect=false,expired=false,rejectTrusted=false}={}) {
  const calls=[];
  const data={};
  const signed=(value)=>({
    access_token:value,refresh_token:"refresh-token-of-account",
    expires_in:3600,user:{id,email:"test.user@example.invalid"},
  });
  const context = vm.createContext({
    URL,AbortSignal,TextEncoder,crypto:webcrypto,btoa,
    CodeMentorPublicConfig:config ? {supabaseUrl:service,publishableKey:"sb_publishable_fixture_key"} : {},
    chrome:{
      storage:{local:{
        async setAccessLevel(value){
          calls.push(["access",value.accessLevel]);
          if (rejectTrusted) throw new Error("Unsupported access controls");
        },
        async get(keys){return Object.fromEntries(keys.filter(k=>k in data).map(k=>[k,structuredClone(data[k])]));},
        async set(values){Object.assign(data,structuredClone(values));},
        async remove(keys){for(const key of keys)delete data[key];},
      }},
      identity:{
        getRedirectURL:path=>{assert.equal(path,"auth");return callback;},
        async launchWebAuthFlow(params){
          calls.push(["signin",params.url,params.interactive]);
          return (wrongRedirect ? "https://other.example/auth" : callback)+"?code=fixture-code";
        },
      },
    },
    async fetch(url,req){
      const object=req.body?JSON.parse(req.body):null;
      calls.push(["fetch",url,object,req.headers]);
      if (url.endsWith("grant_type=pkce")) {
        if (expired) return Response.json({...signed("initial-token"),expires_in:10});
        return Response.json(signed("initial-token"));
      }
      if (url.endsWith("grant_type=refresh_token")) return Response.json(signed("refreshed-token"));
      if (url.endsWith("scope=local")) return new Response(null,{status:204});
      return Response.json({ok:true,text:"설명",quota:{limit:30,remaining:29}});
    },
  });
  vm.runInContext(worker,context,{filename:"public-worker.js"});
  const account = context.CodeMentorAccount;
  return {data,calls,handle:(type,extra={})=>account.handle({type,...extra})};
}

test("an unconfigured extension is usable without a paid provider connection",async()=>{
  const f=fixture({config:false});
  const status=await f.handle("PUBLIC_STATUS");
  assert.equal(status.account.configured,false);
  assert.equal((await f.handle("PUBLIC_AI",{task:"answer",input:"x"})).code,"NOT_CONFIGURED");
  assert.ok(!f.calls.some(x=>x[0]==="fetch"));
});

test("one-click Google flow exchanges a PKCE code and keeps tokens in trusted storage",async()=>{
  const f=fixture();
  const r=await f.handle("PUBLIC_SIGN_IN");
  assert.equal(r.account.signedIn,true);
  assert.equal(r.account.consent,false);
  assert.equal(Object.hasOwn(r.account,"accessToken"),false);
  assert.ok(f.calls.some(x=>x[0]==="access"&&x[1]==="TRUSTED_CONTEXTS"));
  const url=new URL(f.calls.find(x=>x[0]==="signin")[1]);
  assert.equal(url.searchParams.get("provider"),"google");
  assert.equal(url.searchParams.get("redirect_to"),callback);
  assert.equal(url.searchParams.get("code_challenge_method"),"s256");
  const exchange=f.calls.find(x=>x[0]==="fetch");
  assert.equal(exchange[2].auth_code,"fixture-code");
  const digest=await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(exchange[2].code_verifier));
  assert.equal(url.searchParams.get("code_challenge"),Buffer.from(digest).toString("base64url"));
});

test("only the expected OAuth callback is accepted",async()=>{
  const f=fixture({wrongRedirect:true});
  assert.equal((await f.handle("PUBLIC_SIGN_IN")).code,"SESSION_INVALID");
  assert.equal(f.data[localKey],undefined);
  assert.ok(!f.calls.some(x=>x[0]==="fetch"));
});

test("AI requires a signed-in account with consent; logout revokes local credentials",async()=>{
  const f=fixture();
  assert.equal((await f.handle("PUBLIC_AI",{task:"hint",input:"x"})).code,"AUTH_REQUIRED");
  await f.handle("PUBLIC_SIGN_IN");
  assert.equal((await f.handle("PUBLIC_AI",{task:"hint",input:"x"})).code,"CONSENT_REQUIRED");
  assert.equal((await f.handle("PUBLIC_CONSENT",{value:true})).account.consent,true);
  const answer=await f.handle("PUBLIC_AI",{task:"hint",input:"selected code"});
  assert.equal(answer.text,"설명");
  const outbound=f.calls.filter(x=>x[0]==="fetch").at(-1);
  assert.equal(outbound[1],service+"/functions/v1/codementor-ai");
  assert.deepEqual(outbound[2],{task:"hint",input:"selected code"});
  assert.equal(outbound[3].Authorization,"Bearer initial-token");
  await f.handle("PUBLIC_CONSENT",{value:false});
  assert.equal((await f.handle("PUBLIC_AI",{task:"hint",input:"x"})).code,"CONSENT_REQUIRED");
  assert.equal((await f.handle("PUBLIC_SIGN_OUT")).account.signedIn,false);
  assert.equal(f.data[localKey],undefined);
});

test("concurrent requests share a single refresh and use the refreshed session",async()=>{
  const f=fixture({expired:true});
  await f.handle("PUBLIC_SIGN_IN");
  await f.handle("PUBLIC_CONSENT",{value:true});
  const results=await Promise.all([f.handle("PUBLIC_QUOTA"),f.handle("PUBLIC_AI",{task:"hint",input:"x"})]);
  assert.ok(results.every(x=>x.ok));
  assert.equal(f.calls.filter(x=>x[0]==="fetch"&&x[1].includes("grant_type=refresh_token")).length,1);
  assert.ok(f.calls.filter(x=>x[0]==="fetch"&&x[1].includes("/functions/")).every(x=>x[3].Authorization==="Bearer refreshed-token"));
});

test("a browser without trusted session storage can run local Python but cannot sign in",async()=>{
  const f=fixture({rejectTrusted:true});
  assert.equal((await f.handle("PUBLIC_SIGN_IN")).code,"SESSION_STORAGE");
  assert.ok(!f.calls.some(x=>x[0]==="signin"));
});
