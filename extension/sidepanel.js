const cropButton=document.getElementById("cropButton");
const status=document.getElementById("status");
const previewCard=document.getElementById("previewCard");
const previewImage=document.getElementById("previewImage");
const removeButton=document.getElementById("removeButton");
const cancelCropButton=document.getElementById("cancelCropButton");

let cropTabId = null;
let captureRevision = 0;
let visionRevision = 0;
let lessonRevision = 0;

function isCurrentLesson(revision) {
  return lessonRevision === revision;
}

cropButton.addEventListener("click", async () => {
  status.textContent = "웹페이지에서 코드 영역을 드래그하세요. ESC로 취소할 수 있습니다.";
  try {
    await cancelActiveOverlay();
    const response = await chrome.runtime.sendMessage({type:"GET_ACTIVE_TAB"});
    const tab = response?.tab;
    if (tab?.id == null || (tab.url && !/^https?:[/][/]/i.test(tab.url))) {
      throw new Error("캡처할 웹페이지 탭을 선택해 주세요.");
    }
    cropTabId = tab.id;
    try {
      await chrome.tabs.sendMessage(tab.id, {type:"START_CROP"});
    } catch {
      try {
        await chrome.scripting.insertCSS({target:{tabId:tab.id}, files:["content.css"]});
        await chrome.scripting.executeScript({target:{tabId:tab.id}, files:["content.js"]});
        await chrome.tabs.sendMessage(tab.id, {type:"START_CROP"});
      } catch {
        throw new Error("이 탭에서 CodeMentor 툴바 아이콘을 누른 뒤 영역을 선택해 주세요.");
      }
    }
    cancelCropButton.classList.remove("hidden");
  } catch (error) {
    cropTabId = null;
    cancelCropButton.classList.add("hidden");
    status.textContent = "화면 선택 실패: " + (error?.message || String(error));
  }
});

removeButton.addEventListener("click",async()=>{
  captureRevision++;
  visionRevision++;
  visionButton.disabled = false;
  visionButton.classList.remove("busy");
  await chrome.storage.local.remove(["latestCapture","captureError"]);
  previewImage.removeAttribute("src");
  previewCard.classList.add("hidden");
  status.textContent="선택한 화면을 지웠습니다.";
});

chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=="local") return;
  if (changes.latestCapture?.newValue) {
    resetLessonUI();
    clearCodeSelection();
    void chrome.storage.local.remove("latestRecognizedCode");
    renderCapture(changes.latestCapture.newValue);
  }
  if (changes.latestCapture?.newValue || changes.captureError?.newValue || changes.cropCancelled?.newValue) {
    cropTabId = null;
    cancelCropButton.classList.add("hidden");
  }
  if (changes.captureError?.newValue) status.textContent = "캡처 실패: " + changes.captureError.newValue;
  if (changes.cropCancelled?.newValue) status.textContent = "화면 선택을 취소했습니다.";
});

async function loadLatest(){
  const {latestCapture,captureError}=await chrome.storage.local.get(["latestCapture","captureError"]);
  if(latestCapture) renderCapture(latestCapture);
  if(captureError) status.textContent="캡처 실패: "+captureError;
}

function renderCapture(capture){
  const revision = ++captureRevision;
  const img = new Image();
  img.onload = () => {
    if (revision !== captureRevision) return;
    if (capture.cropped === true) {
      previewImage.src = capture.dataUrl;
      previewCard.classList.remove("hidden");
      status.textContent = "선택 영역을 캡처했어요.";
      return;
    }
    if (!(capture.viewport?.width > 0 && capture.viewport?.height > 0) || !capture.rect) {
      status.textContent = "캡처 영역을 다시 선택해 주세요.";
      return;
    }
    // DPR 추측 대신 실제 캡처 크기 / 웹페이지 viewport 크기로 배율 계산
    const scaleX=img.naturalWidth/capture.viewport.width;
    const scaleY=img.naturalHeight/capture.viewport.height;
    const sx=Math.max(0,Math.round(capture.rect.left*scaleX));
    const sy=Math.max(0,Math.round(capture.rect.top*scaleY));
    const sw=Math.max(1,Math.round(capture.rect.width*scaleX));
    const sh=Math.max(1,Math.round(capture.rect.height*scaleY));
    const cw=Math.min(sw,img.naturalWidth-sx);
    const ch=Math.min(sh,img.naturalHeight-sy);
    if(cw<=0||ch<=0){ status.textContent="크롭 좌표 계산에 실패했습니다."; return; }

    const canvas=document.createElement("canvas");
    canvas.width=cw; canvas.height=ch;
    canvas.getContext("2d").drawImage(img,sx,sy,cw,ch,0,0,cw,ch);
    previewImage.src=canvas.toDataURL("image/png");
    previewCard.classList.remove("hidden");
    status.textContent="선택한 코드 화면을 캡처했습니다. ✓";
  };
  img.onerror = () => {
    if (revision === captureRevision) status.textContent = "캡처 이미지를 불러오지 못했습니다.";
  };
  img.src=capture.dataUrl;
}
loadLatest();


async function cancelActiveOverlay() {
  const tabId = cropTabId;
  cropTabId = null;
  if (tabId != null) {
    try {
      await chrome.tabs.sendMessage(tabId, {type:"CANCEL_CROP"});
    } catch {
      // Navigating away also removes the overlay.
    }
  }
  cancelCropButton.classList.add("hidden");
}

async function cancelCropFromPanel() {
  await cancelActiveOverlay();
  status.textContent = "화면 선택을 취소했습니다.";
}

