importScripts("public-config.js", "public-worker.js");

chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true}).catch(console.error);

const MAX_CROP_EDGE = 2400;
const MAX_CROP_PIXELS = 2600000;
const MAX_CROP_BYTES = 2 * 1024 * 1024;
let cropRequest = 0;

async function cropScreenshot(dataUrl, rect, viewport) {
  if (!/^data:image\/png;base64,/.test(dataUrl) || !rect || !viewport ||
    ![rect.left,rect.top,rect.width,rect.height,viewport.width,viewport.height].every(Number.isFinite) ||
    !(rect.width > 0 && rect.height > 0 && viewport.width > 0 && viewport.height > 0)) {
    throw new Error("코드 영역을 다시 선택해 주세요.");
  }
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  try {
    const sx = bitmap.width / viewport.width;
    const sy = bitmap.height / viewport.height;
    const x = Math.max(0, Math.floor(rect.left * sx));
    const y = Math.max(0, Math.floor(rect.top * sy));
    const width = Math.min(bitmap.width, Math.ceil((rect.left + rect.width) * sx)) - x;
    const height = Math.min(bitmap.height, Math.ceil((rect.top + rect.height) * sy)) - y;
    if (width < 2 || height < 2) throw new Error("코드가 보이는 영역을 다시 선택해 주세요.");
    const scale = Math.min(1, MAX_CROP_EDGE / Math.max(width,height), Math.sqrt(MAX_CROP_PIXELS / (width * height)));
    const canvas = new OffscreenCanvas(Math.max(1,Math.floor(width * scale)),Math.max(1,Math.floor(height * scale)));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("코드 이미지 미리보기를 만들지 못했어요.");
    context.drawImage(bitmap,x,y,width,height,0,0,canvas.width,canvas.height);
    const blob = await canvas.convertToBlob({type:"image/png"});
    if (blob.size > MAX_CROP_BYTES) throw new Error("선택한 이미지가 커요. 코드 영역을 작게 선택해 주세요.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 16384) chunks.push(String.fromCharCode(...bytes.subarray(i,i + 16384)));
    return "data:image/png;base64," + btoa(chunks.join(""));
  } finally {
    bitmap.close();
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || sender.id !== chrome.runtime.id) return;

  const sidePanel = sender.url === chrome.runtime.getURL("sidepanel.html");
  if (globalThis.CodeMentorAccount.supports(message.type)) {
    if (!sidePanel) return;
    void globalThis.CodeMentorAccount.handle(message).then(sendResponse);
    return true;
  }

  if (message.type === "GET_ACTIVE_TAB" && sidePanel) {
    chrome.tabs.query({active:true,currentWindow:true})
      .then((tabs) => sendResponse({tab:tabs[0] || null}))
      .catch(() => sendResponse({tab:null}));
    return true;
  }

  if (message.type === "CROP_CANCELLED" && sender.tab) {
    cropRequest++;
    chrome.storage.local.set({cropCancelled:Date.now()})
      .then(() => sendResponse({ok:true}))
      .catch(() => sendResponse({ok:false}));
    return true;
  }

  if (message.type !== "CAPTURE_CROP" || !sender.tab) return;
  const request = ++cropRequest;

  (async () => {
    try {
      const windowId = sender.tab.windowId;
      const tabId = sender.tab.id;
      if (windowId == null || tabId == null) throw new Error("현재 웹페이지 탭을 찾지 못했어요.");
      const sameTab = async () => (await chrome.tabs.query({active:true,windowId}))[0]?.id === tabId;
      if (!(await sameTab())) throw new Error("탭이 바뀌었어요. 코드 영역을 다시 선택해 주세요.");
      const screenshot = await chrome.tabs.captureVisibleTab(windowId,{format:"png"});
      if (!(await sameTab())) throw new Error("탭이 바뀌었어요. 코드 영역을 다시 선택해 주세요.");
      const dataUrl = await cropScreenshot(screenshot,message.rect,message.viewport);
      if (request !== cropRequest) return sendResponse({ok:false,error:"새로운 캡처가 시작됐어요."});
      await chrome.storage.local.set({latestCapture:{dataUrl,cropped:true,createdAt:Date.now()},captureError:null});
      sendResponse({ok:true});
    } catch (error) {
      const raw = error?.message || "";
      const reason = /permission|activeTab|access|captureVisibleTab/i.test(raw)
        ? "이 탭에서 CodeMentor 툴바 아이콘을 다시 누른 뒤 선택해 주세요."
        : raw || "캡처에 실패했어요. 코드 영역을 다시 선택해 주세요.";
      try {
        if (request === cropRequest) await chrome.storage.local.set({captureError:reason});
      } finally {
        sendResponse({ok:false,error:reason});
      }
    }
  })().catch(console.error);
  return true;
});
