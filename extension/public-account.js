const aiAccountBox = document.getElementById("aiAccountBox");
const aiAccountStatus = document.getElementById("aiAccountStatus");
const aiLoginButton = document.getElementById("aiLoginButton");
const aiLogoutButton = document.getElementById("aiLogoutButton");
const aiConsentRow = document.getElementById("aiConsentRow");
const aiConsent = document.getElementById("aiConsent");
const aiUsage = document.getElementById("aiUsage");
const privacyLink = document.getElementById("privacyLink");

let publicAccount = {configured:false,signedIn:false,consent:false,email:""};
let publicUsage = null;
let accountRequest = 0;
let accountNotice = "";

function renderPublicAccount() {
  aiLoginButton.classList.toggle("hidden",publicAccount.signedIn || !publicAccount.configured);
  aiLogoutButton.classList.toggle("hidden",!publicAccount.signedIn);
  aiConsentRow.classList.toggle("hidden",!publicAccount.signedIn);
  aiConsent.checked = publicAccount.consent;
  if (publicAccount.privacyUrl) privacyLink.href = publicAccount.privacyUrl;
  privacyLink.classList.toggle("hidden",!publicAccount.privacyUrl);
  if (accountNotice) {
    aiAccountStatus.textContent = accountNotice;
  } else if (!publicAccount.configured) {
    aiAccountStatus.textContent = "공개 서버 연결을 준비 중이에요. Python 실행 추적은 바로 사용할 수 있어요.";
  } else if (publicAccount.signedIn) {
    aiAccountStatus.textContent = publicAccount.email ? publicAccount.email + " · 로그인됨" : "구글 계정으로 로그인했어요.";
  } else {
    aiAccountStatus.textContent = "화면 인식과 AI 설명을 쓰려면 구글 계정으로 로그인해 주세요.";
  }
  const q = publicUsage?.quota;
  if (publicAccount.signedIn && q && Number.isInteger(q.remaining) && Number.isInteger(q.limit)) {
    aiUsage.textContent = "오늘 AI 사용량 " + q.remaining + "/" + q.limit + " 남음 · 화면 인식 3, AI 문답 1";
    if (publicUsage.aiEnabled === false || q.serviceAvailable === false) aiUsage.textContent += " · AI 요청 일시 중지";
  } else {
    aiUsage.textContent = "";
  }
}

function refreshAccountInfo(result) {
  if (result?.account) {
    if (result.account.email !== publicAccount.email || !result.account.signedIn) publicUsage = null;
    publicAccount = result.account;
  }
  if (result?.quota) {
    const aiEnabled = result.aiEnabled ?? publicUsage?.aiEnabled;
    publicUsage = {quota:result.quota,aiEnabled};
  }
  renderPublicAccount();
}

async function accountMessage(type, data = {}) {
  try {
    return await chrome.runtime.sendMessage({type,...data}) || {ok:false,code:"SERVICE_UNAVAILABLE",message:"확장 프로그램을 다시 열어주세요."};
  } catch {
    return {ok:false,code:"SERVICE_UNAVAILABLE",message:"확장 프로그램을 다시 열어주세요."};
  }
}

async function loadPublicUsage(attempt) {
  if (!publicAccount.signedIn) return;
  const result = await accountMessage("PUBLIC_QUOTA");
  if (attempt === accountRequest) refreshAccountInfo(result);
}

async function initializePublicAccount() {
  const attempt = ++accountRequest;
  const result = await accountMessage("PUBLIC_STATUS");
  if (attempt !== accountRequest) return;
  refreshAccountInfo(result);
  await loadPublicUsage(attempt);
}

function showAiAccount() {
  aiAccountBox.open = true;
  aiAccountBox.scrollIntoView({behavior:"smooth",block:"nearest"});
}

function explainAiError(error) {
  if (["AUTH_REQUIRED","CONSENT_REQUIRED","NOT_CONFIGURED"].includes(error.code)) showAiAccount();
  return error?.message || "AI 요청을 처리하지 못했어요.";
}

function accountReadyForAI() {
  if (!publicAccount.configured || !publicAccount.signedIn || !publicAccount.consent) {
    showAiAccount();
    return false;
  }
  return true;
}

async function requestPublicAI(task,payload) {
  const attempt = accountRequest;
  const result = await accountMessage("PUBLIC_AI",{task,...payload});
  if (attempt === accountRequest) refreshAccountInfo(result);
  if (!result.ok) {
    const error = new Error(result.message || "AI 요청을 처리하지 못했어요.");
    error.code = result.code;
    throw error;
  }
  return result.text;
}

async function accountAction(type, pending, data) {
  const attempt = ++accountRequest;
  aiLoginButton.disabled = aiLogoutButton.disabled = aiConsent.disabled = true;
  accountNotice = pending;
  renderPublicAccount();
  try {
    const result = await accountMessage(type,data);
    if (attempt !== accountRequest) return;
    accountNotice = result.ok ? "" : result.message;
    refreshAccountInfo(result);
    if (type === "PUBLIC_SIGN_IN" && result.ok) await loadPublicUsage(attempt);
  } finally {
    if (attempt === accountRequest) aiLoginButton.disabled = aiLogoutButton.disabled = aiConsent.disabled = false;
  }
}

aiLoginButton.addEventListener("click",() => accountAction("PUBLIC_SIGN_IN","구글 로그인 창을 열고 있어요…"));
aiLogoutButton.addEventListener("click",() => accountAction("PUBLIC_SIGN_OUT","로그아웃하는 중이에요…"));
aiConsent.addEventListener("change",() => accountAction("PUBLIC_CONSENT","AI 이용 설정을 저장하고 있어요…",{value:aiConsent.checked}));
void initializePublicAccount();