window.addEventListener("keydown", (event) => {
  if (cropTabId == null || (event.key !== "Escape" && event.code !== "Escape")) return;
  event.preventDefault();
  event.stopPropagation();
  void cancelCropFromPanel();
}, true);
cancelCropButton.addEventListener("click", cancelCropFromPanel);

// ---------- v0.3 AI Vision ----------
const visionButton=document.getElementById("visionButton");
const visionStatus=document.getElementById("visionStatus");
const recognizedCard=document.getElementById("recognizedCard");
const recognizedCode=document.getElementById("recognizedCode");
const languageBadge=document.getElementById("languageBadge");
const copyCodeButton=document.getElementById("copyCodeButton");
const startTutorButton = document.getElementById("startTutorButton");
const manualCodeButton = document.getElementById("manualCodeButton");

function clearCodeSelection() {
  visionRevision++;
  visionButton.disabled = false;
  visionButton.classList.remove("busy");
  visionButton.textContent = "✨ AI로 코드 인식";
  recognizedCode.value = "";
  recognizedCard.classList.add("hidden");
  languageBadge.textContent = "언어: -";
  visionStatus.textContent = "캡처 이미지에서 코드와 프로그래밍 언어를 인식합니다.";
}

manualCodeButton.addEventListener("click", () => {
  if (!recognizedCode.value.trim()) languageBadge.textContent = "언어: Python";
  recognizedCard.classList.remove("hidden");
  recognizedCode.focus({preventScroll:true});
});

const sampleCodeButton = document.getElementById("sampleCodeButton");

sampleCodeButton.addEventListener("click", async () => {
  await cancelActiveOverlay();
  captureRevision++;
  clearCodeSelection();
  previewImage.removeAttribute("src");
  previewCard.classList.add("hidden");
  await chrome.storage.local.remove(["latestCapture","captureError"]);
  recognizedCode.value = [
    "wallet = 50",
    "for cost in [8, 13, 5, 17]:",
    "    if cost >= 12:",
    "        wallet -= cost",
    "print(wallet)",
  ].join("\n");
  languageBadge.textContent = "언어: Python";
  recognizedCard.classList.remove("hidden");
  await chrome.storage.local.set({latestRecognizedCode:{language:"Python",code:recognizedCode.value,createdAt:Date.now()}});
  status.textContent = "예제 Python 코드를 불러왔어요.";
  await beginTutor();
});

async function loadRecognizedCode(){
  const revision = visionRevision;
  const {latestRecognizedCode} = await chrome.storage.local.get("latestRecognizedCode");
  if (revision === visionRevision && typeof latestRecognizedCode?.code === "string" && latestRecognizedCode.code) {
    recognizedCode.value = latestRecognizedCode.code;
    languageBadge.textContent = "언어: " + (latestRecognizedCode.language || "알 수 없음");
    recognizedCard.classList.remove("hidden");
  }
}
void loadRecognizedCode();

visionButton.addEventListener("click",async()=>{
  if (!previewImage.src) {
    visionStatus.textContent = "먼저 코드 화면을 선택해 주세요.";
    return;
  }
  if (!accountReadyForAI()) return;
  const image = previewImage.src;
  const revision = ++visionRevision;
  visionButton.disabled = true;
  visionButton.classList.add("busy");
  visionButton.textContent = "AI가 읽는 중...";
  visionStatus.textContent = "선택 영역의 코드를 인식하고 있어요.";

  try {
    const parsed = parseJSONOnly(await requestPublicAI("ocr",{image}));
    if (revision !== visionRevision) return;
    if (typeof parsed?.code !== "string" || !parsed.code.trim()) throw new Error("코드를 읽기 어려워요. 코드가 잘 보이도록 범위를 다시 선택해 주세요.");

    resetLessonUI();
    const language = typeof parsed.language === "string" && parsed.language.trim() ? parsed.language.trim() : "알 수 없음";
    recognizedCode.value = parsed.code;
    languageBadge.textContent = "언어: " + language;
    recognizedCard.classList.remove("hidden");
    visionStatus.textContent = "코드를 인식했어요. 원본과 비교해 필요한 부분을 수정할 수 있어요.";
    await chrome.storage.local.set({latestRecognizedCode:{language,code:parsed.code,createdAt:Date.now()}});
  } catch (error) {
    if (revision === visionRevision) visionStatus.textContent = explainAiError(error);
  } finally {
    if (revision === visionRevision) {
      visionButton.disabled = false;
      visionButton.classList.remove("busy");
      visionButton.textContent = "✨ AI로 코드 다시 인식";
    }
  }
});

recognizedCode.addEventListener("input",async()=>{
  if (tutorState.mode || startTutorButton.disabled || !chatArea.classList.contains("hidden")) resetLessonUI();
  if (visionButton.disabled) {
    visionRevision++;
    visionButton.disabled = false;
    visionButton.classList.remove("busy");
    visionStatus.textContent = "직접 수정한 코드를 학습에 사용할 수 있어요.";
    visionButton.textContent = "✨ AI로 코드 다시 인식";
  }
  const language=languageBadge.textContent.replace(/^언어:\s*/,"");
  await chrome.storage.local.set({
    latestRecognizedCode:{language,code:recognizedCode.value,edited:true,createdAt:Date.now()}
  });
});

copyCodeButton.addEventListener("click",async()=>{
  await navigator.clipboard.writeText(recognizedCode.value);
  copyCodeButton.textContent="복사됨 ✓";
  setTimeout(()=>copyCodeButton.textContent="복사",1200);
});



