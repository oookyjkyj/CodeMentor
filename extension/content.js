(() => {
  if (globalThis.codeMentorCropLoaded) return;
  globalThis.codeMentorCropLoaded = true;

  let overlay=null, box=null, startX=0, startY=0, selecting=false;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "START_CROP") {
      startCrop();
      sendResponse({ok: true});
    } else if (msg.type === "CANCEL_CROP") {
      removeCrop();
      sendResponse({ok: true});
    }
  });

  function startCrop(){
    removeCrop();

    overlay=document.createElement("div");
    overlay.id="codementor-crop-overlay";
    overlay.tabIndex=-1;

    box=document.createElement("div");
    box.id="codementor-selection-box";

    const guide=document.createElement("div");
    guide.id="codementor-crop-guide";
    guide.textContent="코드 영역을 드래그하세요 · ESC로 취소";

    overlay.append(box, guide);
    document.documentElement.appendChild(overlay);

    overlay.addEventListener("mousedown", down);
    overlay.addEventListener("mousemove", move);
    overlay.addEventListener("mouseup", up);

    // Colab 같은 복잡한 페이지가 keydown을 가로채기 전에 capture 단계에서 받습니다.
    window.addEventListener("keydown", key, true);
    document.addEventListener("keydown", key, true);

    // 키 입력이 웹앱 내부 에디터가 아니라 오버레이로 향하도록 포커스합니다.
    overlay.focus({preventScroll:true});
  }

  function down(e){
    if (e.button != null && e.button !== 0) return;
    selecting=true;
    startX=e.clientX;
    startY=e.clientY;
    box.style.display="block";
    update(e.clientX,e.clientY);
  }

  function move(e){
    if(selecting) update(e.clientX,e.clientY);
  }

  function update(x,y){
    Object.assign(box.style,{
      left:Math.min(startX,x)+"px",
      top:Math.min(startY,y)+"px",
      width:Math.abs(x-startX)+"px",
      height:Math.abs(y-startY)+"px"
    });
  }

  async function up(){
    if(!selecting) return;
    selecting=false;

    const r=box.getBoundingClientRect();
    if(r.width<10 || r.height<10){
      cancelSelection();
      return;
    }

    const rect={left:r.left, top:r.top, width:r.width, height:r.height};
    const viewport={width:window.innerWidth, height:window.innerHeight};

    removeCrop();
    await new Promise(res=>setTimeout(res,120));

    try{
      const result=await chrome.runtime.sendMessage({
        type:"CAPTURE_CROP",
        rect,
        viewport
      });
      if(!result?.ok) console.error("CodeMentor capture failed:", result?.error);
    }catch(e){
      console.error("CodeMentor message failed:", e);
    }
  }

  function key(e){
    if(e.key === "Escape" || e.code === "Escape"){
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      cancelSelection();
    }
  }

  function cancelSelection(){
    removeCrop();
    chrome.runtime.sendMessage({type:"CROP_CANCELLED"}).catch(() => {});
  }

  function removeCrop(){
    window.removeEventListener("keydown", key, true);
    document.removeEventListener("keydown", key, true);

    if(overlay){
      overlay.removeEventListener("mousedown", down);
      overlay.removeEventListener("mousemove", move);
      overlay.removeEventListener("mouseup", up);
      overlay.remove();
    }

    overlay=null;
    box=null;
    selecting=false;
  }
})();
