/* CodeMentor 1.0: explanatory, answer-reactive metaphors; never a Python executor. */
window.CodeMentorVisual=(()=>{
 const allowed=new Set(['boxes','sequence','decision','flow']);
 function render(bubble,raw){
  if(!raw || !allowed.has(raw.type) || !Array.isArray(raw.items))return false;
  const items=raw.items.slice(0,5).filter(x=>x&&typeof x.label==='string'&&typeof x.value==='string');
  if(!items.length)return false;
  const card=document.createElement('section');card.className='inline-metaphor';
  const heading=document.createElement('div');heading.className='metaphor-title';heading.textContent='🧩 '+String(raw.title||'개념 시각화').slice(0,55);card.append(heading);
  const note=document.createElement('p');note.className='metaphor-note';note.textContent='개념 이해를 위한 예시 · 실제 코드 실행 결과가 아닙니다';card.append(note);
  const area=document.createElement('div');area.className='metaphor-general metaphor-'+raw.type;
  items.forEach((item,i)=>{
   const cell=document.createElement('div');cell.className='metaphor-cell';
   const label=document.createElement('small');label.textContent=item.label.slice(0,65);
   const value=document.createElement('b');value.textContent=item.value.slice(0,90);
   cell.append(label,value);area.append(cell);
   if(raw.type==='sequence'&&i<items.length-1){const arrow=document.createElement('span');arrow.className='metaphor-arrow';arrow.textContent='→';area.append(arrow);}
  });card.append(area);
  if(typeof raw.explanation==='string'&&raw.explanation.trim()){
   const desc=document.createElement('p');desc.className='metaphor-description';desc.textContent=raw.explanation.slice(0,200);card.append(desc);
  }
  if(typeof raw.reveal==='string'&&raw.reveal.trim()){
   const reveal=document.createElement('div');reveal.className='metaphor-reveal';reveal.hidden=true;
   reveal.textContent='💡 '+raw.reveal.slice(0,230);card.append(reveal);
   const button=document.createElement('button');button.type='button';button.className='metaphor-reveal-button';button.textContent='설명 더 보기';
   button.addEventListener('click',()=>{reveal.hidden=false;button.remove();});card.append(button);
  }
  bubble.append(card);return true;
 }
 function reveal(card){if(!card)return;const el=card.querySelector('.metaphor-reveal');if(el)el.hidden=false;card.querySelector('.metaphor-reveal-button')?.remove();}
 return {render,reveal};
})();
