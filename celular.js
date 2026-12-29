/* Feito em Forma, celular: tamanho da página, atalhos de etapa, botão voltar e barra de baixo.
 * Só mexe na interface. Não lê nem grava pedidos. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const small=matchMedia('(max-width:850px)');
  const visible=el=>!!el&&!el.hidden&&el.getClientRects().length>0;

  // ---------- Tamanho da página ----------
  const Z=window.FEF_ZOOM,MIN=.6,MAX=1.3;
  const clamp=v=>Math.min(MAX,Math.max(MIN,Math.round(v*20)/20));
  let zoom=Z.read();
  function showZoom(){
    $('zoomValue').textContent=`${Math.round(zoom*100)}%`;
    document.querySelector('[data-zoom="-1"]').disabled=zoom<=MIN;
    document.querySelector('[data-zoom="1"]').disabled=zoom>=MAX;
  }
  function setZoom(value){
    const next=clamp(value);if(next===zoom)return;
    // Mantém na tela o mesmo trecho da página depois da mudança.
    const place=window.scrollY/Math.max(1,document.documentElement.scrollHeight);
    zoom=next;Z.apply(zoom);showZoom();
    try{localStorage.setItem('fef_zoom',String(zoom));}catch(e){console.warn(e);}
    setTimeout(()=>{window.scrollTo(0,place*document.documentElement.scrollHeight);markStage();},300);
  }
  function watchPinch(doc){
    let start=0,target=0;
    const distance=e=>Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
    const hud=()=>{let el=document.querySelector('.zoom-hud');if(!el){el=document.createElement('div');el.className='zoom-hud';document.body.append(el);}return el;};
    const end=()=>{
      document.querySelector('.zoom-hud')?.remove();
      if(target)setZoom(target);
      start=target=0;
    };
    doc.addEventListener('touchstart',e=>{start=e.touches.length===2?distance(e):0;target=0;},{passive:true});
    doc.addEventListener('touchmove',e=>{
      if(!start||e.touches.length!==2)return;
      const ratio=distance(e)/start;
      // Com a página já ampliada, ou acima de 100%, a pinça normal do navegador continua valendo.
      if(!target&&(window.visualViewport.scale>zoom*1.02||(ratio>=1&&zoom>=1)))return;
      if(!target&&Math.abs(ratio-1)<.04){if(e.cancelable)e.preventDefault();return;}
      if(e.cancelable)e.preventDefault();
      target=clamp(zoom*ratio);hud().textContent=`${Math.round(target*100)}%`;
    },{passive:false});
    doc.addEventListener('touchend',end);doc.addEventListener('touchcancel',end);
  }
  if(Z.enabled()){
    $('zoomControl').hidden=false;showZoom();
    $('zoomControl').addEventListener('click',e=>{
      const step=e.target.closest('[data-zoom]')?.dataset.zoom;if(step===undefined)return;
      setZoom(step==='0'?1:zoom+Number(step)*.1);
    });
    watchPinch(document);
    $('calculatorFrame').addEventListener('load',()=>{try{watchPinch($('calculatorFrame').contentDocument);}catch(e){console.warn(e);}});
    screen.orientation?.addEventListener?.('change',()=>{if(zoom!==1)Z.apply(zoom);});
  }

  // ---------- Etapas do quadro ----------
  const board=$('boardView'),chips=$('stageChips');
  const columns=()=>[...board.querySelectorAll('.board-column')];
  let current='';
  function buildChips(){
    if(!small.matches)return;
    const markup=columns().map(c=>{
      const b=document.createElement('button');b.type='button';b.dataset.stage=c.dataset.status;
      b.style.setProperty('--status',getComputedStyle(c).getPropertyValue('--status'));
      b.append(c.getAttribute('aria-label')+' ');
      const n=document.createElement('span');n.textContent=c.querySelector('.column-count').textContent;b.append(n);
      return b;
    });
    chips.replaceChildren(...(board.hidden?[]:markup));current='';markStage();
  }
  function markStage(){
    if(!small.matches||board.hidden)return;
    const list=columns();if(!list.length)return;
    const atEnd=board.scrollLeft>0&&board.scrollLeft+board.clientWidth>=board.scrollWidth-2;
    const left=board.getBoundingClientRect().left+20;
    let active=list.find(c=>c.getBoundingClientRect().right>left+c.offsetWidth*.4)||list[0];
    // No fim da rolagem, a etapa tocada pode não chegar à borda esquerda.
    if(atEnd&&wanted&&list.some(c=>c.dataset.status===wanted))active=list.find(c=>c.dataset.status===wanted);
    if(active.dataset.status===current)return;
    current=active.dataset.status;
    chips.querySelectorAll('button').forEach(b=>{
      const on=b.dataset.stage===current;b.setAttribute('aria-current',String(on));
      if(on)chips.scrollTo({left:b.offsetLeft-(chips.clientWidth-b.offsetWidth)/2,behavior:'smooth'});
    });
  }
  let wanted='',frame=0;
  board.addEventListener('scroll',()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(markStage);},{passive:true});
  board.addEventListener('touchstart',()=>{wanted='';},{passive:true});
  chips.addEventListener('click',e=>{
    const button=e.target.closest('[data-stage]');if(!button)return;
    const column=columns().find(c=>c.dataset.status===button.dataset.stage);if(!column)return;
    wanted=button.dataset.stage;
    board.scrollTo({left:column.offsetLeft-columns()[0].offsetLeft,behavior:'smooth'});
    // Se a pessoa já tinha descido muito, volta ao começo da coluna.
    const top=board.getBoundingClientRect().top-120;if(top<0)window.scrollBy({top,behavior:'smooth'});
    setTimeout(()=>{current='';markStage();},450);
  });
  new MutationObserver(buildChips).observe(board,{childList:true,attributes:true,attributeFilter:['hidden']});
  small.addEventListener('change',buildChips);buildChips();

  // ---------- Barra de baixo ----------
  const shell=$('appShell'),menuOpen=()=>shell.classList.contains('mobile-menu-open');
  $('tabMore').addEventListener('click',e=>{e.stopPropagation();$('mobileMenuToggle').click();after();});
  $('tabNew').addEventListener('click',()=>$('newQuoteTop').click());
  $('menuSignOut').addEventListener('click',()=>$('signOut').click());
  const extra=()=>$('studioExtraWorkspace');
  function markMore(){$('tabMore').classList.toggle('active',!document.querySelector('.mobile-shortcuts [data-view].active'));}

  // ---------- Botão voltar do celular ----------
  // Fecha primeiro o que está aberto e depois volta para o quadro, em vez de sair do site.
  function backAction(){
    if(!visible(shell))return null;
    if(visible($('confirmOverlay')))return ()=>$('cancelConfirm').click();
    const form=$('studioFormOverlay');if(form)return ()=>form.querySelector('[data-module-action=close]').click();
    const modal=[...document.querySelectorAll('.modal-overlay')].filter(visible).pop();
    if(modal)return ()=>modal.querySelector('[data-close]').click();
    if(menuOpen())return ()=>$('mobileMenuClose').click();
    const months=document.querySelector('[data-history-back]');if(visible(months))return ()=>months.click();
    if(!visible(board)||visible(extra()))return ()=>document.querySelector('.side-nav [data-view=board]').click();
    return null;
  }
  let guarded=false;
  function guard(){if(small.matches&&!guarded&&backAction()){history.pushState({fef:true},'');guarded=true;}}
  window.addEventListener('popstate',()=>{
    if(!guarded)return;
    guarded=false;
    const action=backAction();
    if(action){action();after();}
    // Tudo já tinha sido fechado pela tela: este toque sai do site, como o esperado.
    else if(small.matches)history.back();
  });
  function after(){setTimeout(()=>{markMore();guard();},60);}
  document.addEventListener('click',after);markMore();
})();