// ---------- v0.4 Socratic Tutor ----------
const tutorCard=document.getElementById("tutorCard");
const tutorIntro=document.getElementById("tutorIntro");
const modeBox=document.getElementById("modeBox");
const modeBadge=document.getElementById("modeBadge");
const modeReason=document.getElementById("modeReason");
const chatArea=document.getElementById("chatArea");
const answerArea=document.getElementById("answerArea");
const studentAnswer=document.getElementById("studentAnswer");
const sendAnswerButton=document.getElementById("sendAnswerButton");
const hintButton=document.getElementById("hintButton");
const tutorStatus=document.getElementById("tutorStatus");
const resetTutorButton=document.getElementById("resetTutorButton");
const readyFinishBox=document.getElementById("readyFinishBox");
const finishNowButton=document.getElementById("finishNowButton");
const deepenButton=document.getElementById("deepenButton");
const manualFinishButton=document.getElementById("manualFinishButton");

let tutorState={
  mode:null,
  language:null,
  diagnosis:null,
  question:null,
  turn:0,
  hintLevel:0,
  history:[]
};

function tutorBubble(role,text){
  const div=document.createElement("div");
  div.className="chat-bubble "+role;
  const label=document.createElement("span");
  label.className="chat-label";
  label.textContent=role==="tutor"?"CodeMentor":"나";
  div.appendChild(label);
  appendFormattedText(div,text);
  chatArea.appendChild(div);

  chatArea.scrollTop=chatArea.scrollHeight;
  return div;
}

let metaphorGeneration=0;
function attachConceptButton(bubble, code, tutorText) {
  if (!bubble || !code) return;
  const generation = metaphorGeneration;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "text-button";
  button.textContent = "AI 개념 그림 보기";
  bubble.append(button);
  button.addEventListener("click", async () => {
    if (!accountReadyForAI()) return;
    button.disabled = true;
    const original = button.textContent;
    button.textContent = "그림 만드는 중…";
    try {
      const input = "CODE:\n" + code + "\n\nCURRENT TUTOR RESPONSE:\n" + tutorText.slice(-1800);
      const text = await callTutorAI("visual",input);
      if (generation !== metaphorGeneration || !bubble.isConnected) return;
      if (!window.CodeMentorVisual.render(bubble,parseJSONOnly(text))) throw new Error("개념 그림을 만들지 못했어요.");
      button.remove();
      chatArea.scrollTop = chatArea.scrollHeight;
    } catch (error) {
      if (generation === metaphorGeneration) tutorStatus.textContent = explainAiError(error);
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  });
}
function revealLatestMetaphor(){
  const cards=chatArea.querySelectorAll('.inline-metaphor');
  const last=cards[cards.length-1];
  if(last) window.CodeMentorVisual?.reveal(last);
}
function showQuestionMetaphor(code,text){
  if(!/[?？]/.test(text))return;
  const bubble=Array.from(chatArea.querySelectorAll('.chat-bubble.tutor')).at(-1);
  if (bubble) attachConceptButton(bubble,code,text);
}

function getCodeLanguage(){
  return languageBadge.textContent.replace(/^언어:\s*/,"").trim()||"unknown";
}

function appendFormattedText(container,text){
  const parts=String(text||"").split(/(\*\*[^*]+\*\*)/g);
  for(const part of parts){
    if(part.startsWith("**") && part.endsWith("**") && part.length>4){
      const strong=document.createElement("strong");
      strong.textContent=part.slice(2,-2);
      container.appendChild(strong);
    }else{
      container.appendChild(document.createTextNode(part));
    }
  }
}

function renderFormattedBlock(container,text){
  container.replaceChildren();
  appendFormattedText(container,text);
}

async function callTutorAI(task,input) {
  return requestPublicAI(task,{input});
}

function recentDialogue() {
  const selected = [];
  let remaining = 4000;
  for (const entry of [...tutorState.history].reverse()) {
    if (remaining < 40) break;
    const text = String(entry.text);
    const line = (entry.role === "tutor" ? "Tutor: " : "Student: ") + text.slice(0,Math.min(1400,remaining - 12));
    selected.unshift(line);
    remaining -= line.length + 1;
  }
  return selected.join("\n");
}

function parseJSONOnly(text){
  const cleaned=text.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"");
  return JSON.parse(cleaned);
}

