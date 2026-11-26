/** Synchronized grid map, image layers, pieces and markers. */
import { $, h, replaceChildren } from '../lib/dom.ts';
import type { ClientState } from '../lib/state.ts';
import type { Piece } from '../../../src/protocol/schemas.ts';
import { appendTokenVisual } from '../lib/map-token.ts';
import { displayScale, formatScalePercent, mapPointFromViewport } from '../lib/map-coordinates.ts';
import type { Component, PlayContext } from './context.ts';
import { openCharacterDialog } from './char-dialog.ts';
import { collectBackup, loadBackup, listBackups, saveBackup, validateBackup } from '../lib/backup.ts';

export function mountMap(container: HTMLElement, ctx: PlayContext): Component {
  const toolbar = h('div', {class:'map-toolbar', 'aria-label':'マップ操作'});
  const viewport = h('div', {class:'map-viewport', tabindex:'0', role:'application', 'aria-label':'マップ。駒をドラッグ、矢印キーで移動'});
  const board = h('div', {class:'map-board'});
  const boardBaseRect=()=>{const vr=viewport.getBoundingClientRect(),width=board.offsetWidth,height=board.offsetHeight;return{left:vr.left+(viewport.clientWidth-width)/2,top:vr.top+(viewport.clientHeight-height)/2,width,height};};
  let zoom=1, pan={x:0,y:0}, dragPan:{x:number;y:number;px:number;py:number}|undefined;
  const viewControls=h('div',{class:'map-view-controls','aria-label':'マップ表示'});
  const zoomLabel=h('output',{class:'zoom-label','aria-live':'polite',title:'表示倍率（1マス=48pxを100%とした実際の倍率）'},'');
  const applyView=()=>{board.style.transform=`translate(${pan.x}px,${pan.y}px) scale(${zoom})`;const mw=latest?.state.map.width??0;zoomLabel.textContent=formatScalePercent(displayScale(board.offsetWidth,mw,zoom));};
  const setZoom=(next:number,anchorX=viewport.clientWidth/2,anchorY=viewport.clientHeight/2)=>{const rect=board.getBoundingClientRect(),vr=viewport.getBoundingClientRect();const cx=anchorX-(rect.left-vr.left+rect.width/2),cy=anchorY-(rect.top-vr.top+rect.height/2);const z=Math.max(.25,Math.min(4,next));pan={x:pan.x+cx*(1-z/zoom),y:pan.y+cy*(1-z/zoom)};zoom=z;applyView();};
  const zoomOut=h('button',{type:'button',class:'btn btn-small','aria-label':'縮小'},'−');zoomOut.addEventListener('click',()=>setZoom(zoom/1.2));
  const zoomIn=h('button',{type:'button',class:'btn btn-small','aria-label':'拡大'},'＋');zoomIn.addEventListener('click',()=>setZoom(zoom*1.2));
  const fit=h('button',{type:'button',class:'btn btn-small','aria-label':'全体表示'},'全体');fit.addEventListener('click',()=>{zoom=1;pan={x:0,y:0};applyView();});
  viewControls.append(zoomOut,zoomLabel,zoomIn,fit);
  viewport.addEventListener('wheel',e=>{e.preventDefault();const r=viewport.getBoundingClientRect();setZoom(zoom*(e.deltaY<0?1.12:1/1.12),e.clientX-r.left,e.clientY-r.top);},{passive:false});
  viewport.addEventListener('pointerdown',e=>{if(e.button!==0||(e.target!==viewport&&e.target!==board))return;dragPan={x:pan.x,y:pan.y,px:e.clientX,py:e.clientY};viewport.setPointerCapture(e.pointerId);});
  viewport.addEventListener('pointermove',e=>{if(!dragPan)return;pan={x:dragPan.x+e.clientX-dragPan.px,y:dragPan.y+e.clientY-dragPan.py};applyView();});
  viewport.addEventListener('pointerup',()=>{dragPan=undefined;});
  const status = h('p', {class:'hint map-status', role:'status'});
  viewport.append(board,viewControls);
  new ResizeObserver(()=>applyView()).observe(board);
  const file = h('input', {type:'file', accept:'image/png,image/jpeg,image/gif,image/webp,image/svg+xml', hidden:true, 'aria-label':'画像をアップロード'}) as HTMLInputElement;
  const controls: HTMLButtonElement[] = [];
  const button = (label:string, fn:()=>void) => { const b=h('button',{type:'button',class:'btn btn-small'},label) as HTMLButtonElement; b.addEventListener('click',()=>{fn();b.closest('details')?.removeAttribute('open');}); controls.push(b); return b; };
  const upload=button('画像を追加',()=>file.click());
  const addPiece=button('駒を追加',()=>{
    const c=ctx.cs(), chars=c.state.characters, char=chars.length?chars[c.state.pieces.length%chars.length]:undefined, m=c.state.map, index=c.state.pieces.length;
    void ctx.client.send({type:'piece.add',piece:{x:Math.min(m.width-1.1,Math.max(0,m.width/2-5+(index%3)*2)),y:Math.min(m.height-1,m.height/2+1.2+Math.floor(index/3)*1.5),width:1,height:1,z:Date.now(), ...(char?{characterId:char.id,label:char.name,...(char.image?{image:char.image}:{})}:{label:'駒'})}}).catch(e=>ctx.report(`駒を追加できません: ${(e as Error).message}`));
  });
  const addPanel=button('パネルを追加',()=>{const m=ctx.cs().state.map; void ctx.client.send({type:'panel.add',panel:{x:Math.min(m.width-2,m.width/2+1),y:m.height/2,width:2,height:1,z:Date.now(),text:'マーカー',color:'#f4d35e'}}).catch(e=>ctx.report(`パネルを追加できません: ${(e as Error).message}`));});
  const mapDialog = h('dialog',{class:'dialog-wide map-settings-dialog'});
  const mapForm=h('form',{method:'dialog'});
  const mapWidth=h('input',{type:'number',min:'1',max:'200',step:'1',required:true,'aria-label':'マップ幅（マス）'}) as HTMLInputElement;
  const mapHeight=h('input',{type:'number',min:'1',max:'200',step:'1',required:true,'aria-label':'マップ高さ（マス）'}) as HTMLInputElement;
  const gridSize=h('input',{type:'number',min:'1',max:'10000',step:'1',required:true,'aria-label':'グリッドサイズ（画像px）'}) as HTMLInputElement;
  const gridCheck=h('input',{type:'checkbox','aria-label':'グリッドを表示'}) as HTMLInputElement;
  const backgroundSelect=h('select',{'aria-label':'背景画像'}) as HTMLSelectElement;
  const foregroundSelect=h('select',{'aria-label':'前景画像'}) as HTMLSelectElement;
  const settingsError=h('p',{class:'error',role:'alert',hidden:true});
  mapForm.append(h('h2',null,'マップ設定'),h('label',{class:'map-setting-field'},'幅（マス）',mapWidth),h('label',{class:'map-setting-field'},'高さ（マス）',mapHeight),h('label',{class:'map-setting-field'},'グリッドサイズ（画像px）',gridSize),h('label',{class:'check'},gridCheck,' グリッドを表示'),h('label',{class:'map-setting-field'},'背景画像',backgroundSelect),h('label',{class:'map-setting-field'},'前景画像',foregroundSelect),settingsError,h('div',{class:'dialog-actions'},h('button',{type:'button',class:'btn',onclick:()=>mapDialog.close()},'キャンセル'),h('button',{type:'submit',class:'btn btn-primary'},'設定を保存')));
  mapDialog.append(mapForm);document.body.append(mapDialog);
  mapForm.addEventListener('submit',async e=>{e.preventDefault();const patch={width:mapWidth.valueAsNumber,height:mapHeight.valueAsNumber,gridSize:gridSize.valueAsNumber,showGrid:gridCheck.checked,background:backgroundSelect.value||null,foreground:foregroundSelect.value||null};try{await ctx.client.send({type:'map.update',patch});mapDialog.close();}catch(err){settingsError.hidden=false;settingsError.textContent=`保存できませんでした: ${(err as Error).message}`;}});
  const settings=button('マップ設定',()=>{const m=ctx.cs().state.map;mapWidth.value=String(m.width);mapHeight.value=String(m.height);gridSize.value=String(m.gridSize);gridCheck.checked=m.showGrid;settingsError.hidden=true;mapDialog.showModal();});
  const addMenu=h('details',{class:'map-action-menu'});addMenu.append(h('summary',null,'＋ 追加'),upload,addPiece,addPanel);
  toolbar.append(addMenu,settings);
  const backupStatus=$<HTMLElement>('#header-save-state');
  const exportBtn=button('JSONを書き出す',async()=>{try{const b=await loadBackup(ctx.roomId);if(!b)throw Error('保存済みの控えがありません');const a=document.createElement('a');const url=URL.createObjectURL(new Blob([JSON.stringify(b)],{type:'application/json'}));a.href=url;a.download=`trpg-${ctx.roomId}-backup.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1_000);}catch(e){ctx.report(`書き出し失敗: ${(e as Error).message}`);}});
  const restoreBtn=button('控えから復元',async()=>{try{const rows=await listBackups();if(!rows.length)throw Error('IndexedDB に控えがありません');const choice=prompt(`復元する控えの番号を入力:\n${rows.map((r,i)=>`${i+1}: ${r.roomId} (${new Date(r.savedAt).toLocaleString()})`).join('\\n')}`);if(!choice)return;const row=rows[Number(choice)-1];if(!row)throw Error('選択番号が不正です');const backup=await loadBackup(row.roomId);if(!backup)throw Error('控えが見つかりません');await restore(backup); }catch(e){ctx.report(`復元失敗: ${(e as Error).message}`);}});
  const importFile=h('input',{type:'file',accept:'application/json,.json',hidden:true}) as HTMLInputElement;
  const importBtn=button('JSONを読み込む',()=>importFile.click());
  importFile.addEventListener('change',async()=>{try{const f=importFile.files?.[0];if(!f)return;if(f.size>280*1024*1024)throw Error('JSONファイルが大きすぎます');await restore(await validateBackup(JSON.parse(await f.text())));}catch(e){ctx.report(`インポート失敗: ${(e as Error).message}`);}finally{importFile.value='';}});
  async function restore(backup:Awaited<ReturnType<typeof validateBackup>>){if(!ctx.isGm())throw Error('GM のみ復元できます');const token=new URLSearchParams(location.search).get('token')??'';for(const meta of backup.state.images){const image=backup.images[meta.hash]!;const bytes=Uint8Array.from(atob(image.data),c=>c.charCodeAt(0));const r=await fetch(`/api/rooms/${encodeURIComponent(ctx.roomId)}/images`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':image.mime},body:bytes});if(!r.ok)throw Error(`画像再登録に失敗しました (HTTP ${r.status})`);}const r=await fetch(`/api/rooms/${encodeURIComponent(ctx.roomId)}/state`,{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(backup.state)});if(!r.ok)throw Error(`状態復元に失敗しました (HTTP ${r.status})`);backupStatus.textContent='控えから復元しました';}
  $('#header-more-content').append(exportBtn,restoreBtn,importBtn,importFile);
  let saveTimer:ReturnType<typeof setTimeout>|undefined;
  let saving=false;
  async function autoSave(cs:ClientState){if(cs.self.role!=='gm'||saving)return;saving=true;backupStatus.textContent='控えを保存中…';try{const referenced=new Set([cs.state.map.background,cs.state.map.foreground,...cs.state.characters.map(c=>c.image),...cs.state.pieces.map(p=>p.image),...cs.state.panels.map(p=>p.image)].filter((x):x is string=>!!x));const images=[...cs.state.images,...[...uploadedImages.values()].filter(im=>referenced.has(im.hash)&&!cs.state.images.some(old=>old.hash===im.hash))];const backupState={...cs.state,images};const bytes=new Map<string,{mime:string;bytes:Uint8Array}>();for(const meta of images){const r=await fetch(imageUrl(meta.hash));if(!r.ok)throw Error(`画像 ${meta.hash} を取得できません (HTTP ${r.status})`);bytes.set(meta.hash,{mime:meta.mime,bytes:new Uint8Array(await r.arrayBuffer())});}const b=await collectBackup(backupState,bytes);await saveBackup(ctx.roomId,b);backupStatus.textContent=`控えを保存しました (${new Date().toLocaleTimeString()})`;}catch(e){backupStatus.textContent='控え保存に失敗';ctx.report(`自動控え保存失敗: ${(e as Error).message}`);}finally{saving=false;if(latest&&latest!==cs){clearTimeout(saveTimer);saveTimer=setTimeout(()=>void autoSave(latest!),100);}}}
  replaceChildren(container,toolbar,file,viewport,status);
  let latest:ClientState|undefined;
  const urls=new Map<string,string>();
  const uploadedImages=new Map<string,{hash:string;mime:string;size:number}>();
  const imageUrl=(hash:string)=>`${ctx.api.baseUrl??''}/api/rooms/${encodeURIComponent(ctx.roomId)}/images/${hash}?token=${encodeURIComponent(new URLSearchParams(location.search).get('token')??'')}`;
  file.addEventListener('change',async()=>{
    const f=file.files?.[0]; if(!f)return;
    if(f.size>20*1024*1024){ctx.report('画像は1枚20 MiBまでです。');file.value='';return;}
    try {const token=new URLSearchParams(location.search).get('token')??''; const r=await fetch(`/api/rooms/${encodeURIComponent(ctx.roomId)}/images`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':f.type},body:f}); const data=await r.json() as {hash?:string;error?:{message?:string}}; if(!r.ok||!data.hash)throw Error(data.error?.message??`HTTP ${r.status}`); status.textContent=`画像を登録しました: ${data.hash}`; uploadedImages.set(data.hash,{hash:data.hash,mime:f.type,size:f.size}); render(latest!);}
    catch(e){ctx.report(`画像をアップロードできませんでした: ${(e as Error).message}`);} finally {file.value='';}
  });
  function render(cs:ClientState){
    latest=cs;const m=cs.state.map, editable=ctx.canEdit(); controls.forEach(b=>b.disabled=!editable); addMenu.hidden=!editable; settings.hidden=!ctx.isGm(); toolbar.hidden=!editable&&!ctx.isGm(); exportBtn.hidden=restoreBtn.hidden=importBtn.hidden=!ctx.isGm(); exportBtn.disabled=restoreBtn.disabled=importBtn.disabled=!ctx.isGm(); upload.hidden=!ctx.isGm(); if(cs.self.role==='gm'){clearTimeout(saveTimer);saveTimer=setTimeout(()=>void autoSave(cs),700);}
    const images=[...new Map([...cs.state.images,...uploadedImages.values()].map(im=>[im.hash,im])).values()];
    const opts=(current?:string)=>[h('option',{value:''},'なし'),...images.map(im=>h('option',{value:im.hash},`${im.hash.slice(0,12)} (${im.size}B)`))];
    replaceChildren(backgroundSelect,...opts(m.background));replaceChildren(foregroundSelect,...opts(m.foreground));backgroundSelect.value=m.background??'';foregroundSelect.value=m.foreground??'';
    board.style.aspectRatio=`${m.width}/${m.height}`; board.style.setProperty('--map-w',String(m.width));board.style.setProperty('--map-h',String(m.height));board.style.setProperty('--grid-size',`${100/m.width}%`);board.style.setProperty('--grid-color',m.gridColor??'rgba(255,255,255,.42)');
    board.replaceChildren(); if(m.background){const img=h('img',{class:'map-background',src:imageUrl(m.background),alt:'マップ背景'});board.append(img);} if(m.showGrid)board.append(h('div',{class:'map-grid-overlay','aria-hidden':'true'}));
    for(const p of [...cs.state.panels,...cs.state.pieces].sort((a,b)=>a.z-b.z)){
      const isPiece=cs.state.pieces.some(piece=>piece.id===p.id), el=h('div',{class:isPiece?'map-object map-piece':'map-object map-panel-object',tabindex:editable&&!p.locked?'0':undefined,role:'button','aria-label':`${isPiece?'駒':'パネル'} ${('label' in p&&p.label)||('text' in p&&p.text)||''}${p.locked?'（ロック中）':''}`}) as HTMLDivElement;
      el.style.left=`${p.x/m.width*100}%`;el.style.top=`${p.y/m.height*100}%`;el.style.width=`${p.width/m.width*100}%`;el.style.height=`${p.height/m.height*100}%`; el.style.zIndex=String(Math.max(0,Math.min(10000,Math.round(p.z))));
      if(isPiece){const piece=p as Piece,char=piece.characterId?cs.state.characters.find(c=>c.id===piece.characterId):undefined;appendTokenVisual(el,piece,char,imageUrl);}
      else {if('image' in p&&p.image)el.append(h('img',{src:imageUrl(p.image),alt:''}));if('color' in p&&p.color)el.style.backgroundColor=p.color;if('text' in p&&p.text)el.append(h('span',{class:'map-panel-label'},p.text));}
      if(editable&&!p.locked){el.addEventListener('dblclick',()=>{const updated=isPiece?{label:prompt('駒の名前',('label' in p&&p.label)||'')}: {text:prompt('パネルの文字',('text' in p&&p.text)||''),color:prompt('パネルの色（CSS 色）',('color' in p&&p.color)||'#f4d35e')};if(Object.values(updated).some(v=>v===null))return;void ctx.client.send(isPiece?{type:'piece.update',id:p.id,patch:updated}:{type:'panel.update',id:p.id,patch:updated}).catch(err=>ctx.report(`編集できません: ${(err as Error).message}`));});el.addEventListener('contextmenu',e=>{e.preventDefault();document.querySelector('.map-context-menu')?.remove();const menu=h('div',{class:'map-context-menu',role:'menu',style:{left:`${e.clientX}px`,top:`${e.clientY}px`}});const edit=h('button',{type:'button',role:'menuitem'},'編集');edit.addEventListener('click',()=>{menu.remove();const updated=isPiece?{label:prompt('駒の名前',('label' in p&&p.label)||'')}: {text:prompt('パネルの文字',('text' in p&&p.text)||''),color:prompt('パネルの色（CSS 色）',('color' in p&&p.color)||'#f4d35e')};if(Object.values(updated).some(v=>v===null))return;void ctx.client.send(isPiece?{type:'piece.update',id:p.id,patch:updated}:{type:'panel.update',id:p.id,patch:updated}).catch(err=>ctx.report(`編集できません: ${(err as Error).message}`));});const character=isPiece&&'characterId' in p&&p.characterId?cs.state.characters.find(c=>c.id===p.characterId):undefined;const charEdit=character?h('button',{type:'button',role:'menuitem'},'キャラを編集'):null;if(charEdit&&character)charEdit.addEventListener('click',()=>{menu.remove();openCharacterDialog(ctx,character);});const del=h('button',{type:'button',role:'menuitem'},'削除');del.addEventListener('click',()=>{menu.remove();if(!confirm(`${isPiece?'駒':'パネル'}を削除しますか？`))return;void ctx.client.send(isPiece?{type:'piece.remove',id:p.id}:{type:'panel.remove',id:p.id}).catch(err=>ctx.report(`削除できません: ${(err as Error).message}`));});menu.append(edit,...(charEdit?[charEdit]:[]),del);document.body.append(menu);}); let drag:{x:number;y:number}|undefined;el.addEventListener('pointerdown',e=>{if(e.button!==0)return;drag=mapPointFromViewport(e.clientX,e.clientY,boardBaseRect(),m,zoom,pan);el.setPointerCapture(e.pointerId);e.preventDefault();});el.addEventListener('pointerup',e=>{if(!drag)return;const pos=mapPointFromViewport(e.clientX,e.clientY,boardBaseRect(),m,zoom,pan), dx=pos.x-drag.x,dy=pos.y-drag.y;drag=undefined;if(Math.abs(dx)+Math.abs(dy)<.001)return;void ctx.client.send(isPiece?{type:'piece.update',id:p.id,patch:{x:p.x+dx,y:p.y+dy}}:{type:'panel.update',id:p.id,patch:{x:p.x+dx,y:p.y+dy}}).catch(err=>ctx.report(`移動できません: ${(err as Error).message}`));});el.addEventListener('keydown',e=>{const d:Record<string,[number,number]>={ArrowLeft:[-.25,0],ArrowRight:[.25,0],ArrowUp:[0,-.25],ArrowDown:[0,.25]};const v=d[e.key];if(v){e.preventDefault();void ctx.client.send(isPiece?{type:'piece.update',id:p.id,patch:{x:p.x+v[0],y:p.y+v[1]}}:{type:'panel.update',id:p.id,patch:{x:p.x+v[0],y:p.y+v[1]}}).catch(err=>ctx.report((err as Error).message));}else if(e.key==='Delete'){if(!confirm(`${isPiece?'駒':'パネル'}を削除しますか？`))return;void ctx.client.send(isPiece?{type:'piece.remove',id:p.id}:{type:'panel.remove',id:p.id}).catch(err=>ctx.report((err as Error).message));}});}
      board.append(el);
    }
    if(m.showGrid)board.classList.add('grid-on');else board.classList.remove('grid-on');
    applyView();
    if(m.foreground)board.append(h('img',{class:'map-foreground',src:imageUrl(m.foreground),alt:'マップ前景'}));
    status.textContent=`${m.width}×${m.height} マス・駒 ${cs.state.pieces.length}・パネル ${cs.state.panels.length}${cs.self.role==='spectator'?'（観戦・読み取り専用）':''}`;
  }
  return {update(cs){render(cs);}};
}
