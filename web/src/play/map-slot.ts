/** Synchronized grid map, image layers, pieces and markers. */
import { h, replaceChildren } from '../lib/dom.ts';
import type { ClientState } from '../lib/state.ts';
import type { Component, PlayContext } from './context.ts';

export function mapPoint(clientX: number, clientY: number, rect: Pick<DOMRect, 'left'|'top'|'width'|'height'>, map: {width:number;height:number}) {
  return { x: (clientX - rect.left) / rect.width * map.width, y: (clientY - rect.top) / rect.height * map.height };
}

export function mountMap(container: HTMLElement, ctx: PlayContext): Component {
  const toolbar = h('div', {class:'map-toolbar', 'aria-label':'マップ操作'});
  const viewport = h('div', {class:'map-viewport', tabindex:'0', role:'application', 'aria-label':'マップ。駒をドラッグ、矢印キーで移動'});
  const board = h('div', {class:'map-board'});
  const status = h('p', {class:'hint map-status', role:'status'});
  viewport.append(board);
  const file = h('input', {type:'file', accept:'image/png,image/jpeg,image/gif,image/webp,image/svg+xml', hidden:true, 'aria-label':'画像をアップロード'}) as HTMLInputElement;
  const controls: HTMLButtonElement[] = [];
  const button = (label:string, fn:()=>void) => { const b=h('button',{type:'button',class:'btn btn-small'},label) as HTMLButtonElement; b.addEventListener('click',fn); controls.push(b); return b; };
  const upload=button('画像を追加',()=>file.click());
  const addPiece=button('駒を追加',()=>{
    const c=ctx.cs(), char=c.state.characters[0];
    void ctx.client.send({type:'piece.add',piece:{x:c.state.map.width/2,y:c.state.map.height/2,width:1,height:1,z:Date.now(), ...(char?{characterId:char.id,label:char.name,...(char.image?{image:char.image}:{})}:{label:'駒'})}}).catch(e=>ctx.report(`駒を追加できません: ${(e as Error).message}`));
  });
  const addPanel=button('パネルを追加',()=>{const m=ctx.cs().state.map; void ctx.client.send({type:'panel.add',panel:{x:m.width/2,y:m.height/2,width:2,height:1,z:Date.now(),text:'マーカー',color:'#f4d35e'}}).catch(e=>ctx.report(`パネルを追加できません: ${(e as Error).message}`));});
  const grid=button('グリッド表示',()=>{const m=ctx.cs().state.map; void ctx.client.send({type:'map.update',patch:{showGrid:!m.showGrid}}).catch(e=>ctx.report((e as Error).message));});
  const settings=button('マップ設定',()=>{
    const m=ctx.cs().state.map;
    const w=Number(prompt('マップ幅（マス）',String(m.width))), hh=Number(prompt('マップ高さ（マス）',String(m.height))), gs=Number(prompt('1マスの画像上ピクセル数',String(m.gridSize)));
    if([w,hh,gs].every(n=>Number.isFinite(n)&&n>0)) void ctx.client.send({type:'map.update',patch:{width:w,height:hh,gridSize:gs}}).catch(e=>ctx.report((e as Error).message));
  });
  const layerSelect=h('select',{'aria-label':'画像を背景/前景に設定'} ) as HTMLSelectElement;
  layerSelect.append(h('option',{value:''},'画像を背景/前景に…'));
  toolbar.append(upload,addPiece,addPanel,grid,settings,layerSelect);
  replaceChildren(container,toolbar,file,viewport,status);
  let latest:ClientState|undefined;
  const urls=new Map<string,string>();
  const imageUrl=(hash:string)=>`${ctx.api.baseUrl??''}/api/rooms/${encodeURIComponent(ctx.roomId)}/images/${hash}?token=${encodeURIComponent(new URLSearchParams(location.search).get('token')??'')}`;
  file.addEventListener('change',async()=>{
    const f=file.files?.[0]; if(!f)return;
    if(f.size>20*1024*1024){ctx.report('画像は1枚20 MiBまでです。');file.value='';return;}
    try {const token=new URLSearchParams(location.search).get('token')??''; const r=await fetch(`/api/rooms/${encodeURIComponent(ctx.roomId)}/images`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':f.type},body:f}); const data=await r.json() as {hash?:string;error?:{message?:string}}; if(!r.ok||!data.hash)throw Error(data.error?.message??`HTTP ${r.status}`); status.textContent=`画像を登録しました: ${data.hash}`; render(latest!);}
    catch(e){ctx.report(`画像をアップロードできませんでした: ${(e as Error).message}`);} finally {file.value='';}
  });
  layerSelect.addEventListener('change',()=>{const v=layerSelect.value;if(!v)return;const [layer,hash]=v.split(':');void ctx.client.send({type:'map.update',patch:{[layer==='bg'?'background':'foreground']:hash}}).catch(e=>ctx.report((e as Error).message));layerSelect.value='';});
  function render(cs:ClientState){
    latest=cs;const m=cs.state.map, editable=ctx.canEdit(); controls.forEach(b=>b.disabled=!editable); upload.hidden=!ctx.isGm(); settings.hidden=!ctx.isGm(); grid.textContent=m.showGrid?'グリッドを隠す':'グリッドを表示';
    board.style.aspectRatio=`${m.width}/${m.height}`; board.style.setProperty('--map-w',String(m.width));board.style.setProperty('--map-h',String(m.height));board.style.setProperty('--grid-size',`${100/m.width}%`);board.style.setProperty('--grid-color',m.gridColor??'rgba(255,255,255,.42)');
    board.replaceChildren(); if(m.background){const img=h('img',{class:'map-background',src:imageUrl(m.background),alt:'マップ背景'});board.append(img);}
    for(const p of [...cs.state.panels,...cs.state.pieces].sort((a,b)=>a.z-b.z)){
      const isPiece='characterId' in p, el=h('div',{class:isPiece?'map-object map-piece':'map-object map-panel-object',tabindex:editable&&!p.locked?'0':undefined,role:'button','aria-label':`${isPiece?'駒':'パネル'} ${('label' in p&&p.label)||('text' in p&&p.text)||''}${p.locked?'（ロック中）':''}`}) as HTMLDivElement;
      el.style.left=`${p.x/m.width*100}%`;el.style.top=`${p.y/m.height*100}%`;el.style.width=`${p.width/m.width*100}%`;el.style.height=`${p.height/m.height*100}%`; el.style.zIndex=String(Math.max(0,Math.min(10000,Math.round(p.z))));
      if(p.image){const im=h('img',{src:imageUrl(p.image),alt:''});el.append(im);}else if(isPiece&&p.characterId){const ch=cs.state.characters.find(c=>c.id===p.characterId); if(ch?.image)el.append(h('img',{src:imageUrl(ch.image),alt:''}));}
      const label=('label' in p?p.label:undefined)||('text' in p?p.text:undefined)||('characterId' in p&&p.characterId?cs.state.characters.find(c=>c.id===p.characterId)?.name:undefined)||''; if(label)el.append(h('span',{class:'map-object-label'},label));
      if(editable&&!p.locked){let drag:{x:number;y:number}|undefined;el.addEventListener('pointerdown',e=>{if(e.button!==0)return;drag=mapPoint(e.clientX,e.clientY,board.getBoundingClientRect(),m);el.setPointerCapture(e.pointerId);e.preventDefault();});el.addEventListener('pointerup',e=>{if(!drag)return;const pos=mapPoint(e.clientX,e.clientY,board.getBoundingClientRect(),m), dx=pos.x-drag.x,dy=pos.y-drag.y;drag=undefined;if(Math.abs(dx)+Math.abs(dy)<.001)return;void ctx.client.send(isPiece?{type:'piece.update',id:p.id,patch:{x:p.x+dx,y:p.y+dy}}:{type:'panel.update',id:p.id,patch:{x:p.x+dx,y:p.y+dy}}).catch(err=>ctx.report(`移動できません: ${(err as Error).message}`));});el.addEventListener('keydown',e=>{const d:Record<string,[number,number]>={ArrowLeft:[-.25,0],ArrowRight:[.25,0],ArrowUp:[0,-.25],ArrowDown:[0,.25]};const v=d[e.key];if(v){e.preventDefault();void ctx.client.send(isPiece?{type:'piece.update',id:p.id,patch:{x:p.x+v[0],y:p.y+v[1]}}:{type:'panel.update',id:p.id,patch:{x:p.x+v[0],y:p.y+v[1]}}).catch(err=>ctx.report((err as Error).message));}else if(e.key==='Delete'){void ctx.client.send(isPiece?{type:'piece.remove',id:p.id}:{type:'panel.remove',id:p.id}).catch(err=>ctx.report((err as Error).message));}});}
      board.append(el);
    }
    if(m.showGrid)board.classList.add('grid-on');else board.classList.remove('grid-on');
    if(m.foreground)board.append(h('img',{class:'map-foreground',src:imageUrl(m.foreground),alt:'マップ前景'}));
    const options=[h('option',{value:''},'画像を背景/前景に…')];for(const im of cs.state.images){options.push(h('option',{value:`bg:${im.hash}`},`背景: ${im.hash.slice(0,12)} (${im.size}B)`),h('option',{value:`fg:${im.hash}`},`前景: ${im.hash.slice(0,12)} (${im.size}B)`));}replaceChildren(layerSelect,...options);
    status.textContent=`${m.width}×${m.height} マス・駒 ${cs.state.pieces.length}・パネル ${cs.state.panels.length}${cs.self.role==='spectator'?'（観戦・読み取り専用）':''}`;
  }
  return {update(cs){render(cs);}};
}