async function beginTutor(forcedMode = null) {
  const code = recognizedCode.value.trim();
  if (!code) {
    tutorStatus.textContent = "먼저 코드를 인식하거나 입력해 주세요.";
    return;
  }

  const revision = resetLessonUI();
  tutorIntro.classList.add("hidden");
  resetTutorButton.classList.remove("hidden");
  const language = getCodeLanguage();
  const tryTrace = !forcedMode && /python|파이썬|unknown|알 수 없음|^-$|분석 중/i.test(language);
  const result = tryTrace ? traceModel.trace(code) : null;
  if (result?.ok) {
    const questions = traceModel.questions(result);
    if (questions.length) {
      startTraceLesson(result, questions, code);
      return;
    }
  }

  if (result?.kind === "runtime") {
    modeBox.classList.remove("hidden");
    modeBadge.textContent = "Python 실행 오류";
    modeReason.textContent = result.message;
    tutorStatus.textContent = "코드를 수정한 뒤 다시 학습을 시작할 수 있어요.";
    return;
  }

  if (!accountReadyForAI()) {
    tutorIntro.classList.remove("hidden");
    tutorStatus.textContent = result?.ok === false ? result.message + " AI로 설명받으려면 로그인 후 다시 시작해 주세요." : "이 코드를 AI로 알아보려면 로그인 후 다시 시작해 주세요.";
    return;
  }

  startTutorButton.disabled = true;
  tutorStatus.textContent=forcedMode?"학습 모드를 바꾸는 중...":"코드를 분석하고 학습 방법을 정하는 중...";
  try{
    let analysis;
    if(forcedMode){
      analysis={
        mode:forcedMode,
        reason:forcedMode==="error"?"사용자가 오류 찾기 모드를 선택했습니다.":"사용자가 코드 이해 모드를 선택했습니다.",
        diagnosis:tutorState.diagnosis||""
      };
    }else{
      const analysisText=await callTutorAI(
"diagnose",
`Language: ${getCodeLanguage()}\n\nCODE:\n${code}`
      );
      if (!isCurrentLesson(revision)) return;
      analysis=parseJSONOnly(analysisText);
    }

    tutorState={
      mode:["error","understand","uncertain"].includes(analysis.mode)?analysis.mode:"uncertain",
      language:getCodeLanguage(),
      diagnosis:String(analysis.diagnosis||""),
      question:null,turn:0,hintLevel:0,history:[]
    };

    modeBox.classList.remove("hidden");
    modeBadge.textContent=tutorState.mode==="error"
      ?"AI 설명 · 오류 후보"
      :tutorState.mode==="understand"
        ?"AI 설명 · 코드 이해"
        :"AI 설명 · 입력 확인";
    modeReason.textContent = [result?.ok === false ? result.message : "", String(analysis.reason || "")].filter(Boolean).join(" ");
    if(readyFinishBox.parentElement===chatArea) manualFinishButton.before(readyFinishBox);
  metaphorGeneration++;
  chatArea.innerHTML="";
    chatArea.classList.remove("hidden");

    const qText=await callTutorAI("orient","MODE: " + tutorState.mode + "\nDIAGNOSIS: " + tutorState.diagnosis + "\nLanguage: " + tutorState.language + "\n\nCODE:\n" + code);
    if (!qText.trim()) throw new Error("AI가 학습 설명을 반환하지 않았어요.");
    if (!isCurrentLesson(revision)) return;
    tutorState.question=qText;
    tutorState.history.push({role:"tutor",text:qText});
    tutorBubble("tutor",qText);
    const firstBubble=chatArea.lastElementChild;
    attachConceptButton(firstBubble,code,qText);
    answerArea.classList.remove("hidden");
    manualFinishButton.classList.remove("hidden");
    sendAnswerButton.disabled=false;
    hintButton.disabled=false;
    studentAnswer.disabled=false;
    studentAnswer.value="";
    tutorStatus.textContent="정답을 바로 보여주지 않습니다. 생각나는 대로 답해보세요.";
  } catch (error) {
    if (isCurrentLesson(revision)) {
      tutorStatus.textContent = [result?.ok === false ? result.message : "", "튜터 시작 실패: " + (error?.message || String(error))].filter(Boolean).join(" ");
    }
  } finally {
    if (isCurrentLesson(revision)) startTutorButton.disabled = false;
  }
}

startTutorButton.addEventListener("click",()=>beginTutor());

async function continueTutor(kind){
  const code=recognizedCode.value.trim();
  const answer=studentAnswer.value.trim();

  const revision = lessonRevision;

  if(kind==="answer" && !answer){
    tutorStatus.textContent="먼저 내 생각을 한 줄이라도 적어주세요.";
    return;
  }

  sendAnswerButton.disabled=true;
  hintButton.disabled=true;
  tutorStatus.textContent=kind==="hint"?"힌트를 만드는 중...":"답변을 바탕으로 다음 질문을 만드는 중...";

  try{
    if(kind==="answer"){
      revealLatestMetaphor();
      tutorBubble("student",answer);
      tutorState.history.push({role:"student",text:answer});
      tutorState.turn++;
    }else{
      tutorState.hintLevel++;
    }

    const task = kind === "hint" ? "hint" : "answer";
    const input = "MODE: " + tutorState.mode + "\nDIAGNOSIS: " + tutorState.diagnosis + "\nHINT LEVEL: " + tutorState.hintLevel
      + "\nACTIVE QUESTION:\n" + (tutorState.question || "") + "\nCODE:\n" + code + "\n\nDIALOGUE:\n" + recentDialogue();
    const next = await callTutorAI(task,input);

    if (!isCurrentLesson(revision)) return;

    // Generate a follow-up only when the reply has no question.
    // Use a UI-level continuation rather than trusting prompt compliance alone.
    let guidedNext=next;
    const hasQuestion=/[?？]|(?:무엇|어떻게|왜|어떤|해볼까요|볼까요|인가요|일까요|까요)/.test(next.slice(-180));
    // Never append a fake question. A questionless answer is handled by
    // the progress evaluator and a focused follow-up if study should continue.
    tutorState.needsFollowup=(kind==="answer" && !hasQuestion);
    if (kind === "answer" && hasQuestion) tutorState.question = guidedNext;
    tutorState.history.push({role:"tutor",text:guidedNext});
    tutorBubble("tutor",guidedNext);
    if(kind==="answer" && !tutorState.needsFollowup) showQuestionMetaphor(code,guidedNext);
    studentAnswer.value="";
    tutorStatus.textContent=kind==="hint"
      ? `힌트 ${tutorState.hintLevel}단계 · 다시 생각해보세요.`
      : (tutorState.needsFollowup ? "다음 학습 단계를 확인하고 있어요..." : "튜터의 질문에 답해보세요.");
  } catch (error) {
    if (isCurrentLesson(revision)) tutorStatus.textContent = explainAiError(error);
  } finally {
    if (isCurrentLesson(revision)) {
      sendAnswerButton.disabled = false;
      hintButton.disabled = false;
    }
  }
}

