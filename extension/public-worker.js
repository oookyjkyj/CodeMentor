globalThis.CodeMentorAccount = (() => {
  const config = globalThis.CodeMentorPublicConfig || {};
  const projectPattern = /^https:\/\/[a-z0-9]+\.supabase\.co$/;
  const configured = projectPattern.test(config.supabaseUrl || "") && /^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey || "");
  const privacyUrl = (() => {
    try {
      const url = new URL(config.privacyUrl);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    } catch { return ""; }
  })();
  const sessionKey = "codeMentorPublicSession";
  const consentKey = "codeMentorAiConsentV1";
  const supported = new Set(["PUBLIC_STATUS","PUBLIC_SIGN_IN","PUBLIC_SIGN_OUT","PUBLIC_CONSENT","PUBLIC_QUOTA","PUBLIC_AI"]);
  let authEpoch = 0;
  let loginInFlight;
  let refreshInFlight;

  const trustedStorage = Promise.resolve()
    .then(() => chrome.storage.local.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"}))
    .then(() => true, () => false);

  class AccountError extends Error {
    constructor(code, message, status) {
      super(message);
      this.code = code;
      this.status = status;
    }
  }

  function required() { return new AccountError("AUTH_REQUIRED","구글 계정으로 로그인해 주세요."); }
  function stale() { return new AccountError("AUTH_REQUIRED","로그인 상태가 바뀌었어요. 다시 시도해 주세요."); }
  function consentRequired() { return new AccountError("CONSENT_REQUIRED","AI 데이터 전송 안내를 확인하고 동의해 주세요."); }

  async function readAccount() {
    if (!(await trustedStorage)) {
      return {};
    }
    return chrome.storage.local.get([sessionKey,consentKey]);
  }

  async function assertConfigured() {
    if (!configured) throw new AccountError("NOT_CONFIGURED","공개 서버가 연결되면 AI 기능을 사용할 수 있어요.");
    if (!(await trustedStorage)) throw new AccountError("SESSION_STORAGE","Chrome의 확장 저장소를 설정하지 못했어요. 최신 Chrome에서 다시 열어 주세요.");
  }

  function publicState(account = {}) {
    const user = account[sessionKey]?.user;
    const signedIn = Boolean(user?.id);
    return {configured,signedIn,privacyUrl,consent:Boolean(signedIn && account[consentKey] === user.id),email:user?.email || ""};
  }

  function makeSession(data) {
    const id = data?.user?.id;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id) ||
      typeof data.access_token !== "string" || !data.access_token ||
      typeof data.refresh_token !== "string" || !data.refresh_token) {
      throw new AccountError("SESSION_INVALID","로그인 응답을 확인할 수 없어요.");
    }
    const provided = typeof data.expires_at === "number" ? data.expires_at * 1000 : Date.now() + Number(data.expires_in) * 1000;
    if (!Number.isFinite(provided) || provided <= Date.now()) {
      throw new AccountError("SESSION_INVALID","로그인 세션이 만료됐어요. 다시 시도해 주세요.");
    }
    return {accessToken:data.access_token,refreshToken:data.refresh_token,expiresAt:provided,user:{id,email:String(data.user.email || "").slice(0,254)}};
  }

  async function authExchange(grant, body) {
    let response;
    try {
      response = await fetch(config.supabaseUrl + "/auth/v1/token?grant_type=" + grant,{
        method:"POST", headers:{apikey:config.publishableKey,"Content-Type":"application/json"},
        body:JSON.stringify(body), signal:AbortSignal.timeout(15000), redirect:"error",
      });
    } catch {
      throw new AccountError("AUTH_UNAVAILABLE","로그인 서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.");
    }
    if (!response.ok) throw new AccountError("AUTH_REJECTED","로그인 세션을 확인할 수 없어요. 다시 로그인해 주세요.",response.status);
    return makeSession(await response.json());
  }

  function base64Url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  }

  async function startGoogleSignIn() {
    await assertConfigured();
    const epoch = ++authEpoch;
    const callback = new URL(chrome.identity.getRedirectURL("auth"));
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier))));
    const url = new URL(config.supabaseUrl + "/auth/v1/authorize");
    url.searchParams.set("provider","google");
    url.searchParams.set("redirect_to",callback.href);
    url.searchParams.set("code_challenge",challenge);
    url.searchParams.set("code_challenge_method","s256");
    let redirect;
    try {
      redirect = await chrome.identity.launchWebAuthFlow({url:url.href,interactive:true});
    } catch {
      throw new AccountError("LOGIN_CANCELLED","로그인이 완료되지 않았어요. 필요할 때 다시 시도해 주세요.");
    }
    let returned;
    try { returned = new URL(redirect); } catch { throw new AccountError("SESSION_INVALID","로그인 주소를 확인할 수 없어요."); }
    const codes = returned.searchParams.getAll("code");
    if (returned.origin !== callback.origin || returned.pathname !== callback.pathname || codes.length !== 1 ||
      !codes[0] || codes[0].length > 512 || returned.searchParams.has("error") || returned.hash) {
      throw new AccountError("SESSION_INVALID","로그인이 완료되지 않았어요. 공개판의 콜백 설정을 확인해 주세요.");
    }
    if (epoch !== authEpoch) throw stale();
    const session = await authExchange("pkce",{auth_code:codes[0],code_verifier:verifier});
    if (epoch !== authEpoch) throw stale();
    await chrome.storage.local.set({[sessionKey]:session,[consentKey]:null});
    return publicState(await readAccount());
  }

  function signIn() {
    if (!loginInFlight) loginInFlight = startGoogleSignIn().finally(() => {loginInFlight=undefined;});
    return loginInFlight;
  }

  async function signOut() {
    ++authEpoch;
    const account = await readAccount();
    await chrome.storage.local.remove([sessionKey,consentKey]);
    const session = account[sessionKey];
    if (session?.accessToken && configured) {
      try {
        await fetch(config.supabaseUrl + "/auth/v1/logout?scope=local",{
          method:"POST",headers:{apikey:config.publishableKey,Authorization:"Bearer " + session.accessToken},
          signal:AbortSignal.timeout(4000),redirect:"error",
        });
      } catch { /* The local session is already cleared. */ }
    }
    return publicState();
  }

  async function refresh(session) {
    const epoch = authEpoch;
    try {
      const next = await authExchange("refresh_token",{refresh_token:session.refreshToken});
      if (epoch !== authEpoch || next.user.id !== session.user.id) throw stale();
      await chrome.storage.local.set({[sessionKey]:next});
      return next;
    } catch (error) {
      if ([400,401,403].includes(error.status) && epoch === authEpoch) {
        await chrome.storage.local.remove([sessionKey,consentKey]);
        throw required();
      }
      throw error;
    }
  }

  async function usableSession(rejectedToken) {
    const session = (await readAccount())[sessionKey];
    if (!session?.accessToken) throw required();
    if (Date.now() + 60000 < session.expiresAt && session.accessToken !== rejectedToken) return session;
    if (!refreshInFlight) refreshInFlight = refresh(session).finally(() => {refreshInFlight=undefined;});
    return refreshInFlight;
  }

  async function edgeRequest(packet) {
    await assertConfigured();
    const epoch = authEpoch;
    let session = await usableSession();
    async function send(current) {
      if (epoch !== authEpoch) throw stale();
      const account = await readAccount();
      if (account[sessionKey]?.user?.id !== current.user.id) throw required();
      if (packet && account[consentKey] !== current.user.id) throw consentRequired();
      const request = {
        method:packet ? "POST" : "GET",
        headers:{apikey:config.publishableKey, Authorization:"Bearer " + current.accessToken},
        signal:AbortSignal.timeout(55000),redirect:"error",
      };
      if (packet) {
        request.headers["Content-Type"] = "application/json";
        request.body = JSON.stringify(packet);
      }
      try {
        return await fetch(config.supabaseUrl + "/functions/v1/codementor-ai",request);
      } catch {
        throw new AccountError("SERVICE_UNAVAILABLE","CodeMentor 서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.");
      }
    }
    let response = await send(session);
    if (response.status === 401) {
      session = await usableSession(session.accessToken);
      response = await send(session);
      if (response.status === 401) throw required();
    }
    if (epoch !== authEpoch) throw stale();
    let result;
    try { result = await response.json(); } catch { result = null; }
    if (result?.ok === true && response.ok) return {...result,ok:true};
    return {
      ok:false,code:typeof result?.error?.code === "string" ? result.error.code : "SERVICE_UNAVAILABLE",
      message:typeof result?.error?.message === "string" ? result.error.message.slice(0,240) : "CodeMentor 서버 응답을 확인할 수 없어요.",
      ...(result?.quota ? {quota:result.quota} : {}),
    };
  }

  async function setConsent(value) {
    const account = await readAccount();
    if (!account[sessionKey]?.user) throw required();
    await chrome.storage.local.set({[consentKey]:value === true ? account[sessionKey].user.id : null});
    return publicState(await readAccount());
  }

  async function handle(message) {
    try {
      switch (message.type) {
        case "PUBLIC_STATUS": return {ok:true,account:publicState(await readAccount())};
        case "PUBLIC_SIGN_IN": return {ok:true,account:await signIn()};
        case "PUBLIC_SIGN_OUT": return {ok:true,account:await signOut()};
        case "PUBLIC_CONSENT": return {ok:true,account:await setConsent(message.value)};
        case "PUBLIC_QUOTA": return await edgeRequest();
        case "PUBLIC_AI": {
          if (typeof message.task !== "string") throw new AccountError("INVALID_TASK","AI 기능을 선택해 주세요.");
          const packet = message.task === "ocr" ? {task:message.task,image:message.image} : {task:message.task,input:message.input};
          return await edgeRequest(packet);
        }
        default: return {ok:false,code:"INVALID_TASK",message:"지원하는 AI 기능을 선택해 주세요."};
      }
    } catch (error) {
      return {ok:false,code:error instanceof AccountError ? error.code : "SERVICE_UNAVAILABLE",
        message:error instanceof AccountError ? error.message : "AI 요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
        account:publicState(await readAccount().catch(() => ({})))};
    }
  }

  return {supports:type => supported.has(type),handle};
})();