sendAnswerButton.addEventListener("click",()=>continueTutor("answer"));
hintButton.addEventListener("click",()=>continueTutor("hint"));

resetTutorButton.addEventListener("click", resetLessonUI);

// ---------- v0.5 Learning completion & history ----------
const completionCard=document.getElementById("completionCard");
const noteTitle=document.getElementById("noteTitle");
const noteSummary=document.getElementById("noteSummary");
const saveNoteButton=document.getElementById("saveNoteButton");
const continueLearningButton=document.getElementById("continueLearningButton");
const noteSaveStatus=document.getElementById("noteSaveStatus");
const newSessionButton=document.getElementById("newSessionButton");
let currentSavedHistoryId=null;

const openHistoryButton=document.getElementById("openHistoryButton");
const inlineHistoryButton=document.getElementById("inlineHistoryButton");
const historyOverlay=document.getElementById("historyOverlay");
const closeHistoryButton=document.getElementById("closeHistoryButton");
const historyList=document.getElementById("historyList");
const historyDetail=document.getElementById("historyDetail");
const backHistoryButton=document.getElementById("backHistoryButton");
const historyTitleInput=document.getElementById("historyTitleInput");
const renameHistoryButton=document.getElementById("renameHistoryButton");
const historyNote=document.getElementById("historyNote");
const historyConversation=document.getElementById("historyConversation");
const deleteHistoryButton=document.getElementById("deleteHistoryButton");

let pendingLearningNote=null;
let selectedHistoryId=null;

async function getLearningHistory(){
  const {learningHistory=[]}=await chrome.storage.local.get("learningHistory");
  return Array.isArray(learningHistory)?learningHistory:[];
}
async function setLearningHistory(items){
  await chrome.storage.local.set({learningHistory:items});
}

async function evaluateLearningProgress(){
  const studentTurns=tutorState.history.filter(x=>x.role==="student").length;
  if(studentTurns<2) return {state:"CONTINUE",reason:"아직 대화가 충분하지 않음"};

  const code=recognizedCode.value.trim();
  const dialogue = recentDialogue();
  try{
    const result=await callTutorAI(
"progress",
`MODE: ${tutorState.mode}\nPRIVATE DIAGNOSIS: ${tutorState.diagnosis}\nCODE:\n${code}\n\nDIALOGUE:\n${dialogue}`
    );
    const parsed=parseJSONOnly(result);
    if(["READY_TO_FINISH","NEED_SUPPORT","CONTINUE"].includes(parsed.state)){
      if(parsed.state==="CONTINUE"){
        const confirmations=tutorState.history.filter(x=>
          x.role==="tutor" && /(맞아요|정확해요|잘 이해|핵심.*이해|그렇습니다|좋아요)/.test(x.text)
        ).length;
        if(studentTurns>=3 && confirmations>=2 && tutorState.history.filter(x=>x.role==="student" && x.text.trim().length>=12).length>=2){
          return {state:"READY_TO_FINISH",reason:"여러 차례 정답 확인과 핵심 설명이 완료됨"};
        }
      }
      return parsed;
    }
    return {state:"CONTINUE",reason:"판정 형식 오류"};
  }catch(e){
    console.debug("progress evaluation failed",e);
    return {state:"CONTINUE",reason:"판정 실패"};
  }
}
async function generateLearningNote(){
  const code=recognizedCode.value.trim();
  const dialogue = recentDialogue();
  const result=await callTutorAI(
"note",
`MODE: ${tutorState.mode}\nLANGUAGE: ${getCodeLanguage()}\nCODE:\n${code}\n\nDIALOGUE:\n${dialogue}`
  );
  return parseJSONOnly(result);
}

async function finishLearningSession(reason="completed"){
  const revision = lessonRevision;
  // Prevent duplicate finish calls while note generation is running.
  if(completionCard.dataset.finishing==="1") return;
  completionCard.dataset.finishing="1";

  tutorStatus.textContent="이번 학습 내용을 정리하고 있어요...";
  sendAnswerButton.disabled=true;
  hintButton.disabled=true;
  try{
    let note;
    try{
      note = traceLesson ? traceNote() : await generateLearningNote();
      if(!note || typeof note!=="object" || Array.isArray(note)) throw new Error("노트 형식 오류");
    }catch(noteError){
      console.warn("AI note failed; saving local summary instead",noteError);
      const firstTutor=tutorState.history.find(x=>x.role==="tutor")?.text||"";
      const lastTutor=[...tutorState.history].reverse().find(x=>x.role==="tutor")?.text||"";
      note={
        title:(firstTutor.split("\n").find(x=>x.trim())||"코드 이해 학습").replace(/^[#*\s📌]+/,"").slice(0,45)||"코드 이해 학습",
        summary:"학습 중 다룬 코드와 대화 기록을 보관했습니다.\n"+firstTutor.slice(0,700),
        confused:"AI 요약 생성에 실패해 대화 내용을 바탕으로 임시 노트를 만들었습니다.",
        keyPoint:lastTutor.slice(0,350)||"저장된 전체 대화를 다시 확인해 보세요."
      };
    }
    if (!isCurrentLesson(revision)) return;
    pendingLearningNote=note;
    noteTitle.value=note.title||"프로그래밍 학습 노트";
    renderFormattedBlock(noteSummary,
      `오늘 배운 것\n${note.summary||""}`+
      (note.confused?`\n\n헷갈렸던 부분\n${note.confused}`:"")+
      `\n\n핵심 한 줄\n${note.keyPoint||""}`);

    // Save automatically at the moment the session ends.
    const history=await getLearningHistory();
    if (!isCurrentLesson(revision)) return;
    const item={
      id:`study_${Date.now()}`,
      title:noteTitle.value.trim()||note.title||"프로그래밍 학습 노트",
      createdAt:Date.now(),
      endedBy:reason,
      mode:tutorState.mode,
      language:getCodeLanguage(),
      code:recognizedCode.value,
      note,
      conversation:[...tutorState.history]
    };
    history.unshift(item);
    await setLearningHistory(history);
    if (!isCurrentLesson(revision)) return;
    currentSavedHistoryId=item.id;

    completionCard.classList.remove("hidden");
    answerArea.classList.add("hidden");
    readyFinishBox.classList.add("hidden");
    manualFinishButton?.classList.add("hidden");

    tutorBubble("tutor",
      reason==="user_exit"
        ?"알겠어요. 요청하신 대로 이번 학습은 여기서 마치고, 지금까지 다룬 내용을 학습 노트로 정리했어요."
        :reason==="auto_mastery"
          ?"핵심 학습 목표에 도달한 것으로 보여 이번 학습을 정리했어요. 더 깊게 보고 싶다면 아래에서 이어갈 수 있어요."
          :"이번 학습에서 다룬 내용을 정리했어요."
    );

    noteSaveStatus.textContent="학습 노트와 전체 대화가 자동 저장되었습니다. ✓";
    tutorStatus.textContent="학습 완료 · 기록은 📚 학습 기록에서 언제든 다시 볼 수 있어요.";
    completionCard.scrollIntoView({behavior:"smooth",block:"start"});
  }catch(e){
    if (!isCurrentLesson(revision)) return;
    tutorStatus.textContent="학습 노트 생성 실패: "+(e?.message||String(e));
    sendAnswerButton.disabled=false;
    hintButton.disabled=false;
    if(reason==="completed") readyFinishBox.classList.remove("hidden");
    throw e;
  }finally{
    if (isCurrentLesson(revision)) completionCard.dataset.finishing="0";
  }
}

saveNoteButton.addEventListener("click",async()=>{
  if(!pendingLearningNote || !currentSavedHistoryId){
    noteSaveStatus.textContent="수정할 저장 기록이 없습니다.";
    return;
  }
  const history=await getLearningHistory();
  const item=history.find(x=>x.id===currentSavedHistoryId);
  if(!item){
    noteSaveStatus.textContent="저장된 기록을 찾지 못했습니다.";
    return;
  }
  item.title=noteTitle.value.trim()||item.title;
  item.note=pendingLearningNote;
  await setLearningHistory(history);
  noteSaveStatus.textContent="수정한 제목을 저장했습니다. ✓";
});

continueLearningButton.addEventListener("click",()=>{
  if (deepenTraceLesson()) return;
  completionCard.classList.add("hidden");
  answerArea.classList.remove("hidden");
  manualFinishButton.classList.remove("hidden");
  sendAnswerButton.disabled=false;
  hintButton.disabled=false;
  tutorStatus.textContent="좋아요. 저장된 핵심 학습 뒤에서 한 단계 더 깊게 이어갑니다.";
  tutorBubble("tutor","핵심 내용은 정리해두었어요. 이제 같은 코드에서 한 단계 더 깊게 생각해볼게요. 방금 배운 개념이 다른 입력이나 조건에서도 어떻게 달라질지 살펴볼까요?");
});

function resetLessonUI() {
  lessonRevision++;
  metaphorGeneration++;
  discardTraceLesson();
  tutorState = {mode:null, language:null, diagnosis:null, question:null, turn:0, hintLevel:0, history:[]};
  if (readyFinishBox.parentElement === chatArea) manualFinishButton.before(readyFinishBox);
  chatArea.replaceChildren();
  for (const panel of [chatArea, answerArea, modeBox, completionCard, readyFinishBox, manualFinishButton, resetTutorButton]) {
    panel.classList.add("hidden");
  }
  tutorIntro.classList.remove("hidden");
  completionCard.dataset.finishing = "0";
  for (const control of [sendAnswerButton, hintButton, startTutorButton, finishNowButton, manualFinishButton, studentAnswer]) {
    control.disabled = false;
  }
  pendingLearningNote = null;
  currentSavedHistoryId = null;
  noteSaveStatus.textContent = "";
  studentAnswer.value = "";
  tutorStatus.textContent = "";
  return lessonRevision;
}

newSessionButton.addEventListener("click", async () => {
  resetLessonUI();
  captureRevision++;
  clearCodeSelection();
  previewImage.removeAttribute("src");
  previewCard.classList.add("hidden");
  await cancelActiveOverlay();
  await chrome.storage.local.remove(["latestRecognizedCode","latestCapture","captureError"]);
  status.textContent = "새로운 코드 영역을 선택하거나 Python 코드를 붙여넣어 주세요.";
  window.scrollTo({top:0,behavior:"smooth"});
});

async function renderHistoryList(){
  historyDetail.classList.add("hidden");
  historyList.classList.remove("hidden");
  const history=await getLearningHistory();
  historyList.innerHTML="";
  if(!history.length){
    historyList.innerHTML='<div class="history-empty">아직 저장된 학습 기록이 없어요.<br>학습을 완료하면 노트와 대화를 저장할 수 있습니다.</div>';
    return;
  }
  for(const item of history){
    const div=document.createElement("button");
    div.type="button";
    div.className="history-item";
    const d=new Date(item.createdAt);
    const mode=item.mode==="error"?"오류 발견":item.mode==="understand"?"코드 이해":"추가 확인";
    div.innerHTML=`<div class="history-item-title"></div><div class="history-item-meta"></div><div class="history-open">노트 열기 →</div>`;
    div.querySelector(".history-item-title").textContent=item.title;
    div.querySelector(".history-item-meta").textContent=
      `${d.toLocaleDateString("ko-KR")} · ${mode} · ${item.language||"언어 미상"}`;
    div.addEventListener("click",()=>showHistoryDetail(item.id));
    historyList.appendChild(div);
  }
}

async function showHistoryDetail(id){
  const history=await getLearningHistory();
  const item=history.find(x=>x.id===id);
  if(!item){historyList.insertAdjacentText("afterbegin","저장된 노트를 찾지 못했습니다.");return;}
  selectedHistoryId=id;
  historyList.classList.add("hidden");
  historyDetail.classList.remove("hidden");
  historyTitleInput.value=item.title;
  const n=item.note||{};
  renderFormattedBlock(historyNote,
    `오늘 배운 것\n${n.summary||""}`+
    (n.confused?`\n\n헷갈렸던 부분\n${n.confused}`:"")+
    `\n\n핵심 한 줄\n${n.keyPoint||""}`);
  historyConversation.innerHTML="";
  for(const msg of (item.conversation||[])){
    const div=document.createElement("div");
    div.className="history-msg "+msg.role;
    const prefix=document.createElement("strong");
    prefix.textContent=msg.role==="tutor"?"CodeMentor: ":"나: ";
    div.appendChild(prefix);
    appendFormattedText(div,msg.text);
    historyConversation.appendChild(div);
  }
}

async function openLearningHistory(){
  historyOverlay.classList.remove("hidden");
  await renderHistoryList();
}
openHistoryButton.addEventListener("click",openLearningHistory);
inlineHistoryButton?.addEventListener("click",openLearningHistory);
closeHistoryButton.addEventListener("click",()=>historyOverlay.classList.add("hidden"));
backHistoryButton.addEventListener("click",renderHistoryList);

renameHistoryButton.addEventListener("click",async()=>{
  if(!selectedHistoryId)return;
  const history=await getLearningHistory();
  const item=history.find(x=>x.id===selectedHistoryId);
  if(!item)return;
  item.title=historyTitleInput.value.trim()||item.title;
  await setLearningHistory(history);
  renameHistoryButton.textContent="저장됨 ✓";
  setTimeout(()=>renameHistoryButton.textContent="제목 저장",1000);
});

deleteHistoryButton.addEventListener("click",async()=>{
  if(!selectedHistoryId)return;
  const history=(await getLearningHistory()).filter(x=>x.id!==selectedHistoryId);
  await setLearningHistory(history);
  selectedHistoryId=null;
  await renderHistoryList();
});

// Adaptive finish flow controls are initialized with the main tutor DOM references.\n
function userAskedToFinish(text) {
  const t = String(text || "").trim().toLowerCase().replace(/[.!?,~]+$/,"").replace(/\s+/g," ");
  return /^(?:여기까지(?: 할게요| 할래요)?|이제 됐어요|(?:이제 |학습을? )?(?:그만(?:할래요|할게요|하고 싶어요|해요)?|끝내(?:줘|주세요|자|고 싶어요)?|마칠래요?|마치자|마쳐 주세요|종료(?:해 주세요)?|마무리(?:해 주세요)?|정리해\s*줘)|stop|finish|end (?:the )?(?:session|lesson))$/.test(t);
}

function userNeedsSupport(text){
  const t=(text||"").trim().toLowerCase();
  return /(모르겠|잘\s*모르|어려워|너무\s*어렵|이해\s*안|헷갈|감이\s*안|무슨\s*말|왜\s*그런지\s*모르)/.test(t);
}

async function offerReadyToFinish(){
  // Keep the finish choice inside the same conversation, not as a second prompt.
  revealLatestMetaphor();
  chatArea.appendChild(readyFinishBox);
  readyFinishBox.classList.remove("hidden");
  answerArea.classList.add("hidden");
  manualFinishButton.classList.add("hidden");
  tutorState.needsFollowup=false;
  tutorStatus.textContent="학습 목표를 확인했어요. 정리하거나 더 연습할 수 있어요.";
  readyFinishBox.scrollIntoView({behavior:"smooth",block:"nearest"});
}

async function giveSupportResponse(){
  const revision = lessonRevision;
  const code=recognizedCode.value.trim();
  const dialogue = recentDialogue();
  try{
    const support=await callTutorAI(
"support",
`MODE: ${tutorState.mode}\nCODE:\n${code}\n\nDIALOGUE:\n${dialogue}`
    );
    if (!isCurrentLesson(revision)) return;
    tutorState.history.push({role:"tutor",text:support});
    tutorBubble("tutor",support);
    tutorStatus.textContent="질문 난이도를 낮췄어요. 천천히 다시 확인해봐요.";
  }catch(e){
    if (isCurrentLesson(revision)) tutorStatus.textContent="쉬운 설명 생성 실패: "+(e?.message||String(e));
  }
}

async function ensureNextQuestion(){
  if(!tutorState.needsFollowup) return;
  const revision = lessonRevision;
  tutorState.needsFollowup=false;
  const code=recognizedCode.value.trim();
  const dialogue = recentDialogue();
  try{
    const question=await callTutorAI(
      "followup",
      `CODE:\n${code}\nDIALOGUE:\n${dialogue}`);
    if (!isCurrentLesson(revision)) return;
    if(!question.trim() || !/[?？]/.test(question)) throw new Error("질문 형식 오류");
    tutorState.question=question.trim();
    tutorState.history.push({role:"tutor",text:question.trim()});
    tutorBubble("tutor",question.trim());
    showQuestionMetaphor(code,question.trim());
    tutorStatus.textContent="질문 하나에 답해보세요.";
  }catch(err){
    if (!isCurrentLesson(revision)) return;
    tutorState.history.push({role:"tutor",text:"지금 코드에서 가장 헷갈리는 줄은 어디인가요?"});
    tutorBubble("tutor","지금 코드에서 가장 헷갈리는 줄은 어디인가요?");
    tutorStatus.textContent="질문 생성이 원활하지 않아 이해도를 확인하는 질문을 표시했어요.";
  }
}

async function revealModelSolution(answer, revision) {
  const question = tutorState.question || tutorState.history.findLast((item) => item.role === "tutor")?.text || "";
  addRecordedBubble("student", answer);
  studentAnswer.value = "";
  sendAnswerButton.disabled = hintButton.disabled = true;
  try {
    const explanation = await callTutorAI(
      "solution",
      "CODE:\n" + recognizedCode.value.trim() + "\nCURRENT QUESTION:\n" + question
    );
    if (!isCurrentLesson(revision)) return;
    if (!explanation) throw new Error("설명 응답이 비어 있어요.");
    addRecordedBubble("tutor", explanation);
    tutorState.needsFollowup = true;
    await ensureNextQuestion();
  } catch (error) {
    if (isCurrentLesson(revision)) tutorStatus.textContent = "풀이 생성 실패: " + (error?.message || String(error));
  } finally {
    if (isCurrentLesson(revision)) sendAnswerButton.disabled = hintButton.disabled = false;
  }
}

const originalContinueTutor = continueTutor;
let activeAiTurn = null;
continueTutor = async function(kind) {
  const revision = lessonRevision;
  if (traceLesson) {
    await respondToTrace(kind);
    return;
  }
  if (activeAiTurn === revision) return;
  const typed = studentAnswer.value.trim();
  if (kind === "answer" && userAskedToFinish(typed) && !traceModel.askForSolution(typed)) {
    tutorBubble("student",typed);
    tutorState.history.push({role:"student",text:typed});
    studentAnswer.value = "";
    await finishLearningSession("user_exit");
    return;
  }
  if (!accountReadyForAI()) return;

  activeAiTurn = revision;
  try {
    if (kind === "answer" && traceModel.askForSolution(typed)) {
      await revealModelSolution(typed,revision);
      return;
    }
    if (kind === "answer" && userNeedsSupport(typed)) {
      tutorBubble("student",typed);
      tutorState.history.push({role:"student",text:typed});
      studentAnswer.value = "";
      await giveSupportResponse();
      return;
    }

    const previousLength = tutorState.history.length;
    await originalContinueTutor(kind);
    if (!isCurrentLesson(revision) || kind !== "answer" || answerArea.classList.contains("hidden") ||
        !tutorState.needsFollowup || tutorState.history.length <= previousLength ||
        tutorState.history.at(-1)?.role !== "tutor") return;

    // Ask for a separate progress result only when the reply had no next question.
    const result = await evaluateLearningProgress();
    if (!isCurrentLesson(revision)) return;
    if (result.state === "READY_TO_FINISH") await offerReadyToFinish();
    else if (result.state === "NEED_SUPPORT") {
      tutorState.needsFollowup = false;
      await giveSupportResponse();
    } else {
      readyFinishBox.classList.add("hidden");
      await ensureNextQuestion();
    }
  } finally {
    if (activeAiTurn === revision) activeAiTurn = null;
  }
};

finishNowButton.addEventListener("click",async()=>{
  if(finishNowButton.disabled) return;
  finishNowButton.disabled=true;
  const oldText=finishNowButton.textContent;
  finishNowButton.textContent="노트 만드는 중...";
  tutorStatus.textContent="학습을 마무리하고 노트를 생성하고 있어요...";
  try{
    await finishLearningSession("completed");
  }catch(e){
    tutorStatus.textContent="학습 종료 실패: "+(e?.message||String(e));
    readyFinishBox.classList.remove("hidden");
  }finally{
    finishNowButton.disabled=false;
    finishNowButton.textContent=oldText;
  }
});

manualFinishButton.addEventListener("click",async()=>{
  if(manualFinishButton.disabled) return;
  manualFinishButton.disabled=true;
  const oldText=manualFinishButton.textContent;
  manualFinishButton.textContent="노트 만드는 중...";
  tutorStatus.textContent="학습을 마무리하고 노트를 생성하고 있어요...";
  try{
    await finishLearningSession("user_exit");
  }catch(e){
    tutorStatus.textContent="학습 종료 실패: "+(e?.message||String(e));
  }finally{
    manualFinishButton.disabled=false;
    manualFinishButton.textContent=oldText;
  }
});

deepenButton.addEventListener("click",async()=>{
  if (deepenTraceLesson()) return;
  if (!accountReadyForAI()) return;
  const revision = lessonRevision;
  readyFinishBox.classList.add("hidden");
  answerArea.classList.remove("hidden");
  manualFinishButton.classList.remove("hidden");
  tutorStatus.textContent="좋아요. 같은 코드에서 한 단계 더 깊게 알아볼게요.";
  const code=recognizedCode.value.trim();
  const dialogue = recentDialogue();
  try{
    const q=await callTutorAI(
"deepen",
`MODE: ${tutorState.mode}\nCODE:\n${code}\n\nDIALOGUE:\n${dialogue}`
    );
    if (!isCurrentLesson(revision)) return;
    tutorState.question = q;
    tutorState.history.push({role:"tutor",text:q});
    tutorBubble("tutor",q);
  }catch(e){
    if (isCurrentLesson(revision)) tutorStatus.textContent="심화 질문 생성 실패: "+(e?.message||String(e));
  }
});

