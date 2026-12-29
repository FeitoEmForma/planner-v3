(() => {
  'use strict';
  const STORAGE_KEY = 'feito_em_forma_planner_v1';
  const STATUS_CONFIG_KEY='feito_em_forma_status_config_v1';
  const DEFAULT_STATUSES = [
    {id:'a_fazer',label:'Orçamentos a fazer',short:'A fazer',color:'#c18e37'},
    {id:'enviado',label:'Enviado ao cliente',short:'Enviado',color:'#5989b3'},
    {id:'aprovado',label:'Orçamento aprovado',short:'Aprovado',color:'#3e9674'},
    {id:'producao',label:'Em produção',short:'Em produção',color:'#9672ba'},
    {id:'embalagem',label:'Embalamento',short:'Embalamento',color:'#d18b46'},
    {id:'pagamento',label:'Aguardando pagamento',short:'Aguard. pagamento',color:'#c87569'},
    {id:'finalizado',label:'Finalizado',short:'Finalizado',color:'#36865b'},
    {id:'standby',label:'Stand-by',short:'Stand-by',color:'#89968e'}
  ];
  const coreStatusIds = new Set(DEFAULT_STATUSES.map(s=>s.id));
  const defaultStatusColors=['#73d8a2','#6cb6ff','#be93ff','#ffb866','#ff8a7a','#7ad9c5','#b5c47a','#a1b6aa'];
  let customStatuses = loadCustomStatuses();
  let coreStatusNames = {};
  let statusById = {};
  // Etapas usadas em pedidos mas ausentes das preferências: sem isto o pedido sumiria do quadro.
  let missingStatuses = [];
  const STATUSES = () => [...DEFAULT_STATUSES.map(s=>({...s,...(coreStatusNames[s.id]||{})})), ...customStatuses, ...missingStatuses.filter(m=>!customStatuses.some(c=>c.id===m.id))];
  refreshStatusMaps();
  // No local quote cache is shown as online data. Old v1 records remain
  // untouched until the user deliberately imports them.
  let quotes = [];
  let db = null, activeUser = null, realtimeChannel = null;
  let writing = false, refreshing = false, syncDebounce = null;
  let authMode = 'login', editingVersion = null, currentSessionUserId = null, recovering = false;

  let currentView = 'board';
  let editingId = null;
  let pendingImport = null;
  let calculatorFrameLoaded=false, pendingCalculatorSnapshot=null;
  let pendingConfirm = null;
  let toastTimer = null;
  let formSnapshot = '', pendingModules = null, productCatalog = [];
  let listSort = {key:'',dir:1}, listGroup = 'all', detailId = null, historyMonth = '';
  const $ = id => document.getElementById(id);
  const nowIso = () => new Date().toISOString();
  const todayYmd = () => {
    const n=new Date();
    return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}-${String(n.getDate()).padStart(2,'0')}`;
  };
  const html = v => String(v ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = n => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(n)||0);
  const compactDate = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('pt-BR',{day:'2-digit',month:'short'}).replace('.','') : 'Sem prazo';
  const fullDate = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('pt-BR') : '—';
  const validStatus = status => statusById[status] || /^custom_[a-z0-9_]{1,34}$/.test(String(status||'')) ? status : 'a_fazer';
  const safeNumber = v => Number.isFinite(Number(v)) ? Math.max(0,Number(v)) : 0;
  const safeQuantity = v => Math.max(1,Math.min(1e6,Math.round(safeNumber(v)||1)));
  const moneyRound = n => Math.round((Number(n)+Number.EPSILON)*100)/100;
  const totalOf = q => q.calculatorData?.totals && Number.isFinite(Number(q.calculatorData.totals.revenue)) ? moneyRound(Number(q.calculatorData.totals.revenue)) : moneyRound(safeQuantity(q.quantity)*safeNumber(q.unitPrice));
  const costOf = q => q.calculatorData?.totals && Number.isFinite(Number(q.calculatorData.totals.cost)) ? moneyRound(Number(q.calculatorData.totals.cost)) : moneyRound(safeQuantity(q.quantity)*safeNumber(q.unitCost));
  const netOf = q => moneyRound(totalOf(q)-costOf(q));
  const marginOf = q => totalOf(q)>0 ? netOf(q)/totalOf(q) : 0;
  const paidOf = q => q.paymentStatus==='pago' ? totalOf(q) : Math.min(totalOf(q),safeNumber(q.paidAmount));
  const marginText = q => new Intl.NumberFormat('pt-BR',{style:'percent',minimumFractionDigits:1,maximumFractionDigits:1}).format(marginOf(q));
  const COMMITTED = {has:id=>['aprovado','producao','embalagem','pagamento','finalizado'].includes(id)||(/^custom_/.test(id)&&statusById[id]?.approved!==false)};
  const dueOf = q => Math.max(0,moneyRound(totalOf(q)-paidOf(q)));
  const completedAt = q => (q.history||[]).filter(h=>h.to==='finalizado').at(-1)?.at||q.updatedAt;
  // Mês no fuso do aparelho: em UTC, um pedido finalizado à noite no último dia caía no mês seguinte.
  const localYmd = v => {const d=new Date(v);return Number.isNaN(d.getTime())?'':`${localMonth(v)}-${String(d.getDate()).padStart(2,'0')}`;};
  const localMonth = v => {const d=new Date(v);return Number.isNaN(d.getTime())?'':`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;};
  // Um pedido sai do quadro sozinho quando vira o mês em que foi finalizado. Nada muda no banco:
  // a separação é calculada pela data de finalização guardada no histórico do pedido.
  // A pessoa também pode guardar antes da virada: a marca `archived` fica na última entrada em Finalizado.
  const storedByHand = q => q.status==='finalizado'&&(q.history||[]).filter(h=>h.to==='finalizado').at(-1)?.archived===true;
  const isArchived = q => {if(q.status!=='finalizado')return false;if(storedByHand(q))return true;const month=localMonth(completedAt(q));return !!month&&month<todayYmd().slice(0,7);};
  const hasCompletionDate = q => (q.history||[]).some(h=>h.to==='finalizado'&&!h.estimated);
  const monthName = key => {const text=new Date(`${key}-15T12:00:00`).toLocaleDateString('pt-BR',{month:'long'});return text[0].toUpperCase()+text.slice(1);};
  const timestamp = v => (new Date(v).getTime()||0);
  const uid = () => (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2,11)}`;
  const normalize = x => String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  const isLate = q => q.dueDate && q.dueDate < todayYmd() && q.status!=='finalizado' && q.status!=='standby';
  const isSoon = q => {
    if (!q.dueDate || q.status==='finalizado' || q.status==='standby')return false;
    const days=Math.round((new Date(`${q.dueDate}T12:00:00`)-new Date(`${todayYmd()}T12:00:00`))/86400000);
    return days>=0 && days<=7;
  };
  const followupDue = q => q.followUpDate && q.followUpDate<=todayYmd() && q.status!=='finalizado' && q.status!=='standby';
  const byDate = (a,b) => {
    const pa={alta:0,media:1,baixa:2};
    return (pa[a.priority]??1)-(pa[b.priority]??1) || (a.dueDate||'9999').localeCompare(b.dueDate||'9999') || timestamp(b.createdAt)-timestamp(a.createdAt);
  };

  function loadQuotes(){
    try { const raw=JSON.parse(localStorage.getItem(STORAGE_KEY)||'[]'); return Array.isArray(raw)?raw.map(sanitizeQuote).filter(q=>q.client&&q.product):[]; }
    catch(e){ console.warn('Não foi possível ler os dados locais.',e);return []; }
  }
  function sanitizeQuote(q){
    const src=q&&typeof q==='object'?q:{};
    return {
      id:String(src.id||uid()).slice(0,100),code:String(src.code||'').slice(0,45),
      client:String(src.client||'').slice(0,100),phone:String(src.phone||'').slice(0,32),email:String(src.email||'').slice(0,130),
      product:String(src.product||'').slice(0,180),quantity:safeQuantity(src.quantity),unitPrice:moneyRound(safeNumber(src.unitPrice)),unitCost:moneyRound(safeNumber(src.unitCost)),
      status:validStatus(src.status),priority:['alta','media','baixa'].includes(src.priority)?src.priority:'media',
      dueDate:validDate(src.dueDate),followUpDate:validDate(src.followUpDate),
      paymentStatus:['nao_informado','pendente','parcial','pago'].includes(src.paymentStatus)?src.paymentStatus:'nao_informado',
      paidAmount:safeNumber(src.paidAmount),notes:String(src.notes||'').slice(0,1800),
      createdAt:src.createdAt && !Number.isNaN(Date.parse(src.createdAt))?src.createdAt:nowIso(),
      updatedAt:src.updatedAt && !Number.isNaN(Date.parse(src.updatedAt))?src.updatedAt:nowIso(),
      history:Array.isArray(src.history)?src.history.slice(-40).map(h=>({at:String(h.at||nowIso()),from:String(h.from||'').slice(0,40),to:validStatus(h.to),...(h.archived===true?{archived:true}:{}),...(h.estimated===true?{estimated:true}:{})})):[],
      calculatorData:src.calculatorData && typeof src.calculatorData==='object' && !Array.isArray(src.calculatorData) ? src.calculatorData : null
    };
  }

  function safeCustomStatus(value,index){
    if(!value || typeof value!=='object')return null;
    const id=String(value.id||'').toLowerCase().replace(/[^a-z0-9_]/g,'_').slice(0,40);
    const label=String(value.label||'').trim().slice(0,45);
    const color=/^#[0-9a-f]{6}$/i.test(String(value.color))?value.color:defaultStatusColors[index%defaultStatusColors.length];
    if(!id || coreStatusIds.has(id) || !label)return null;
    return {id,label,short:label.slice(0,20),color,approved:value.approved!==false};
  }
  function loadCustomStatuses(){
    try{
      const raw=JSON.parse(localStorage.getItem(STATUS_CONFIG_KEY)||'[]');
      return Array.isArray(raw)?raw.map(safeCustomStatus).filter(Boolean):[];
    }catch{return [];}
  }
  function refreshStatusMaps(){ statusById=Object.fromEntries(STATUSES().map(s=>[s.id,s])); }
  function populateStatusFilters(){
    if(!$('statusFilter')||!$('mobileStage')||!$('fStatus'))return;
    const last={list:$('statusFilter').value,mobile:$('mobileStage').value,form:$('fStatus').value};
    const list=STATUSES();
    const options=list.map(s=>`<option value="${html(s.id)}">${html(s.label)}</option>`).join('');
    $('statusFilter').innerHTML='<option value="all">Todas as etapas</option>'+options;
    $('mobileStage').innerHTML='<option value="all">Todas as etapas (deslizar)</option>'+options;
    $('fStatus').innerHTML=options;
    $('statusFilter').value=statusById[last.list]?last.list:'all';
    $('mobileStage').value=statusById[last.mobile]?last.mobile:'all';
    if(statusById[last.form])$('fStatus').value=last.form;
  }
  function restoreBoardSettings(user){
    const prefs=user?.user_metadata?.fef_board_columns_v16;
    if(!prefs || typeof prefs!=='object')return;
    if(Array.isArray(prefs.custom)) customStatuses=prefs.custom.slice(0,35).map(safeCustomStatus).filter(Boolean);
    if(prefs.names && typeof prefs.names==='object') {
      coreStatusNames={};
      DEFAULT_STATUSES.forEach(s=>{const spec=prefs.names[s.id],name=String(typeof spec==='object'?spec?.label||'':spec||'').trim();const color=typeof spec==='object'&&/^#[0-9a-f]{6}$/i.test(spec?.color)?spec.color:s.color;if(name)coreStatusNames[s.id]={label:name.slice(0,45),short:name.slice(0,20),color};});
    }
    refreshStatusMaps();populateStatusFilters();
  }
  async function saveBoardSettings(nextCustom,nextNames){
    if(!activeUser||!db)throw new Error('Entre na sua conta para configurar colunas.');
    const payload={custom:nextCustom,names:Object.fromEntries(Object.entries(nextNames).map(([key,val])=>[key,{label:val.label,color:val.color||DEFAULT_STATUSES.find(s=>s.id===key)?.color}]))};
    const {data,error}=await db.auth.updateUser({data:{fef_board_columns_v16:payload}});
    if(error)throw error;
    if(data?.user)activeUser=data.user;
    customStatuses=nextCustom;
    coreStatusNames=nextNames;
    localStorage.setItem(STATUS_CONFIG_KEY,JSON.stringify(customStatuses));
    refreshStatusMaps();populateStatusFilters();
    render();renderColumnsManager();
  }
  function openColumnsManager(){
    if(!activeUser)return;
    resetColumnForm();
    renderColumnsManager();
    $('columnsError').textContent='';
    openOverlay('columnsOverlay');
  }
  function resetColumnForm(){
    if(!$('columnForm'))return;
    $('columnForm').reset();
    $('columnEditId').value='';
    $('columnFormTitle').textContent='Criar nova coluna';
    $('columnSave').textContent='+ Adicionar coluna';
    $('columnCancelEdit').hidden=true;
    $('columnColor').value='#73d8a2';
    $('columnApproved').checked=true;$('columnApprovedWrap').hidden=false;
  }
  function renderColumnsManager(){
    if(!$('columnRows'))return;
    $('columnRows').innerHTML=STATUSES().map(s=>{
      const standard=coreStatusIds.has(s.id);
      const count=quotes.filter(q=>q.status===s.id).length;
      return `<article class="manager-row" data-column-id="${html(s.id)}"><span class="manager-swatch" style="--swatch:${html(s.color)}"></span><div class="manager-row-info"><b>${html(s.label)}</b><small>${count} pedido(s), ${standard?'padrão':'criada por você'}</small></div><div class="manager-row-actions"><button type="button" class="mini-action" data-column-action="edit" data-id="${html(s.id)}" aria-label="Editar ${html(s.label)}">Editar</button>${standard?'':`<button type="button" class="mini-action danger" data-column-action="delete" data-id="${html(s.id)}" aria-label="Excluir ${html(s.label)}">Excluir</button>`}</div></article>`;
    }).join('');
  }
  function beginColumnEdit(id){
    const stage=statusById[id];if(!stage)return;
    $('columnEditId').value=id;
    $('columnName').value=stage.label;
    $('columnColor').value=stage.color;
    $('columnApproved').checked=stage.approved!==false;$('columnApprovedWrap').hidden=coreStatusIds.has(id);
    $('columnFormTitle').textContent='Editar coluna';
    $('columnSave').textContent='Salvar alterações';
    $('columnCancelEdit').hidden=false;
    $('columnsError').textContent='';
    $('columnName').focus();
  }
  async function saveColumnForm(event){
    event.preventDefault();
    const label=$('columnName').value.trim().slice(0,45),id=$('columnEditId').value,color=$('columnColor').value;
    const error=$('columnsError');error.textContent='';
    if(!label){error.textContent='Informe o nome da coluna.';return;}
    if(STATUSES().some(s=>s.id!==id&&normalize(s.label)===normalize(label))){error.textContent='Já existe uma coluna com esse nome.';return;}
    let nextCustom=customStatuses.map(s=>({...s}));
    let nextNames={...coreStatusNames};
    if(id){
      if(coreStatusIds.has(id))nextNames[id]={label,short:label.slice(0,20),color};
      else nextCustom=nextCustom.map(s=>s.id===id?{...s,label,short:label.slice(0,20),color,approved:$('columnApproved').checked}:s);
    }else{
      if(nextCustom.length>=35){error.textContent='Limite de 35 colunas personalizadas.';return;}
      let slug=normalize(label).replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,25)||'etapa';
      let newId=`custom_${slug}`,index=2;
      while(statusById[newId])newId=`custom_${slug.slice(0,22)}_${index++}`;
      nextCustom.push({id:newId,label,short:label.slice(0,20),color,approved:$('columnApproved').checked});
    }
    $('columnSave').disabled=true;
    try{
      await saveBoardSettings(nextCustom,nextNames);
      resetColumnForm();toast(id?'Coluna atualizada.':'Coluna criada e sincronizada.');
    }catch(e){error.textContent='Não foi possível salvar: '+(e?.message||'erro de conexão');}
    finally{$('columnSave').disabled=false;}
  }
  function deleteCustomColumn(id){
    if(coreStatusIds.has(id))return;
    const stage=statusById[id];if(!stage)return;
    const affected=quotes.filter(q=>q.status===id);
    const msg=affected.length?`A coluna “${stage.label}” tem ${affected.length} pedido(s). Eles serão transferidos para “Orçamentos a fazer” antes da exclusão. Nenhum pedido será apagado.`:`A coluna “${stage.label}” será excluída. Nenhum pedido será apagado.`;
    askConfirm('Excluir coluna?',msg,async()=>{
      $('columnsError').textContent='';
      try{
        // Só exclui a coluna depois de mover os pedidos confirmados na nuvem.
        if(affected.length){
          const ok=await withWrite(async()=>{
            for(const quote of affected){
              const history=[...(quote.history||[]),{at:nowIso(),from:id,to:'a_fazer'}].slice(-40);
              await writeQuote(sanitizeQuote({...quote,status:'a_fazer',history}),quote.updatedAt);
            }
          });
          if(!ok){renderColumnsManager();throw new Error('Alguns pedidos não foram movidos. Confira os dados e tente novamente.');}
        }
        await saveBoardSettings(customStatuses.filter(s=>s.id!==id),{...coreStatusNames});
        if($('columnEditId').value===id)resetColumnForm();
        toast('Coluna removida; os pedidos foram preservados.');
      }catch(e){$('columnsError').textContent=e?.message||'Não foi possível concluir a exclusão.';}
    },'Excluir coluna');
  }
  function validDate(v){return typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T12:00:00`).getTime())?v:'';}
  function syncLabel(value, error=false){
    $('saveStatus').textContent=value;
    $('syncPill').textContent=value.replace('✓ Sincronizado na nuvem','Salvo na nuvem');
    $('syncPill').classList.toggle('sync-error',error);
  }
  function dbError(error){
    const message = String(error?.message || 'Falha desconhecida');
    if(/Failed to fetch|network|offline|NetworkError/i.test(message))return 'Sem conexão com a internet. Confira sua rede e tente novamente.';
    if(error?.code==='23505')return 'Este código de orçamento já existe. Atualize a página e tente novamente.';
    if(error?.code==='42P01'||error?.code==='PGRST205')return 'A tabela do banco ainda não existe. Execute o arquivo BANCO-DE-DADOS.sql no Supabase.';
    if((error?.code==='42703'||error?.code==='PGRST204') && /calculator_data/.test(message))return 'Execute CORRIGIR-CALCULADORA-LOGIN.sql no SQL Editor do Supabase para habilitar o salvamento da calculadora.';
    if(error?.code==='42703'||error?.code==='PGRST204'||/unit_cost/.test(message))return 'Falta atualizar o banco: execute ATUALIZAR-BANCO-V3.sql no SQL Editor do Supabase.';
    if(error?.code==='23514'&&/status/.test(message))return 'Para usar colunas criadas por você, execute uma vez ATIVAR-COLUNAS-PERSONALIZADAS-v16.sql no SQL Editor do Supabase. O pedido não foi alterado.';
    if(error?.code==='42501')return 'Acesso negado pelo banco. Confira o SQL e as permissões de segurança (RLS).';
    return message;
  }
  function isUuid(v){return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);}
  function fromRow(r){return sanitizeQuote({
    id:r.id,code:r.code,client:r.client,phone:r.phone,email:r.email,product:r.product,
    quantity:r.quantity,unitPrice:r.unit_price,unitCost:r.unit_cost,status:r.status,priority:r.priority,
    dueDate:r.due_date,followUpDate:r.follow_up_date,paymentStatus:r.payment_status,
    paidAmount:r.paid_amount,notes:r.notes,history:r.history,
    createdAt:r.created_at,updatedAt:r.updated_at,calculatorData:r.calculator_data
  });}
  function toRow(q, includeCreated=false){
    // Pedidos com vários itens guardam um preço médio. Se ele foi arredondado para baixo, o banco
    // recusava o pagamento total por diferença de centavos.
    if(q.calculatorData?.totals&&q.paidAmount>q.unitPrice*q.quantity)q={...q,unitPrice:Math.ceil(q.paidAmount/q.quantity*100-1e-8)/100};
    const row={id:isUuid(q.id)?q.id:uid(),owner_id:activeUser.id,
      code:q.code,client:q.client,phone:q.phone,email:q.email,product:q.product,
      quantity:q.quantity,unit_price:q.unitPrice,unit_cost:q.unitCost,status:q.status,priority:q.priority,
      due_date:q.dueDate||null,follow_up_date:q.followUpDate||null,
      payment_status:q.paymentStatus,paid_amount:q.paidAmount,notes:q.notes,
      history:(q.history||[]).slice(-40),calculator_data:q.calculatorData||null};
    if(includeCreated && q.createdAt)row.created_at=q.createdAt;
    return row;
  }
  async function refreshQuotes(showStatus=false){
    if(!db || !activeUser || writing)return;
    if(refreshing){if(showStatus)scheduleRefresh();return;}
    const forUser=activeUser.id;
    refreshing=true;
    if(showStatus)syncLabel('Sincronizando...');
    try{
      const records=[];let start=0;
      while(true){
        const {data,error}=await db.from('quotes').select('*').eq('owner_id',forUser)
          .order('created_at',{ascending:false}).order('id',{ascending:true}).range(start,start+499);
        if(error)throw error;
        records.push(...data);
        if(data.length<500)break;
        start+=500;
      }
      if(activeUser?.id!==forUser)return;
      quotes=records.map(fromRow);
      const absent=[...new Set(quotes.map(q=>q.status))].filter(id=>!coreStatusIds.has(id)&&!customStatuses.some(s=>s.id===id));
      if(absent.join()!==missingStatuses.map(s=>s.id).join()){
        missingStatuses=absent.map((id,i)=>{const label=id.replace(/^custom_/,'').replace(/_/g,' ');return {id,label:label[0].toUpperCase()+label.slice(1),short:label.slice(0,20),color:defaultStatusColors[i%defaultStatusColors.length],approved:true};});
        refreshStatusMaps();populateStatusFilters();
      }
      render();syncLabel('✓ Sincronizado na nuvem');
      window.dispatchEvent(new CustomEvent('feito:quotes-updated'));
      updateLegacyBanner();
    }catch(error){syncLabel('⚠ Falha na sincronização',true);if(showStatus)toast(dbError(error),true);console.error(error);}
    finally{refreshing=false;}
  }
  function scheduleRefresh(){
    if(!activeUser)return;
    clearTimeout(syncDebounce);
    syncDebounce=setTimeout(()=>refreshQuotes(),450);
  }
  async function writeQuote(q, expectedAt=null){
    const row=toRow(q, expectedAt===null);
    if(expectedAt){
      const {id,owner_id,...changes}=row;
      const {data,error}=await db.from('quotes').update(changes)
        .eq('id',id).eq('owner_id',owner_id).eq('updated_at',expectedAt).select('*').maybeSingle();
      if(error)throw error;
      if(!data)throw new Error('Este orçamento mudou em outro aparelho. Atualize e revise os dados antes de salvar.');
      return fromRow(data);
    }
    const {data,error}=await db.from('quotes').insert(row).select('*').single();
    if(error)throw error;
    return fromRow(data);
  }
  async function withWrite(work){
    if(writing || !activeUser){toast('Aguarde a operação atual ou faça login.',true);return false;}
    writing=true;syncLabel('Salvando na nuvem...');
    let success=false;
    try{await work();success=true;}
    catch(error){toast(dbError(error),true);console.error(error);}
    finally{
      writing=false;await refreshQuotes(success);
      if(!success)syncLabel('⚠ Alteração não salva',true);
    }
    return success;
  }
  function nextCode(){
    const year=new Date().getFullYear();
    const prefix=`FF-${year}-`;
    let max=0;
    quotes.forEach(q=>{if(q.code.startsWith(prefix)){const value=parseInt(q.code.slice(prefix.length),10);if(Number.isFinite(value))max=Math.max(max,value);}});
    return `${prefix}${String(max+1).padStart(3,'0')}`;
  }
  function toast(message,isError=false,action=null){
    const el=$('toast');el.textContent=message;el.classList.toggle('error',isError);el.classList.toggle('has-action',!!action);
    if(action){
      const button=document.createElement('button');button.type='button';button.textContent=action.label;
      button.addEventListener('click',()=>{el.classList.remove('show','has-action');action.run();});
      el.append(button);
    }
    el.classList.add('show');
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show','has-action'),action?8000:isError?7000:4300);
  }
  const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  function renderStats(){
    const open=quotes.filter(q=>!['finalizado','standby'].includes(q.status));
    const toDo=quotes.filter(q=>q.status==='a_fazer');
    const owing=quotes.filter(q=>COMMITTED.has(q.status)&&dueOf(q)>0);
    const month=todayYmd().slice(0,7);
    const finished=quotes.filter(q=>q.status==='finalizado');
    const thisMonth=finished.filter(q=>localMonth(completedAt(q))===month);
    const data=[
      {label:'Orçamentos a fazer',value:String(toDo.length),detail:'esperando preço',stage:'a_fazer'},
      {label:'Pedidos em aberto',value:String(open.length),detail:'do orçamento à entrega',stage:'all'},
      {label:'A receber',value:money(owing.reduce((n,q)=>n+dueOf(q),0)),detail:`em ${owing.length} pedido(s)`,isMoney:true,group:'owing'},
      {label:'Finalizados neste mês',value:money(thisMonth.reduce((n,q)=>n+totalOf(q),0)),detail:`${thisMonth.length} pedido(s)`,isMoney:true,stage:'finalizado',group:'done',month}
    ];
    $('stats').innerHTML=data.map(s=>`<button type="button" class="stat-card" data-stat-stage="${s.stage||'all'}" data-stat-deadline="${s.deadline||'all'}" data-stat-month="${s.month||''}" data-stat-group="${s.group||'all'}" title="Ver na lista"><span class="stat-top"><span class="stat-title">${s.label}</span></span><span class="stat-value ${s.isMoney?'money':''}">${s.value}</span><span class="stat-detail">${html(s.detail)}</span></button>`).join('');
    renderAttention();
  }
  function renderAttention(){
    const active=$('deadlineFilter').value;
    const groups=[
      ['late','atrasado(s)',quotes.filter(isLate).length,'danger'],
      ['soon','com entrega em 7 dias',quotes.filter(isSoon).length,'warn'],
      ['followup','cliente(s) para retornar',quotes.filter(followupDue).length,'info']
    ].filter(g=>g[2]>0||g[0]===active);
    $('attention').innerHTML=groups.map(([id,label,count,tone])=>`<button type="button" class="attention-chip ${tone}" data-deadline="${id}" aria-pressed="${active===id}"><b>${count}</b> ${label}</button>`).join('');
  }
  function filteredQuotes(){
    const text=normalize($('searchInput').value);
    const priority=$('priorityFilter').value;
    const deadline=$('deadlineFilter').value;
    const stage=currentView==='list'?$('statusFilter').value:'all';
    const completionMonth=stage==='finalizado'?$('completionMonthFilter').value:'';
    return quotes.filter(q=>{
      if(text && !normalize([q.code,q.client,q.phone,q.email,q.product,q.notes].join(' ')).includes(text))return false;
      if(priority!=='all' && q.priority!==priority)return false;
      if(deadline==='late'&&!isLate(q))return false;
      if(deadline==='soon'&&!isSoon(q))return false;
      if(deadline==='followup'&&!followupDue(q))return false;
      if(deadline==='owing'&&!(COMMITTED.has(q.status)&&dueOf(q)>0))return false;
      if(stage!=='all'&&q.status!==stage)return false;
      // Meses fechados ficam no Histórico. Saldo em aberto continua aparecendo em "A receber".
      if(!completionMonth&&deadline!=='owing'&&!(currentView==='list'&&listGroup==='owing')&&isArchived(q))return false;
      if(currentView==='list'&&listGroup!=='all'&&!LIST_GROUPS[listGroup][1](q))return false;
      if(completionMonth){
        const done=new Date((q.history||[]).filter(h=>h.to==='finalizado').at(-1)?.at||q.updatedAt);
        if(`${done.getFullYear()}-${String(done.getMonth()+1).padStart(2,'0')}`!==completionMonth)return false;
      }
      return true;
    }).sort(byDate);
  }
  function nextStage(q){
    if(q.status==='embalagem'&&totalOf(q)>0&&dueOf(q)===0)return 'finalizado';
    return {a_fazer:'enviado',enviado:'aprovado',aprovado:'producao',producao:'embalagem',embalagem:'pagamento',pagamento:'finalizado'}[q.status]||'';
  }
  function paymentInfo(q){
    const total=totalOf(q),paid=paidOf(q),due=dueOf(q);
    if(!total)return {tone:'none',label:'Sem preço definido',total,paid,due,percent:0};
    if(due===0)return {tone:'paid',label:'Pago',total,paid,due,percent:100};
    if(paid>0)return {tone:'partial',label:'Pago em parte',total,paid,due,percent:Math.max(1,Math.min(99,Math.round(100*paid/total)))};
    return {tone:'open',label:'Não pago',total,paid,due,percent:0};
  }
  function dueLabel(q){
    if(!q.dueDate)return '';
    if(isLate(q))return `Atrasado, era ${compactDate(q.dueDate)}`;
    return q.dueDate===todayYmd()?'Entrega hoje':`Entrega ${compactDate(q.dueDate)}`;
  }
  function quoteCard(q){
    const pay=paymentInfo(q),next=nextStage(q),due=dueLabel(q);
    const paidLine=!COMMITTED.has(q.status)&&pay.tone==='open'?'':pay.tone==='partial'?`<span class="pay partial">Falta ${money(pay.due)}</span>`:pay.tone==='none'?'':`<span class="pay ${pay.tone}">${pay.label}</span>`;
    return `<article class="quote-card" draggable="true" tabindex="0" role="button" data-id="${html(q.id)}" aria-label="Abrir pedido de ${html(q.client)}"><h3 class="card-client">${html(q.client)}${q.priority==='alta'?'<span class="urgent">Urgente</span>':''}</h3><p class="card-product">${q.quantity>1?`${q.quantity} × `:''}${html(q.product)}</p><div class="card-money"><strong>${pay.total?money(pay.total):'A orçar'}</strong>${paidLine}</div>${due||followupDue(q)?`<div class="card-footer">${due?`<span class="card-due ${isLate(q)?'late':isSoon(q)?'soon':''}">${html(due)}</span>`:''}${followupDue(q)?'<span class="followup-bubble">Retornar contato</span>':''}</div>`:''}${next?`<button type="button" class="card-advance" data-advance="${html(q.id)}">Mover para ${html(statusById[next].short.toLowerCase())} ${icon('next')}</button>`:''}</article>`;
  }
  function renderBoard(){
    const matches=filteredQuotes();
    const narrow=window.matchMedia('(max-width:560px)').matches;
    const archivedCount=quotes.filter(isArchived).length;
    const stage=narrow?$('mobileStage').value:'all';
    $('boardView').classList.toggle('board-one-stage',narrow&&stage!=='all');
    $('boardView').innerHTML=STATUSES().filter(s=>stage==='all'||s.id===stage).map(s=>{
      const items=matches.filter(q=>q.status===s.id);
      const sum=items.reduce((n,q)=>n+totalOf(q),0);
      const isEmpty=items.length===0;
      return `<section class="board-column" data-status="${html(s.id)}" style="--status:${html(s.color)}" aria-label="${html(s.label)}"><div class="column-top"><div class="column-heading"><span class="status-dot"></span>${html(s.label)}<span class="column-count">${items.length}</span></div><div class="column-actions"><div class="column-total">${money(sum)}</div><button class="new-in-column" data-add-status="${s.id}" type="button">+ Adicionar pedido</button></div></div><div class="cards">${items.map(quoteCard).join('')}${isEmpty?'<div class="empty-column">Nenhum pedido nesta etapa</div>':''}${s.id==='finalizado'&&archivedCount?`<button type="button" class="column-history" data-open-history>${archivedCount} no Histórico mensal</button>`:''}</div></section>`;
    }).join('');
    const ready=quotes.filter(q=>q.status==='finalizado'&&!isArchived(q)).length;
    $('storeFinished').hidden=!ready;$('storeFinished').textContent=`Exportar finalizados (${ready})`;
    renderMonthNotice();syncBoardScroll();
  }
  // Barra de rolagem acima das colunas, sempre à vista, ligada à rolagem do quadro.
  function syncBoardScroll(){
    const board=$('boardView'),bar=$('boardScroll'),width=board.scrollWidth;
    bar.hidden=board.hidden||width<=board.clientWidth+1;
    bar.firstElementChild.style.width=`${width}px`;
    if(!bar.hidden)bar.scrollLeft=board.scrollLeft;
  }
  const noticeKey=()=>`fef_month_notice_user_${activeUser?.id||''}`;
  function renderMonthNotice(){
    const d=new Date();d.setDate(1);d.setMonth(d.getMonth()-1);
    const month=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const closed=quotes.filter(q=>q.status==='finalizado'&&localMonth(completedAt(q))===month);
    const box=$('monthNotice');
    box.hidden=!closed.length||localStorage.getItem(noticeKey())===month;
    if(box.hidden)return;
    box.dataset.month=month;
    box.innerHTML=`<p><b>${monthName(month)} fechou com ${money(closed.reduce((n,q)=>n+totalOf(q),0))} em ${closed.length} pedido(s).</b> Eles saíram do quadro e continuam salvos no Histórico mensal.</p><div><button type="button" class="button primary" data-notice="export">Baixar Excel</button><button type="button" class="button secondary" data-notice="open">Ver ${monthName(month).toLowerCase()}</button><button type="button" class="button quiet" data-notice="close">Dispensar</button></div>`;
  }
  const historySum=items=>({total:items.reduce((n,q)=>n+totalOf(q),0),paid:items.reduce((n,q)=>n+paidOf(q),0),due:items.reduce((n,q)=>n+dueOf(q),0),net:items.reduce((n,q)=>n+netOf(q),0)});
  const historyItems=month=>quotes.filter(q=>q.status==='finalizado'&&(!month||localMonth(completedAt(q))===month)).sort((a,b)=>timestamp(completedAt(b))-timestamp(completedAt(a)));
  function historyTable(items){
    const s=historySum(items);
    return `<div class="list-view"><table class="data-table"><thead><tr><th>Cliente e pedido</th><th>Finalizado em</th><th class="num">Total</th><th class="num">Pago</th><th class="num">Falta</th></tr></thead><tbody>${items.map(q=>`<tr data-id="${html(q.id)}" tabindex="0"><td class="c-client"><div class="table-client">${html(q.client)}</div><div class="table-product">${q.quantity>1?`${q.quantity} × `:''}${html(q.product)}</div></td><td class="c-done">${new Date(completedAt(q)).toLocaleDateString('pt-BR')}${hasCompletionDate(q)?'':' <span class="pay partial">Conferir data</span>'}</td><td class="num" data-label="Total">${money(totalOf(q))}</td><td class="num" data-label="Pago">${money(paidOf(q))}</td><td class="num" data-label="Falta">${dueOf(q)>0?`<b>${money(dueOf(q))}</b>`:totalOf(q)?'<span class="pay paid">Pago</span>':'—'}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="2">${items.length} pedido(s)</td><td class="num" data-label="Total">${money(s.total)}</td><td class="num" data-label="Pago">${money(s.paid)}</td><td class="num" data-label="Falta">${money(s.due)}</td></tr></tfoot></table></div>`;
  }
  function renderHistory(){
    const text=normalize($('searchInput').value),all=historyItems(),current=todayYmd().slice(0,7);
    const undated=list=>{const n=list.filter(q=>!hasCompletionDate(q)).length;return n?`<p class="history-note">${n} pedido(s) sem data de finalização registrada. Usei a data da última alteração. Abra o pedido para corrigir.</p>`:'';};
    if(text){
      const found=all.filter(q=>normalize([q.code,q.client,q.phone,q.email,q.product,q.notes].join(' ')).includes(text));
      $('historyView').innerHTML=`<h2 class="history-title">Resultado em todos os meses</h2>${found.length?historyTable(found):'<div class="empty-list"><b>Nenhum pedido finalizado com essa busca.</b></div>'}`;
      return;
    }
    if(historyMonth){
      const items=historyItems(historyMonth),s=historySum(items);
      const tile=(label,value)=>`<div class="stat-card"><span class="stat-title">${label}</span><span class="stat-value money">${value}</span></div>`;
      $('historyView').innerHTML=`<button type="button" class="button quiet history-back" data-history-back>Voltar para todos os meses</button><div class="history-head"><h2 class="history-title">${monthName(historyMonth)} de ${historyMonth.slice(0,4)}${historyMonth===current?' <span class="pay partial">Mês em andamento</span>':''}</h2>${items.length?'<button type="button" class="button primary" data-history-export>Baixar mês em Excel</button>':''}</div><div class="stats history-stats">${tile('Faturamento',money(s.total))}${tile('Recebido',money(s.paid))}${tile('Falta receber',money(s.due))}${tile('Lucro estimado',money(s.net))}</div>${undated(items)}${items.length?historyTable(items):'<div class="empty-list"><b>Nenhum pedido finalizado neste mês.</b></div>'}`;
      return;
    }
    if(!all.length){$('historyView').innerHTML='<div class="empty-list"><b>Nenhum pedido finalizado ainda.</b><p>Quando um pedido chegar à etapa Finalizado, ele entra aqui no mês certo.</p></div>';return;}
    const months=new Map();all.forEach(q=>{const key=localMonth(completedAt(q));months.set(key,[...(months.get(key)||[]),q]);});
    const years=[...new Set([...months.keys()].map(m=>m.slice(0,4)))].sort().reverse();
    $('historyView').innerHTML=undated(all)+years.map(year=>{
      const keys=[...months.keys()].filter(m=>m.startsWith(year)).sort().reverse(),t=historySum(keys.flatMap(k=>months.get(k)));
      return `<section class="history-year"><h2 class="history-title">${year}</h2><div class="list-view"><table class="data-table"><thead><tr><th>Mês</th><th class="num">Pedidos</th><th class="num">Faturamento</th><th class="num">Recebido</th><th class="num">Falta</th></tr></thead><tbody>${keys.map(key=>{const items=months.get(key),s=historySum(items);return `<tr data-month="${key}" tabindex="0"><td class="c-client"><div class="table-client">${monthName(key)}${key===current?' <span class="pay partial">Em andamento</span>':''}</div></td><td class="num" data-label="Pedidos">${items.length}</td><td class="num" data-label="Faturamento"><b>${money(s.total)}</b></td><td class="num" data-label="Recebido">${money(s.paid)}</td><td class="num" data-label="Falta">${s.due>0?money(s.due):'<span class="pay paid">Pago</span>'}</td></tr>`;}).join('')}</tbody><tfoot><tr><td>Total de ${year}</td><td class="num" data-label="Pedidos">${keys.reduce((n,k)=>n+months.get(k).length,0)}</td><td class="num" data-label="Faturamento">${money(t.total)}</td><td class="num" data-label="Recebido">${money(t.paid)}</td><td class="num" data-label="Falta">${money(t.due)}</td></tr></tfoot></table></div></section>`;
    }).join('');
  }
  // Baixa o Excel e só depois tira os finalizados do quadro. Se o arquivo falhar, nada muda.
  function storeFinished(){
    const items=historyItems().filter(q=>!isArchived(q));if(!items.length)return;
    const owing=items.filter(q=>dueOf(q)>0).length;
    askConfirm('Exportar finalizados?',`Vou baixar um Excel com ${items.length} pedido(s) finalizado(s) e tirar do quadro. Eles continuam salvos no Histórico mensal, no mês em que foram finalizados.${owing?` ${owing} ainda têm saldo e seguem na aba A receber.`:''}`,async()=>{
      if(!await exportExcel(items,`finalizados-${todayYmd()}`))return;
      const before=new Map(items.map(q=>[q.id,q.history||[]]));
      const done=await rewriteHistories(items.map(q=>{
        const history=(q.history||[]).map(h=>({...h})),last=history.map(h=>h.to).lastIndexOf('finalizado');
        if(last>=0)history[last].archived=true;else history.push({at:completedAt(q),from:'',to:'finalizado',archived:true,estimated:true});
        return [q.id,history.slice(-40)];
      }));
      if(done)toast(`${items.length} pedido(s) no Histórico mensal.`,false,{label:'Desfazer',run:async()=>{if(await rewriteHistories([...before]))toast('Pedidos de volta no quadro.');}});
    },'Exportar e tirar do quadro',true);
  }
  function rewriteHistories(changes){
    return withWrite(async()=>{
      for(const [id,history] of changes){const q=quotes.find(v=>v.id===id);if(q&&q.status==='finalizado')await writeQuote(sanitizeQuote({...q,history}),q.updatedAt);}
    });
  }
  async function returnToBoard(){
    const q=quotes.find(v=>v.id===detailId);if(!q)return;
    if(await rewriteHistories([[q.id,(q.history||[]).map(({archived,...h})=>h)]]))toast(`${q.client} voltou para o quadro.`);
    renderDetail();
  }
  function openHistory(month=''){historyMonth=month;switchView('history');window.scrollTo({top:0});}
  async function saveCompletionDate(value){
    const q=quotes.find(v=>v.id===detailId);
    if(!q||q.status!=='finalizado'||!validDate(value)||value<'2000-01-01')return;
    if(value>todayYmd()){toast('A data de finalização não pode ser no futuro.',true);renderDetail();return;}
    const history=(q.history||[]).map(h=>({...h})),last=history.map(h=>h.to).lastIndexOf('finalizado'),at=new Date(`${value}T12:00:00`).toISOString();
    if(last>=0){history[last].at=at;delete history[last].estimated;}else history.push({at,from:'',to:'finalizado'});
    if(await withWrite(()=>writeQuote(sanitizeQuote({...q,history:history.slice(-40)}),q.updatedAt)))toast(`Pedido registrado em ${monthName(value.slice(0,7)).toLowerCase()} de ${value.slice(0,4)}.`);
    renderDetail();
  }
  const LIST_GROUPS={
    all:['Todos',()=>true],
    quote:['Em orçamento',q=>['a_fazer','enviado'].includes(q.status)||(/^custom_/.test(q.status)&&!COMMITTED.has(q.status))],
    work:['Em produção',q=>['aprovado','producao','embalagem'].includes(q.status)||(/^custom_/.test(q.status)&&COMMITTED.has(q.status))],
    owing:['A receber',q=>COMMITTED.has(q.status)&&dueOf(q)>0],
    done:['Finalizados',q=>q.status==='finalizado'],
    paused:['Stand-by',q=>q.status==='standby']
  };
  const LIST_COLUMNS=[
    ['client','Cliente e pedido',q=>normalize(q.client)],['status','Etapa',q=>STATUSES().findIndex(s=>s.id===q.status)],
    ['due','Entrega',q=>q.dueDate||'9999'],['total','Total',totalOf],['paid','Pago',paidOf],['owing','Falta',dueOf]
  ];
  function sortedList(items){
    const column=LIST_COLUMNS.find(c=>c[0]===listSort.key);
    if(!column)return items;
    return items.slice().sort((a,b)=>{const x=column[2](a),y=column[2](b);return (x<y?-1:x>y?1:0)*listSort.dir;});
  }
  function renderList(){
    $('listTabs').innerHTML=Object.entries(LIST_GROUPS).map(([id,[label,test]])=>`<button type="button" role="tab" data-group="${id}" aria-selected="${id===listGroup}">${label} <span>${quotes.filter(q=>test(q)&&(id==='owing'||!isArchived(q))).length}</span></button>`).join('');
    const search=normalize($('searchInput').value);
    const past=['all','done'].includes(listGroup)&&!$('completionMonthFilter').value?quotes.filter(q=>isArchived(q)&&(!search||normalize([q.code,q.client,q.phone,q.email,q.product,q.notes].join(' ')).includes(search))).length:0;
    const pastLink=past?`<button type="button" class="list-history" data-open-history>${search?`${past} resultado(s) no Histórico mensal. Ver`:`${past} pedido(s) finalizado(s) no Histórico mensal. Ver`}</button>`:'';
    const items=sortedList(filteredQuotes());
    if(!items.length){
      $('listView').innerHTML=`<div class="empty-list"><b>Nenhum pedido aqui.</b><p>${quotes.length?'Escolha outro grupo ou limpe a busca e os filtros.':'Cadastre seu primeiro pedido para começar.'}</p><button class="button primary" id="emptyNew" type="button">Novo orçamento</button></div>${pastLink}`;
      return;
    }
    const sum=fn=>items.reduce((n,q)=>n+fn(q),0);
    const head=LIST_COLUMNS.map(([key,label],i)=>`<th class="${i>2?'num':''}" aria-sort="${listSort.key===key?(listSort.dir>0?'ascending':'descending'):'none'}"><button type="button" data-sort="${key}">${label}<span aria-hidden="true">${listSort.key===key?(listSort.dir>0?' ↑':' ↓'):''}</span></button></th>`).join('');
    const body=items.map(q=>{
      const s=statusById[q.status],pay=paymentInfo(q);
      return `<tr data-id="${html(q.id)}" tabindex="0"><td class="c-client"><div class="table-client">${html(q.client)}${q.priority==='alta'?'<span class="urgent">Urgente</span>':''}</div><div class="table-product">${q.quantity>1?`${q.quantity} × `:''}${html(q.product)}</div></td><td class="c-status"><span class="status-pill" style="--status:${s.color}">${s.short}</span></td><td class="c-due ${isLate(q)?'late':isSoon(q)?'soon':''}">${q.dueDate?compactDate(q.dueDate):'—'}</td><td class="num" data-label="Total">${pay.total?money(pay.total):'A orçar'}</td><td class="num" data-label="Pago">${pay.paid?money(pay.paid):'—'}</td><td class="num" data-label="Falta">${pay.tone==='paid'?'<span class="pay paid">Pago</span>':pay.total?`<b>${money(pay.due)}</b>`:'—'}</td></tr>`;
    }).join('');
    $('listView').innerHTML=`<table class="data-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="3">${items.length} pedido(s)</td><td class="num" data-label="Total">${money(sum(totalOf))}</td><td class="num" data-label="Pago">${money(sum(paidOf))}</td><td class="num" data-label="Falta">${money(sum(dueOf))}</td></tr></tfoot></table>${pastLink}`;
  }
  function paymentText(status){return {nao_informado:'Não informado',pendente:'Pendente',parcial:'Sinal / parcial',pago:'Pago'}[status]||'Não informado';}
  function renderReports(){
    const total=quotes.length||1;
    const statusRows=STATUSES().map(s=>{
      const group=quotes.filter(q=>q.status===s.id);
      return `<div class="report-row" style="--status:${s.color}"><div class="report-row-header"><span><span class="status-dot" style="display:inline-block;margin-right:7px"></span>${html(s.label)}</span><span>${group.length} · ${money(group.reduce((n,q)=>n+totalOf(q),0))}</span></div><div class="bar-back"><div class="bar-front" style="width:${100*group.length/total}%"></div></div></div>`;
    }).join('');
    const open=quotes.filter(q=>!['finalizado','standby'].includes(q.status));
    const pipeline=open.reduce((s,q)=>s+totalOf(q),0);
    const late=open.filter(isLate).length;
    const pending=open.filter(followupDue).length;
    const received=quotes.reduce((sum,q)=>sum+paidOf(q),0);
    const gross=quotes.reduce((s,q)=>s+totalOf(q),0);
    const production=quotes.reduce((s,q)=>s+costOf(q),0);
    const net=quotes.reduce((s,q)=>s+netOf(q),0);
    const finalized=quotes.filter(q=>q.status==='finalizado');
    const finalizedValue=finalized.reduce((s,q)=>s+totalOf(q),0);
    const finalizedCost=finalized.reduce((s,q)=>s+costOf(q),0);
    const margin=gross>0?100*net/gross:0;
    const closePercent=100*finalized.length/total;
    const months=Array.from({length:6},(_,i)=>{
      const d=new Date();d.setDate(1);d.setMonth(d.getMonth()+i-5);
      const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
      return {key,label:d.toLocaleDateString('pt-BR',{month:'short'}).replace('.',''),value:0,net:0,count:0};
    });
    finalized.forEach(q=>{
      const m=months.find(x=>x.key===localMonth(completedAt(q)));
      if(m){m.value+=totalOf(q);m.net+=netOf(q);m.count++;}
    });
    const maxMonth=Math.max(1,...months.map(x=>x.value));
    const monthsHtml=months.map(m=>`<div class="report-month"><span class="report-month-number">${m.value?money(m.value):'—'}</span><div class="report-month-track"><div class="report-month-fill" style="height:${m.value?Math.max(6,100*m.value/maxMonth):0}%" title="${html(m.key)}: ${money(m.value)}"></div></div><strong>${html(m.label)}</strong><small>${m.count} pedido(s)</small><small>${m.count?`lucro ${money(m.net)}`:''}</small></div>`).join('');
    const donutColors=STATUSES().map(s=>s.color);
    let acc=0;
    const slices=STATUSES().map((s,i)=>{
      const share=100*quotes.filter(q=>q.status===s.id).length/total;
      const part=`${donutColors[i]} ${acc}% ${acc+share}%`;
      acc+=share;return part;
    });
    // Conversão real: das propostas que chegaram ao cliente, quantas foram aprovadas.
    const approved=quotes.filter(q=>COMMITTED.has(q.status));
    const proposed=approved.length+quotes.filter(q=>q.status==='enviado').length;
    const rank=(label,entries)=>{
      const totals=new Map();
      entries.forEach(([name,value,units])=>{const key=normalize(name);if(!key)return;const row=totals.get(key)||{name,value:0,units:0};row.value+=value;row.units+=units;totals.set(key,row);});
      const top=[...totals.values()].sort((a,b)=>b.value-a.value).slice(0,6),max=Math.max(1,...top.map(x=>x.value));
      return top.length?top.map(x=>`<div class="report-row"><div class="report-row-header"><span>${html(x.name)}</span><span>${x.units} ${label} · ${money(x.value)}</span></div><div class="bar-back"><div class="bar-front" style="width:${100*x.value/max}%"></div></div></div>`).join(''):'<p class="report-note">Aparece quando houver pedidos aprovados.</p>';
    };
    const topProducts=rank('un.',approved.flatMap(q=>{
      const items=q.calculatorData?.items;
      if(!items?.length)return [[q.product,totalOf(q),q.quantity]];
      const factor=1-(Number(q.calculatorData.fields?.orc_desconto)||0)/100;
      return items.map(i=>[i.name,Number(i.unitPrice)*Number(i.quantity)*factor,Number(i.quantity)]);
    }));
    const topClients=rank('pedido(s)',approved.map(q=>[q.client,totalOf(q),1]));
    const gradient=quotes.length?`conic-gradient(${slices.join(',')})`:'conic-gradient(#e6efe7 0% 100%)';
    $('reportsView').innerHTML=`
      <div class="report-panel report-highlight"><h3>Taxa de finalização</h3><p>Pedidos finalizados em relação ao total cadastrado.</p><div class="report-ring" style="--ring:${gradient}"><div class="report-ring-center"><strong>${closePercent.toFixed(1).replace('.',',')}%</strong><small>${finalized.length} de ${quotes.length}</small></div></div><div class="report-highlight-foot"><span>Valor dos finalizados</span><strong>${money(finalizedValue)}</strong></div></div>
      <div class="report-panel report-highlight"><h3>Margem estimada</h3><p>Resultado previsto sobre o valor bruto de todos os orçamentos.</p><div class="report-margin-value ${net<0?'financial-negative':''}">${margin.toFixed(1).replace('.',',')}<span>%</span></div><div class="report-gauge"><div style="width:${Math.max(0,Math.min(100,margin))}%"></div></div><div class="report-highlight-foot"><span>Resultado previsto</span><strong>${money(net)}</strong></div><small class="report-muted">Custo previsto: ${money(production)} · Margem negativa aparece em vermelho.</small></div>
      <div class="report-panel report-monthly"><h3>Fechamentos nos últimos 6 meses</h3><p>Valor de pedidos finalizados, por mês de conclusão.</p><div class="report-months" role="img" aria-label="Gráfico de fechamentos mensais">${monthsHtml}</div><div class="report-highlight-foot"><span>Lucro estimado nos finalizados</span><strong>${money(finalizedValue-finalizedCost)}</strong></div></div>
      <div class="report-panel"><h3>Produtos que mais vendem</h3><p>Valor dos pedidos aprovados, já com desconto.</p>${topProducts}</div>
      <div class="report-panel"><h3>Melhores clientes</h3><p>Valor dos pedidos aprovados por cliente.</p>${topClients}</div>
      <div class="report-panel"><h3>Pedidos por etapa</h3><p>Distribuição dos pedidos cadastrados.</p>${statusRows}</div>
      <div class="report-panel"><h3>Visão do negócio</h3><p>Valores e compromissos com base nos registros atuais.</p><div class="report-kpi"><span class="label">Propostas aprovadas (de ${proposed} enviadas)</span><span class="value">${proposed?(100*approved.length/proposed).toFixed(0)+'%':'—'}</span></div><div class="report-kpi"><span class="label">Valor bruto dos orçamentos</span><span class="value">${money(gross)}</span></div><div class="report-kpi"><span class="label">Custo de fabricação previsto</span><span class="value">${money(production)}</span></div><div class="report-kpi"><span class="label">Líquido estimado</span><span class="value ${net<0?'financial-negative':'financial-positive'}">${money(net)}</span></div><div class="report-kpi"><span class="label">Pedidos em aberto (potenciais)</span><span class="value">${money(pipeline)}</span></div><div class="report-kpi"><span class="label">Recebimentos registrados</span><span class="value">${money(received)}</span></div><div class="report-kpi"><span class="label">Prazos atrasados</span><span class="value ${late?'late':''}">${late}</span></div><div class="report-kpi"><span class="label">Retornos pendentes</span><span class="value">${pending}</span></div><p class="report-note">O lucro é estimado com os custos cadastrados, sem despesas extras não informadas. Para saldo de caixa e movimentações, acesse Financeiro.</p></div>`;
  }
  function render(){
    renderStats();
    const filters=[$('priorityFilter').value,$('deadlineFilter').value,currentView==='list'?$('statusFilter').value:'all'].filter(v=>v!=='all').length;
    $('filterToggle').textContent=filters?`Filtros (${filters})`:'Filtros';
    if(detailId&&!$('detailOverlay').hidden&&!$('detailBody').contains(document.activeElement?.closest?.('form')||null))renderDetail();
    if(currentView==='board')renderBoard();
    else if(currentView==='list')renderList();
    else if(currentView==='reports')renderReports();
    else if(currentView==='history')renderHistory();
  }
  function switchView(view){
    if(!['board','list','history','reports','calculator','assistant'].includes(view))view='board';
    currentView=view;
    document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
    const names={board:['Quadro de pedidos','Quadro de pedidos.','Do primeiro contato à entrega, acompanhe cada pedido em um só lugar.'],list:['Pedidos cadastrados','Pedidos cadastrados.','Veja a etapa, a entrega e quanto falta receber de cada pedido.'],history:['Histórico mensal','Histórico mensal.','Pedidos finalizados, separados pelo mês em que foram concluídos.'],reports:['Indicadores','Indicadores.','Enxergue o que está em andamento e o que precisa de atenção.'],calculator:['Envio de orçamento','Envio de orçamento.','Calcule os custos, monte a proposta e salve diretamente no Planner online.'],assistant:['Assistente de pedidos','Assistente de pedidos.','Cole a mensagem do cliente, confira os produtos e salve o pedido.']};
    $('breadcrumbTitle').textContent=names[view][0];
    $('pageTitle').innerHTML=html(names[view][1].slice(0,-1))+'<span class="heading-period">.</span>';
    $('pageSubtitle').textContent=names[view][2];
    const inCalc=view==='calculator',inAssistant=view==='assistant';
    $('workspace').hidden=inCalc||inAssistant;$('calculatorWorkspace').hidden=!inCalc;$('assistantWorkspace').hidden=!inAssistant;
    $('stats').hidden=$('attention').hidden=view!=='board';$('listTabs').hidden=view!=='list';
    $('boardView').hidden=view!=='board';$('boardTip').hidden=view!=='board';
    $('mobileStagePicker').hidden=view!=='board';
    $('workspaceToolbar').hidden=view==='reports';
    $('workspaceToolbar').classList.toggle('search-only',view==='history');$('historyView').hidden=view!=='history';
    if(view!=='board')$('storeFinished').hidden=$('monthNotice').hidden=$('boardScroll').hidden=true;
    $('statusFilter').hidden=view!=='list';
    $('completionMonthFilter').hidden=view!=='list'||$('statusFilter').value!=='finalizado';
    $('exportFilteredXlsx').hidden=view!=='list';
    $('listView').hidden=view!=='list';$('reportsView').hidden=view!=='reports';
    if(inCalc) initCalculatorFrame();
    else if(inAssistant) window.dispatchEvent(new Event('feito:assistant-open'));
    else render();
  }
  function initCalculatorFrame(){
    if(!activeUser)return;
    const frame=$('calculatorFrame');
    const src=`calculadora/index.html?embedded=1&user=${encodeURIComponent(activeUser.id)}`;
    if(!frame.src.endsWith(src)){
      calculatorFrameLoaded=false;
      frame.src=src;
    }
  }
  function notifyCalculator(requestId,ok,message,code){
    $('calculatorFrame').contentWindow?.postMessage({type:'FEF_PLANNER_RESULT',requestId,ok,message,code},location.origin);
  }
  function applyCalculatorSnapshot(snapshot){
    const frame=$('calculatorFrame');
    if(!frame.contentWindow)return;
    frame.contentWindow.postMessage({type:'FEF_LOAD_PROPOSAL',snapshot},location.origin);
  }
  function editQuoteInCalculator(){
    const q=quotes.find(v=>v.id===(detailId||editingId));
    if(!q?.calculatorData?.items?.length){toast('Este orçamento não contém dados detalhados da calculadora.',true);return;}
    pendingCalculatorSnapshot={id:q.code,fields:q.calculatorData.fields,items:q.calculatorData.items};
    closeOverlay('quoteOverlay');closeOverlay('detailOverlay');switchView('calculator');document.querySelectorAll('.mobile-shortcuts [data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view==='calculator'));
    if(calculatorFrameLoaded){applyCalculatorSnapshot(pendingCalculatorSnapshot);pendingCalculatorSnapshot=null;}
  }
  function validateCalcSnapshot(raw){
    if(!raw||typeof raw!=='object'||!Array.isArray(raw.items)||!raw.items.length||raw.items.length>60)throw new Error('A proposta não possui itens válidos.');
    const fields=raw.fields;
    if(!fields||typeof fields!=='object')throw new Error('Dados do cliente ausentes.');
    const client=String(fields.cliente_nome||'').trim();
    if(!client || client.length>100)throw new Error('Informe o nome do cliente (até 100 caracteres) na aba Orçamento.');
    const ref=String(raw.id||'');
    if(!/^FF-\d{8}-\d{6}$/.test(ref))throw new Error('Número da proposta inválido. Crie um novo orçamento na calculadora.');
    const totals=raw.totals||{};
    const revenue=Number(totals.revenue),cost=Number(totals.cost);
    if(!Number.isFinite(revenue)||revenue<=0||revenue>1e12||!Number.isFinite(cost)||cost<0||cost>1e12)throw new Error('Os totais do orçamento estão inválidos.');
    let qty=0, computedSubtotal=0, prodCost=0, fees=0;
    const items=raw.items.map(item=>{
      const n=Number(item.quantity),p=Number(item.unitPrice),c=Number(item.production),r=Number(item.commissionRate),f=Number(item.feeFixed);
      if(!Number.isInteger(n)||n<1||n>100000||![p,c,r,f].every(Number.isFinite)||p<0||c<0||r<0||r>=1||f<0)throw new Error('Confira as quantidades, preços e custos dos itens.');
      qty+=n;computedSubtotal+=n*p;prodCost+=n*c;
      return item;
    });
    if(qty>1000000)throw new Error('O orçamento ultrapassou o limite de quantidade.');
    const discount=Number(fields.orc_desconto),shipping=Number(fields.orc_frete),shippingCost=Number(fields.orc_custo_frete);
    if(![discount,shipping,shippingCost].every(Number.isFinite)||discount<0||discount>100||shipping<0||shippingCost<0)throw new Error('Revise desconto e frete da proposta.');
    fees=items.reduce((sum,i)=>sum+(Number(i.unitPrice)*(1-discount/100)*Number(i.commissionRate)+Number(i.feeFixed))*Number(i.quantity),0);
    const expectedRevenue=moneyRound(computedSubtotal-moneyRound(computedSubtotal*discount/100)+shipping);
    const expectedCost=moneyRound(prodCost+fees+shippingCost);
    if(Math.abs(expectedRevenue-revenue)>0.011||Math.abs(expectedCost-cost)>0.011)throw new Error('Os totais não conferem com os itens. Recalcule a proposta.');
    const data={version:1,ref,items,fields,totals:{revenue:moneyRound(revenue),cost:moneyRound(cost)},source:'calculadora'};
    if(JSON.stringify(data).length>250000)throw new Error('Detalhamento acima do limite. Reduza as observações da proposta.');
    const product=items.length===1?String(items[0].name||'Peça personalizada'):`${items.length} produtos: ${items.map(i=>i.name).slice(0,3).join(', ')}`;
    const notes=calculatorNotes(ref,items,fields);
    return {ref,client,phone:String(fields.cliente_telefone||'').slice(0,24),product:product.slice(0,180),qty,unitPrice:Math.ceil(revenue/qty*100-1e-8)/100,unitCost:Math.ceil(cost/qty*100-1e-8)/100,notes,data};
  }
  function calculatorNotes(ref,items,fields){
    const qty=items.reduce((n,i)=>n+Number(i.quantity),0);
    const discount=Number(fields.orc_desconto),shipping=Number(fields.orc_frete),shippingCost=Number(fields.orc_custo_frete);
    return [`Proposta criada na calculadora (${ref})`,`${items.length} item(ns); ${qty} unidade(s)`, `Desconto: ${discount}%`, `Frete cobrado: ${money(shipping)}; custo do frete: ${money(shippingCost)}`,fields.orc_prazo?`Prazo: ${String(fields.orc_prazo).slice(0,100)}`:'',fields.orc_pagamento?`Pagamento: ${String(fields.orc_pagamento).slice(0,140)}`:'',fields.orc_observacoes?`Observações: ${String(fields.orc_observacoes).slice(0,600)}`:''].filter(Boolean).join(' | ').slice(0,1800);
  }
  // As anotações digitadas no pedido são preservadas; só o resumo automático é atualizado.
  function mergeNotes(old,fresh){
    if(!old?.notes)return fresh;
    const saved=old.calculatorData;
    const auto=saved?.items?.length&&saved.fields?calculatorNotes(saved.ref,saved.items,saved.fields):'';
    if(auto&&old.notes.startsWith(auto)){
      const extra=old.notes.slice(auto.length);
      return (fresh.slice(0,Math.max(0,1800-extra.length))+extra).slice(0,1800);
    }
    return old.notes;
  }
  async function handleCalculatorSave(raw,mode){
    if(!activeUser||!db)throw new Error('Faça login no Planner para salvar na nuvem.');
    const data=validateCalcSnapshot(raw);
    let old=quotes.find(q=>q.code===data.ref);
    if(old && old.calculatorData?.ref!==data.ref)throw new Error('Esse número de proposta já pertence a outro pedido. Clique em Novo orçamento.');
    // Pedido já pago que ficou mais caro: mantém o valor recebido e abre o saldo restante.
    const balanceOpened=old?.paymentStatus==='pago'&&data.data.totals.revenue>totalOf(old)+0.005;
    const now=nowIso();
    const status=old?(mode==='sent'&&old.status==='a_fazer'?'enviado':old.status):(mode==='sent'?'enviado':'a_fazer');
    const history=old?[...old.history]:[];
    if(!old||old.status!==status)history.push({at:now,from:old?.status||'',to:status});
    const candidate=sanitizeQuote({...old,id:old?.id||uid(),code:data.ref,client:data.client,phone:data.phone||old?.phone||'',
      product:data.product,quantity:data.qty,unitPrice:data.unitPrice,unitCost:data.unitCost,notes:mergeNotes(old,data.notes),
      calculatorData:data.data,status,priority:old?.priority||'media',paymentStatus:balanceOpened?'parcial':old?.paymentStatus||'nao_informado',
      paidAmount:Math.min(old?paidOf(old):0,data.data.totals.revenue),createdAt:old?.createdAt||now,
      updatedAt:old?.updatedAt||now,history});
    const ok=await withWrite(()=>writeQuote(candidate,old?.updatedAt||null));
    if(!ok)throw new Error('O Supabase não confirmou o salvamento. Verifique o erro exibido no Planner.');
    toast(`✓ ${data.ref} ${old?'atualizado':'salvo'} no Planner online.${balanceOpened?` O total aumentou: falta receber ${money(data.data.totals.revenue-totalOf(old))}.`:''}`);
    return data.ref;
  }
  async function onCalculatorMessage(event){
    if(event.origin!==location.origin||event.source!==$('calculatorFrame').contentWindow||!activeUser)return;
    const msg=event.data;
    if(!msg||typeof msg!=='object')return;
    if(msg.type==='FEF_CALCULATOR_RESIZE'){
      const height=Number(msg.height);
      if(Number.isFinite(height)&&height>=400 && Math.abs($('calculatorFrame').clientHeight-height)>20)$('calculatorFrame').style.height=`${Math.min(12000,Math.ceil(height)+8)}px`;
      return;
    }
    if(msg.type==='FEF_CALCULATOR_TOAST'){toast(String(msg.message||'').slice(0,300),!!msg.error);return;}
    if(msg.type==='FEF_CALCULATOR_TOP'){
      const top=$('calculatorWorkspace').getBoundingClientRect().top;
      if(top<0)window.scrollTo({top:Math.max(0,window.scrollY+top-80),behavior:'auto'});
      return;
    }
    if(msg.type!=='FEF_CALCULATOR_SAVE')return;
    const requestId=String(msg.requestId||'').slice(0,100);
    if(!requestId)return;
    try{const code=await handleCalculatorSave(msg.snapshot,msg.mode);notifyCalculator(requestId,true,`Proposta ${code} salva na nuvem.`,code);}
    catch(error){notifyCalculator(requestId,false,error.message||'Não foi possível salvar.');toast(error.message||'Erro ao salvar.',true);}
  }
  function openOverlay(id){$(id).hidden=false;document.body.style.overflow='hidden';}
  function closeOverlay(id){$(id).hidden=true;if(id==='quoteOverlay')formSnapshot='';if(id==='detailOverlay')detailId=null;if(!document.querySelector('.modal-overlay:not([hidden])'))document.body.style.overflow='';}
  const formDirty=()=>!$('quoteOverlay').hidden&&!!formSnapshot&&formSnapshot!==JSON.stringify(getFormData());
  function requestClose(id){
    if(id==='quoteOverlay'&&formDirty())askConfirm('Descartar alterações?','O que você digitou neste orçamento ainda não foi salvo.',()=>closeOverlay(id),'Descartar');
    else closeOverlay(id);
  }
  function parseMoney(value){
    let v=String(value??'').replace(/[^\d,.-]/g,'').trim();
    if(!v)return 0;
    if(v.includes(',')){v=v.replace(/\./g,'').replace(',','.');}
    else if((v.match(/\./g)||[]).length>1){v=v.replace(/\./g,'');}
    const n=Number(v);return Number.isFinite(n)?Math.max(0,n):0;
  }
  // No formulário, "1.500" é mil e quinhentos (padrão brasileiro), e não 1,50.
  const formMoney = value => {const v=String(value??'').replace(/[^\d,.]/g,'');return parseMoney(/^[1-9]\d{0,2}(\.\d{3})+$/.test(v)?v.replace(/\./g,''):v);};
  function formatMoneyInput(value){return safeNumber(value)?safeNumber(value).toFixed(2).replace('.',','):'';}
  function updateFormTotal(){
    const q={quantity:safeQuantity($('fQuantity').value),unitPrice:formMoney($('fUnitPrice').value),unitCost:formMoney($('fUnitCost').value)};
    const old=editingId?quotes.find(v=>v.id===editingId):null;
    const equal=old?.calculatorData && old.product===$('fProduct').value && old.quantity===q.quantity && old.unitPrice===q.unitPrice && old.unitCost===q.unitCost;
    const preview=equal?old:q;
    $('fTotal').textContent=money(totalOf(preview));$('fCostTotal').textContent=money(costOf(preview));
    $('fNet').textContent=money(netOf(preview));$('fMargin').textContent=marginText(preview);
    $('fNet').parentElement.classList.toggle('negative',netOf(preview)<0);
    const received=$('fPayment').value==='pago'?totalOf(preview):Math.min(totalOf(preview),formMoney($('fPaidAmount').value));
    $('fDueHint').textContent=totalOf(preview)?`Total ${money(totalOf(preview))}. Falta receber ${money(totalOf(preview)-received)}.`:'';
    return totalOf(preview);
  }
  function fillQuoteForm(q){
    $('fClient').value=q.client||'';$('fPhone').value=q.phone||'';$('fEmail').value=q.email||'';
    $('fProduct').value=q.product||'';$('fQuantity').value=q.quantity||1;$('fUnitPrice').value=formatMoneyInput(q.unitPrice);$('fUnitCost').value=formatMoneyInput(q.unitCost);
    $('fStatus').value=q.status||'a_fazer';$('fPriority').value=q.priority||'media';
    $('fDue').value=q.dueDate||'';$('fFollowup').value=q.followUpDate||'';
    $('fPayment').value=q.paymentStatus||'nao_informado';$('fPaidAmount').value=formatMoneyInput(q.paidAmount);
    $('fNotes').value=q.notes||'';
    $('calculatorEditHint').hidden=!q.calculatorData;
$('calculatorEditHint').textContent='Este pedido tem itens detalhados. Para mudar preços ou quantidades, use Editar na calculadora. Se mudar aqui, o detalhamento por item é substituído.';
    updateFormTotal();
  }
  function openNew(status='a_fazer'){
    if(!activeUser)return;
    editingId=null;editingVersion=null;$('quoteForm').reset();
    fillQuoteForm({quantity:1,status,priority:'media',paymentStatus:'nao_informado'});
    $('modalTitle').textContent='Novo orçamento';$('modalCode').textContent='Só o cliente e o produto são obrigatórios. O resto pode ficar para depois.';
    ['deleteQuote','duplicateQuote','copyQuote','whatsappQuote','quoteHistory','editInCalculator'].forEach(id=>$(id).hidden=true);
    openOverlay('quoteOverlay');loadSuggestions();formSnapshot=JSON.stringify(getFormData());$('fClient').focus();
  }
  // Sugestões vindas dos próprios pedidos e dos produtos já salvos (somente leitura).
  function loadSuggestions(){
    const unique=(id,names)=>{
      const seen=new Map();names.forEach(n=>{const key=normalize(n);if(key&&!seen.has(key))seen.set(key,n);});
      $(id).innerHTML=[...seen.values()].sort((a,b)=>a.localeCompare(b,'pt-BR')).map(n=>`<option value="${html(n)}"></option>`).join('');
    };
    unique('clientOptions',quotes.map(q=>q.client));
    const fill=()=>unique('productOptions',[...productCatalog.map(p=>p.name),...quotes.filter(q=>!(q.calculatorData?.items?.length>1)).map(q=>q.product)]);
    fill();
    const userId=activeUser.id;
    db.from('studio_products').select('name,material,price').eq('owner_id',userId).order('name').limit(1000)
      .then(({data,error})=>{if(!error&&activeUser?.id===userId){productCatalog=data||[];fill();}});
  }
  function latestQuote(test){return quotes.filter(q=>q.id!==editingId&&test(q)).sort((a,b)=>timestamp(b.createdAt)-timestamp(a.createdAt))[0];}
  function suggestClient(){
    const name=normalize($('fClient').value);if(!name)return;
    const same=q=>normalize(q.client)===name;
    const phone=latestQuote(q=>same(q)&&q.phone),email=latestQuote(q=>same(q)&&q.email);
    if(phone&&!$('fPhone').value)$('fPhone').value=phone.phone;
    if(email&&!$('fEmail').value)$('fEmail').value=email.email;
  }
  function suggestProduct(){
    const name=normalize($('fProduct').value);if(!name||$('fUnitPrice').value||$('fUnitCost').value)return;
    const last=latestQuote(q=>normalize(q.product)===name&&q.unitPrice>0),saved=productCatalog.find(p=>normalize(p.name)===name&&Number(p.price)>0);
    if(!last&&!saved)return;
    $('fUnitPrice').value=formatMoneyInput(saved?saved.price:last.unitPrice);
    if(last)$('fUnitCost').value=formatMoneyInput(last.unitCost);
    updateFormTotal();
    toast(last?`Preço e custo sugeridos a partir do pedido ${last.code}. Confira antes de salvar.`:'Preço sugerido pelo produto cadastrado. Informe o custo de fabricação.');
  }
  function quickPayment(share){
    const total=updateFormTotal();
    if(!total){toast('Informe o preço de venda antes de registrar o pagamento.',true);return;}
    $('fPayment').value=share===1?'pago':'parcial';
    $('fPaidAmount').value=formatMoneyInput(moneyRound(total*share));updateFormTotal();
  }
  // Ficha de consulta: abre ao clicar no pedido, com o pagamento em primeiro lugar.
  function openDetail(id){detailId=id;if(!renderDetail())return;openOverlay('detailOverlay');$('detailClose').focus();}
  function renderDetail(){
    const q=quotes.find(v=>v.id===detailId);if(!q)return false;
    const pay=paymentInfo(q),items=q.calculatorData?.items||[],terms=q.calculatorData?.fields||{};
    $('detailTitle').textContent=q.client;
    $('detailCode').textContent=`${q.code}, criado em ${new Date(q.createdAt).toLocaleDateString('pt-BR')}`;
    const resellerPart=items.length&&Math.abs(Number(q.calculatorData.totals?.revenue)-pay.total)<.05*Math.max(1,q.quantity)?items.reduce((n,i)=>n+Number(i.unitPrice)*(1-(Number(terms.orc_desconto)||0)/100)*(Number(i.resellerRate)||0)*Number(i.quantity),0):0;
    const row=(label,value,cls='')=>value?`<div class="d-row"><dt>${label}</dt><dd class="${cls}">${value}</dd></div>`:'';
    const products=items.length?items.map(i=>`<div class="d-item"><div><b>${html(i.name)}</b><small>${html([`${i.quantity} un. a ${money(i.unitPrice)}`,i.materialType,i.description].filter(Boolean).join(', '))}</small></div><strong>${money(i.quantity*i.unitPrice)}</strong></div>`).join(''):`<div class="d-item"><div><b>${html(q.product)}</b><small>${q.quantity} un.${q.unitPrice?` a ${money(q.unitPrice)}`:''}</small></div><strong>${pay.total?money(pay.total):'A orçar'}</strong></div>`;
    const discount=Number(terms.orc_desconto)||0,shipping=Number(terms.orc_frete)||0;
    const paySentence=pay.tone==='paid'?'Este pedido está pago.':pay.tone==='none'?'Defina o preço para controlar o pagamento.':pay.tone==='partial'?`${pay.percent}% já foi pago.`:'Nenhum pagamento registrado.';
    $('detailBody').innerHTML=`
      <section class="d-pay ${pay.tone}">
        <div class="d-pay-head"><span class="pay ${pay.tone}">${pay.label}</span><span>${paySentence}</span></div>
        <div class="d-pay-values"><div><small>Falta receber</small><strong>${money(pay.due)}</strong></div><div><small>Já pago</small><b>${money(pay.paid)}</b></div><div><small>Total</small><b>${money(pay.total)}</b></div></div>
        <div class="d-bar" role="img" aria-label="${pay.percent}% pago"><i style="width:${pay.percent}%"></i></div>
        ${pay.due>0?`<form class="d-pay-form" id="paymentForm"><label for="paymentValue">Registrar pagamento</label><div><input id="paymentValue" type="text" inputmode="decimal" placeholder="Valor em R$" autocomplete="off"><button type="submit" class="button secondary">Registrar</button><button type="button" class="button primary" id="paymentAll">Recebi tudo</button></div></form>`:''}
      </section>
      <section class="d-block"><label class="d-stage">Etapa do pedido<select id="detailStage">${STATUSES().map(s=>`<option value="${s.id}" ${s.id===q.status?'selected':''}>${s.label}</option>`).join('')}</select></label>${q.status==='finalizado'?`<label class="d-stage">Finalizado em<input type="date" id="detailDone" max="${todayYmd()}" value="${localYmd(completedAt(q))}"></label>${hasCompletionDate(q)?'':'<p class="history-note">Este pedido não tem data de finalização registrada. Mostrei a data da última alteração. Escolha a data certa se for outra.</p>'}${storedByHand(q)&&localMonth(completedAt(q))===todayYmd().slice(0,7)?'<button type="button" class="button secondary detail-return" id="detailReturn">Voltar para o quadro</button>':''}`:''}</section>
      <section class="d-block"><h3>Produtos</h3>${products}${discount>0?`<div class="d-item light"><span>Desconto de ${discount}%</span></div>`:''}${shipping>0?`<div class="d-item light"><span>Frete</span><span>${money(shipping)}</span></div>`:''}</section>
      <section class="d-block"><h3>Entrega e contato</h3><dl>${row('Entrega',q.dueDate?html(fullDate(q.dueDate)+(isLate(q)?' (atrasado)':'')):'Sem data combinada',isLate(q)?'late':'')}${row('Próximo contato',q.followUpDate?html(fullDate(q.followUpDate)):'',followupDue(q)?'soon':'')}${row('WhatsApp',html(formatPhone(q.phone)))}${row('E-mail',html(q.email))}${row('Prioridade',q.priority==='alta'?'Alta':q.priority==='baixa'?'Baixa':'')}</dl></section>
      ${q.notes?`<section class="d-block"><h3>Observações</h3><p class="d-notes">${html(q.notes)}</p></section>`:''}
      <details class="d-block"><summary>Custo e lucro</summary><dl>${row(resellerPart?'Custo total':'Custo de fabricação',money(costOf(q)))}${row('Parte do revendedor (no custo)',resellerPart?money(resellerPart):'')}${row('Lucro estimado',money(netOf(q)),netOf(q)<0?'late':'')}${row('Margem',marginText(q))}</dl></details>
      ${q.history.length?`<details class="d-block"><summary>Histórico de etapas</summary>${q.history.slice().reverse().slice(0,12).map(h=>`<div class="history-item"><strong>${html(statusById[h.to]?.label||h.to)}</strong> em ${html(new Date(h.at).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}))}</div>`).join('')}</details>`:''}`;
    return true;
  }
  function formatPhone(value){
    const raw=String(value||''),d=raw.replace(/\D/g,'').replace(/^55(?=\d{10,11}$)/,'');
    return d.length===11?`(${d.slice(0,2)}) ${d.slice(2,7)}-${d.slice(7)}`:d.length===10?`(${d.slice(0,2)}) ${d.slice(2,6)}-${d.slice(6)}`:raw;
  }
  async function registerPayment(amount){
    const q=quotes.find(v=>v.id===detailId);if(!q)return;
    const due=dueOf(q);
    if(!(amount>0)){toast('Digite o valor que você recebeu.',true);$('paymentValue')?.focus();return;}
    if(amount>due+0.005){toast(`O valor passa do que falta receber (${money(due)}).`,true);$('paymentValue')?.focus();return;}
    const total=totalOf(q),paid=Math.min(total,moneyRound(paidOf(q)+amount));
    const copy=sanitizeQuote({...q,paidAmount:paid,paymentStatus:paid>=total?'pago':'parcial'});
    const success=await withWrite(()=>writeQuote(copy,q.updatedAt));
    if(!success)return;
    renderDetail();
    const before={paidAmount:q.paidAmount,paymentStatus:q.paymentStatus};
    toast(paid>=total?'Pagamento registrado. Pedido quitado.':`Pagamento de ${money(amount)} registrado. Falta ${money(total-paid)}.`,false,{label:'Desfazer',run:async()=>{
      const now=quotes.find(v=>v.id===q.id);if(!now)return;
      if(await withWrite(()=>writeQuote(sanitizeQuote({...now,...before}),now.updatedAt))){toast('Pagamento desfeito.');if(detailId===q.id)renderDetail();}
    }});
  }
  function openEdit(id){
    const q=quotes.find(v=>v.id===id);if(!q)return;
    editingId=q.id;editingVersion=q.updatedAt;fillQuoteForm(q);
    $('modalTitle').textContent='Detalhes do orçamento';$('modalCode').textContent=`${q.code} · Criado em ${new Date(q.createdAt).toLocaleDateString('pt-BR')}`;
    ['deleteQuote','duplicateQuote','copyQuote','whatsappQuote'].forEach(k=>$(k).hidden=false);
    $('editInCalculator').hidden=!q.calculatorData?.items?.length;
    if(q.history.length){
      $('quoteHistory').hidden=false;
      $('quoteHistory').innerHTML='<h3>Histórico de etapas</h3>'+q.history.slice().reverse().slice(0,8).map(h=>`<div class="history-item">${html(new Date(h.at).toLocaleString('pt-BR'))} · ${h.from?html(statusById[h.from]?.short||h.from)+' → ':''}<strong>${html(statusById[h.to]?.label||h.to)}</strong></div>`).join('');
    }else $('quoteHistory').hidden=true;
    openOverlay('quoteOverlay');loadSuggestions();formSnapshot=JSON.stringify(getFormData());
  }
  function getFormData(){
    return {
      client:$('fClient').value.trim(),phone:$('fPhone').value.trim(),email:$('fEmail').value.trim(),
      product:$('fProduct').value.trim(),quantity:safeQuantity($('fQuantity').value),unitPrice:formMoney($('fUnitPrice').value),unitCost:formMoney($('fUnitCost').value),
      status:validStatus($('fStatus').value),priority:$('fPriority').value,
      dueDate:validDate($('fDue').value),followUpDate:validDate($('fFollowup').value),
      paymentStatus:$('fPayment').value,paidAmount:formMoney($('fPaidAmount').value),notes:$('fNotes').value.trim()
    };
  }
  async function onSubmit(e){
    e.preventDefault();
    const fields=getFormData();
    if(!fields.client||!fields.product){toast('Preencha o nome do cliente e o produto.',true);return;}
    const oldForTotals=editingId?quotes.find(q=>q.id===editingId):null;
    const calcUnchanged=oldForTotals?.calculatorData && oldForTotals.product===fields.product && oldForTotals.quantity===fields.quantity && oldForTotals.unitPrice===fields.unitPrice && oldForTotals.unitCost===fields.unitCost;
    const financialTotal=calcUnchanged?totalOf(oldForTotals):moneyRound(fields.unitPrice*fields.quantity);
    if(fields.paidAmount>financialTotal){toast('O valor recebido não pode ser maior que o total do pedido.',true);return;}
    if(fields.paymentStatus==='pago')fields.paidAmount=financialTotal;
    const old=editingId?quotes.find(q=>q.id===editingId):null;
    if(editingId && (!old || old.updatedAt!==editingVersion)){
      toast('Este pedido foi alterado em outro aparelho. Feche e abra novamente para revisar.',true);return;
    }
    const now=nowIso();
    const history=old?[...(old.history||[])]:[];
    if(!old || old.status!==fields.status)history.push({at:now,from:old?.status||'',to:fields.status});
    const candidate=sanitizeQuote({...old,...fields,calculatorData:calcUnchanged?old.calculatorData:null,id:old?.id||uid(),code:old?.code||nextCode(),
      createdAt:old?.createdAt||now,history,updatedAt:old?.updatedAt||now});
    const success=await withWrite(async()=>{
      // A unique index protects against accidentally generating the same code on two devices.
      // On collision, retry with a short ID suffix rather than overwriting the other record.
      try{await writeQuote(candidate,old?.updatedAt||null);}
      catch(error){
        if(!old && error?.code==='23505'){
          candidate.code=`FF-${new Date().getFullYear()}-${candidate.id.slice(0,8).toUpperCase()}`;
          await writeQuote(candidate);
        }else throw error;
      }
    });
    if(success){closeOverlay('quoteOverlay');toast(old?'Orçamento atualizado na nuvem.':'Orçamento cadastrado na nuvem.');}
  }
  async function moveQuote(id,to,undo=null){
    const q=quotes.find(v=>v.id===id);
    if(!q||q.status===to||!statusById[to])return;
    // Desfazer devolve o histórico original, para o pedido não trocar de mês.
    const history=undo||[...(q.history||[]),{at:nowIso(),from:q.status,to}].slice(-40);
    const copy=sanitizeQuote({...q,status:to,history});
    const success=await withWrite(()=>writeQuote(copy,q.updatedAt));
    if(!success)return;
    const due=to==='finalizado'?dueOf(q):0;
    toast(`${q.client}: ${statusById[to].label}${due>0?`. Ainda falta receber ${money(due)}`:''}`,false,undo?null:{label:'Desfazer',run:()=>moveQuote(id,q.status,q.history||[])});
  }
  function askConfirm(title,message,action,button='Excluir pedido',safe=false){
    $('confirmTitle').textContent=title;$('confirmText').textContent=message;$('acceptConfirm').textContent=button;
    // Vermelho só para o que apaga ou descarta.
    $('acceptConfirm').classList.toggle('danger-button',!safe);$('acceptConfirm').classList.toggle('primary',safe);
    pendingConfirm=action;openOverlay('confirmOverlay');
  }
  function quoteMessage(q){
    if(q.calculatorData?.items?.length){
      const c=q.calculatorData,terms=c.fields||{},subtotal=c.items.reduce((v,i)=>v+Number(i.quantity)*Number(i.unitPrice),0),discount=Number(terms.orc_desconto||0);
      const lines=['*FEITO EM FORMA | ORÇAMENTO 3D*','',`Olá, ${q.client}! 😊`,'Segue nossa proposta comercial:','',`*Proposta:* ${q.code}`,'','*PRODUTOS*'];
      c.items.forEach((i,n)=>{
        lines.push(`${n+1}. *${i.name}*`);
        const desc=[i.materialType,i.description].filter(Boolean).join(' • ');
        if(desc)lines.push(`   ${desc}`);
        lines.push(`   ${i.quantity} un. × ${money(i.unitPrice)} = *${money(i.unitPrice*i.quantity)}*`);
      });
      lines.push('',`Subtotal: ${money(subtotal)}`);
      if(discount>0)lines.push(`Desconto (${discount}%): − ${money(moneyRound(subtotal*discount/100))}`);
      if(Number(terms.orc_frete)>0)lines.push(`Frete: ${money(terms.orc_frete)}`);
      lines.push(`*TOTAL: ${money(totalOf(q))}*`);
      if(terms.orc_prazo)lines.push('',`Prazo: ${terms.orc_prazo}`);
      if(terms.orc_pagamento)lines.push(`Pagamento: ${terms.orc_pagamento}`);
      if(terms.orc_observacoes)lines.push(`Observações: ${terms.orc_observacoes}`);
      lines.push('','Feito em Forma — Feito para lembrar. 🤎');
      return lines.join('\n');
    }
    const total=totalOf(q);
    return `Olá, ${q.client}! 👋\n\nSegue o resumo do seu orçamento da Feito em Forma:\n\n📋 Pedido: ${q.code}\n📦 Produto: ${q.product}\n🔢 Quantidade: ${q.quantity} unidade(s)\n${total?`💰 Valor total: ${money(total)}\n`:''}${q.dueDate?`📆 Data combinada: ${fullDate(q.dueDate)}\n`:''}\nQualquer dúvida, estamos à disposição!\n\nFeito em Forma — Feito para lembrar. 🤎`;
  }
  async function copyText(text){
    try{
      if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);toast('Resumo copiado para a área de transferência.');return;}
      const a=document.createElement('textarea');a.value=text;a.style.position='fixed';a.style.opacity='0';document.body.appendChild(a);a.select();
      const ok=document.execCommand('copy');a.remove();if(!ok)throw new Error('copy');toast('Resumo copiado para a área de transferência.');
    }catch(e){toast('Não foi possível copiar automaticamente. Use a opção de WhatsApp.',true);}
  }
  async function duplicateCurrent(){
    const q=quotes.find(q=>q.id===editingId);if(!q)return;
    let code=nextCode(),calculatorData=q.calculatorData,notes=q.notes;
    if(calculatorData?.items?.length){
      for(let i=0;i<100;i++){
        const d=new Date(Date.now()+i*1000);
        const stamp=`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
        const clock=`${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}${String(d.getSeconds()).padStart(2,'0')}`;
        code=`FF-${stamp}-${clock}`;
        if(!quotes.some(v=>v.code===code))break;
      }
      calculatorData={...calculatorData,ref:code};
      notes=mergeNotes(q,calculatorNotes(code,calculatorData.items,calculatorData.fields||{}));
    }
    const copy=sanitizeQuote({...q,id:uid(),code,calculatorData,notes,status:'a_fazer',
      paymentStatus:'nao_informado',paidAmount:0,createdAt:nowIso(),updatedAt:nowIso(),
      history:[{at:nowIso(),from:'',to:'a_fazer'}]});
    const success=await withWrite(async()=>{
      try{await writeQuote(copy);}
      catch(e){if(e?.code==='23505'){copy.code=`FF-${new Date().getFullYear()}-${copy.id.slice(0,8).toUpperCase()}`;await writeQuote(copy);}else throw e;}
    });
    if(success){closeOverlay('quoteOverlay');toast('Orçamento duplicado na nuvem.');}
  }
  function whatsappCurrent(){
    const q=quotes.find(q=>q.id===(detailId||editingId));if(!q)return;
    let phone=q.phone.replace(/\D/g,'');
    if(phone.length===10||phone.length===11)phone='55'+phone;
    if(phone.length<12||phone.length>13){toast('Cadastre um WhatsApp válido com DDD para abrir a conversa.',true);return;}
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(quoteMessage(q))}`,'_blank','noopener,noreferrer');
  }
  function fileDownload(content,name,type){
    const blob=new Blob([content],{type});const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
  }
  const MODULE_COLUMNS={
    studio_products:['id','name','category','material','price','stock','image_url','featured','description','product_data','source_key','created_at','updated_at'],
    studio_inventory:['id','name','type','quantity','unit','min_quantity','cost','notes','catalog_product_id','created_at'],
    studio_finance:['id','description','type','amount','date','category','notes','created_at']
  };
  async function readTable(table){
    const records=[];
    for(let start=0;;start+=500){
      const {data,error}=await db.from(table).select('*').eq('owner_id',activeUser.id).order('created_at',{ascending:true}).order('id',{ascending:true}).range(start,start+499);
      if(error)throw error;
      records.push(...data);if(data.length<500)return records;
    }
  }
  async function exportBackup(){
    if(!activeUser||!db)return;
    toast('Preparando o backup completo...');
    const modules={},failed=[];
    for(const table of Object.keys(MODULE_COLUMNS)){try{modules[table]=await readTable(table);}catch(error){console.error(error);failed.push(table);}}
    fileDownload(JSON.stringify({app:'feito-em-forma-planner',version:5,storage:'cloud',exportedAt:nowIso(),quotes,modules},null,2),`feito-em-forma-backup-${todayYmd()}.json`,'application/json;charset=utf-8');
    if(failed.length)toast('Backup baixado só com parte dos dados: não consegui ler produtos, estoque ou financeiro. Tente de novo com internet estável.',true);
    else toast(`Backup baixado: ${quotes.length} orçamento(s), ${modules.studio_products.length} produto(s), ${modules.studio_inventory.length} item(ns) de estoque e ${modules.studio_finance.length} lançamento(s).`);
  }
  // Restaura apenas o que não existe mais na conta. Nunca altera registros atuais.
  async function restoreModules(modules){
    let added=0;const productIds=new Map();
    for(const table of Object.keys(MODULE_COLUMNS)){
      const incoming=(Array.isArray(modules[table])?modules[table]:[]).filter(r=>r&&typeof r==='object'&&isUuid(String(r.id||'')));
      if(!incoming.length)continue;
      const current=await readTable(table),ids=new Set(current.map(r=>r.id)),rows=[];
      const byKey=new Map(current.filter(r=>r.source_key).map(r=>[r.source_key,r.id]));
      const linked=new Set(current.map(r=>r.catalog_product_id).filter(Boolean));
      if(table==='studio_products')current.forEach(r=>productIds.set(r.id,r.id));
      for(const record of incoming){
        if(ids.has(record.id))continue;
        if(table==='studio_products'){
          if(record.source_key&&byKey.has(record.source_key)){productIds.set(record.id,byKey.get(record.source_key));continue;}
          productIds.set(record.id,record.id);if(record.source_key)byKey.set(record.source_key,record.id);
        }
        const row={owner_id:activeUser.id};
        MODULE_COLUMNS[table].forEach(k=>{if(record[k]!==undefined)row[k]=record[k];});
        if(row.catalog_product_id){
          row.catalog_product_id=productIds.get(row.catalog_product_id)||null;
          if(row.catalog_product_id&&linked.has(row.catalog_product_id))continue;
          if(row.catalog_product_id)linked.add(row.catalog_product_id);
        }
        ids.add(record.id);rows.push(row);
      }
      for(let i=0;i<rows.length;i+=75){
        const {error}=await db.from(table).insert(rows.slice(i,i+75));
        if(error)throw error;
        added+=Math.min(75,rows.length-i);
      }
    }
    return added;
  }
  // JSON e formato restauravel para recuperar dados e historico da conta.
  const csvHeaders=['Código','Cliente','WhatsApp','E-mail','Produto','Quantidade','Valor unitário','Custo unitário','Valor bruto','Custo total','Valor líquido','Margem %','Etapa','Prioridade','Prazo','Próximo contato','Situação do pagamento','Valor recebido','Observações','Criado em','Atualizado em'];
  function csvValue(v){let value=String(v??'');if(/^[\s]*[=+@-]/.test(value))value="'"+value;return '"'+value.replace(/"/g,'""')+'"';}
  function generateCSV(data,headers){return '\ufeff'+headers.map(csvValue).join(';')+'\r\n'+data.map(row=>row.map(csvValue).join(';')).join('\r\n');}
  function exportCSV(){
    const val=v=>Number(v).toFixed(2).replace('.',',');
    const rows=quotes.map(q=>[q.code,q.client,q.phone,q.email,q.product,q.quantity,val(q.unitPrice),val(q.unitCost),val(totalOf(q)),val(costOf(q)),val(netOf(q)),(marginOf(q)*100).toFixed(1).replace('.',',')+'%',statusById[q.status].label,q.priority,fullDate(q.dueDate)==='—'?'':fullDate(q.dueDate),fullDate(q.followUpDate)==='—'?'':fullDate(q.followUpDate),paymentText(q.paymentStatus),val(paidOf(q)),q.notes,new Date(q.createdAt).toLocaleDateString('pt-BR'),new Date(q.updatedAt).toLocaleDateString('pt-BR')]);
    fileDownload(generateCSV(rows,csvHeaders),`feito-em-forma-orcamentos-${todayYmd()}.csv`,'text/csv;charset=utf-8');
    toast('Planilha CSV exportada.');
  }
  function downloadTemplate(){
    const rows=[['','Nome do cliente','11999999999','cliente@exemplo.com','Chaveiros personalizados','10','12,50','4,20','','','','','Orçamentos a fazer','media','30/10/2026','20/10/2026','Pendente','0,00','Cor verde e branca','','']];
    fileDownload(generateCSV(rows,csvHeaders),'modelo-importacao-feito-em-forma.csv','text/csv;charset=utf-8');
  }
  const excelMoney='#,##0.00;[Red](#,##0.00)';
  const excelPercent='0.0%;[Red](0.0%)';
  const excelInk='FF203C30',excelGreen='FF1D654C',excelCream='FFF6F8F4';
  const excelDate=s=>s?new Date(`${s}T12:00:00`):null;
  const excelDateTime=s=>s?new Date(s):null;
  const excelDecorateHeader=(worksheet,range)=>{
    worksheet.getRow(range).height=32;
    worksheet.getRow(range).eachCell(cell=>{
      cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:excelGreen}};
      cell.font={name:'Aptos',size:10,bold:true,color:{argb:'FFFFFFFF'}};
      cell.alignment={vertical:'middle',wrapText:true};
      cell.border={bottom:{style:'thin',color:{argb:'FF143F30'}}};
    });
  };
  function excelKpi(sheet,row,label,formula,result,format=excelMoney){
    const a=sheet.getCell(`A${row}`),b=sheet.getCell(`B${row}`);
    a.value=label;b.value={formula,result};
    a.font={name:'Aptos',size:11,color:{argb:excelInk},bold:true};
    b.font={name:'Aptos',size:12,color:{argb:excelGreen},bold:true};
    b.numFmt=format;
    a.fill={type:'pattern',pattern:'solid',fgColor:{argb:row%2?'FFEDF4EC':excelCream}};
    b.fill={type:'pattern',pattern:'solid',fgColor:{argb:row%2?'FFEDF4EC':excelCream}};
    sheet.getRow(row).height=28;
    a.alignment={vertical:'middle'};b.alignment={vertical:'middle',horizontal:'right'};
  }
  function excelTitle(sheet,title,subtitle,mergeRange='A1:H2'){
    sheet.mergeCells(mergeRange);
    const titleCell=sheet.getCell('A1');titleCell.value=title;
    titleCell.font={name:'Aptos Display',size:20,bold:true,color:{argb:'FFFFFFFF'}};
    titleCell.alignment={vertical:'middle'};
    titleCell.fill={type:'pattern',pattern:'solid',fgColor:{argb:excelGreen}};
    sheet.getRow(1).height=31;sheet.getRow(2).height=16;
    sheet.getCell('A4').value=subtitle;
    sheet.getCell('A4').font={name:'Aptos',size:11,italic:true,color:{argb:'FF64786C'}};
    sheet.getRow(4).height=24;
  }
  async function exportExcel(selected=null,fileTag=''){
    if(!window.ExcelJS?.Workbook){toast('Não foi possível carregar a biblioteca de Excel. Atualize a página e confira sua internet.',true);return false;}
    const exportedQuotes=Array.isArray(selected)?selected:quotes;
    const onlyFiltered=Array.isArray(selected);
    try{
      const wb=new window.ExcelJS.Workbook();
      wb.creator='Feito em Forma';wb.title=onlyFiltered?'Planner — Orçamentos filtrados':'Planner de Orçamentos — Backup Financeiro';wb.subject='Orçamentos e resultados';
      wb.created=new Date();wb.calcProperties.fullCalcOnLoad=true;
      const sheet=wb.addWorksheet('Orcamentos',{views:[{state:'frozen',xSplit:2,ySplit:5}]});
      const summary=wb.addWorksheet('Resumo Financeiro',{views:[{state:'frozen',ySplit:4}]});
      const stage=wb.addWorksheet('Por Etapa',{views:[{state:'frozen',ySplit:5}]});
      const help=wb.addWorksheet('LEIA-ME');
      const detail=wb.addWorksheet('Itens Calculadora',{views:[{state:'frozen',ySplit:5}]});
      excelTitle(sheet,'FEITO EM FORMA  |  ORÇAMENTOS','Valores em R$. Bruto = venda; líquido estimado = bruto − custo de fabricação.','A1:H2');
      const titles=['Código','Cliente','WhatsApp','E-mail','Produto','Quantidade','Venda unitária (R$)','Custo unitário (R$)','Valor bruto (R$)','Custo total (R$)','Valor líquido (R$)','Margem %','Etapa','Prioridade','Prazo','Próximo contato','Pagamento','Valor recebido (R$)','A receber (R$)','Observações','Criado em','Atualizado em','ID do registro','Histórico JSON'];
      sheet.getRow(5).values=titles;
      excelDecorateHeader(sheet,5);
      sheet.autoFilter={from:'A5',to:'X5'};
      sheet.columns.forEach((col,i)=>{col.width=[18,27,19,25,34,12,21,20,21,21,22,15,25,15,18,18,21,21,20,42,20,20,38,34][i];});
      exportedQuotes.forEach((q,i)=>{
        const r=i+6,row=sheet.getRow(r);
        row.values=[q.code,q.client,q.phone,q.email,q.product,q.quantity,q.unitPrice,q.unitCost,
          q.calculatorData?totalOf(q):{formula:`F${r}*G${r}`,result:totalOf(q)},
          q.calculatorData?costOf(q):{formula:`F${r}*H${r}`,result:costOf(q)},
          {formula:`I${r}-J${r}`,result:netOf(q)},
          {formula:`IFERROR(K${r}/I${r},0)`,result:marginOf(q)},
          statusById[q.status]?.label||q.status,q.priority,excelDate(q.dueDate),excelDate(q.followUpDate),paymentText(q.paymentStatus),paidOf(q),
          {formula:`MAX(0,I${r}-R${r})`,result:Math.max(0,totalOf(q)-paidOf(q))},
          q.notes,excelDateTime(q.createdAt),excelDateTime(q.updatedAt),q.id,JSON.stringify(q.history||[])];
        row.height=22;
        for(let c=1;c<=24;c++){
          const cell=row.getCell(c);
          cell.font={name:'Aptos',size:10,color:{argb:c===11?(netOf(q)<0?'FFB3433D':excelGreen):excelInk}};
          cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:i%2===0?'FFFFFFFF':excelCream}};
          cell.alignment={vertical:'middle',wrapText:false};
        }
        [7,8,9,10,11,18,19].forEach(col=>row.getCell(col).numFmt=excelMoney);
        row.getCell(12).numFmt=excelPercent;
        [15,16].forEach(col=>row.getCell(col).numFmt='dd/mm/yyyy');
        [21,22].forEach(col=>row.getCell(col).numFmt='dd/mm/yyyy hh:mm');
      });
      excelTitle(detail,'FEITO EM FORMA  |  CUSTOS POR ITEM','Detalhamento das propostas geradas na calculadora. Valores de custos internos, não encaminhar ao cliente.','A1:H2');
      const itemCols=['Código','Cliente','Produto','Material','Quantidade','Valor unitário','Material unitário','Energia unitária','Manutenção unitária','Mão de obra unitária','Embalagem unitária','Extras unitários','Produção unitária','Comissão %','Taxa fixa unitária','Canal','Descrição','Revendedor %'];
      detail.getRow(5).values=itemCols;excelDecorateHeader(detail,5);
      detail.columns.forEach((col,i)=>col.width=[22,26,35,13,12,19,20,20,20,20,20,20,21,14,18,18,40,16][i]);
      let dr=6;
      for(const q of exportedQuotes){
        for(const i of q.calculatorData?.items||[]){
          const c=i.costDetails||{};
          const values=[q.code,q.client,i.name,i.materialType,i.quantity,i.unitPrice,c.material||0,c.energy||0,c.maintenance||0,c.labor||0,c.packaging||0,c.accessories||0,i.production,(i.commissionRate||0)-(i.resellerRate||0),i.feeFixed||0,i.channel,i.description||'',i.resellerRate||0];
          const row=detail.getRow(dr++);row.values=values;row.height=22;
          for(let k=1;k<=18;k++){
            const cell=row.getCell(k);cell.font={name:'Aptos',size:10,color:{argb:excelInk}};
            cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:dr%2===0?'FFFFFFFF':excelCream}};
          }
          [6,7,8,9,10,11,12,13,15].forEach(k=>row.getCell(k).numFmt=excelMoney);
          row.getCell(14).numFmt='0.0%';row.getCell(18).numFmt='0.0%';
        }
      }
      detail.autoFilter={from:'A5',to:'R5'};
      const last=Math.max(6,exportedQuotes.length+5),ref=col=>`Orcamentos!${col}6:${col}${last}`;
      const all=exportedQuotes;
      const gross=all.reduce((n,q)=>n+totalOf(q),0);
      const cost=all.reduce((n,q)=>n+costOf(q),0);
      const net=all.reduce((n,q)=>n+netOf(q),0);
      const paid=all.reduce((n,q)=>n+paidOf(q),0);
      const due=all.reduce((n,q)=>n+Math.max(0,totalOf(q)-paidOf(q)),0);
      const fin=all.filter(q=>q.status==='finalizado');
      excelTitle(summary,'FEITO EM FORMA  |  RESUMO FINANCEIRO',`Gerado em ${new Date().toLocaleString('pt-BR')}. Valores de orçamentos não aprovados não são receitas garantidas.`);
      summary.getColumn('A').width=48;summary.getColumn('B').width=26;
      for(const c of ['C','D','E','F','G','H'])summary.getColumn(c).width=12;
      excelKpi(summary,6,onlyFiltered?'Orçamentos nesta extração':'Total de orçamentos cadastrados',`COUNTA(${ref('A')})`,all.length,'0');
      excelKpi(summary,7,'Valor bruto total',`SUM(${ref('I')})`,gross);
      excelKpi(summary,8,'Custo de fabricação total',`SUM(${ref('J')})`,cost);
      excelKpi(summary,9,'Resultado líquido estimado',`SUM(${ref('K')})`,net);
      excelKpi(summary,10,'Margem líquida estimada',`IFERROR(B9/B7,0)`,gross?net/gross:0,excelPercent);
      excelKpi(summary,11,'Valor já recebido',`SUM(${ref('R')})`,paid);
      excelKpi(summary,12,'Saldo a receber',`SUM(${ref('S')})`,due);
      excelKpi(summary,13,'Valor líquido dos finalizados',`SUMIF(${ref('M')},"Finalizado",${ref('K')})`,fin.reduce((n,q)=>n+netOf(q),0));
      excelKpi(summary,14,'Total de pedidos finalizados',`COUNTIF(${ref('M')},"Finalizado")`,fin.length,'0');
      summary.mergeCells('A17:F17');summary.getCell('A17').value='OBSERVAÇÃO: lucro líquido estimado ≠ dinheiro recebido. Custos não informados não são descontados.';
      summary.getCell('A17').font={name:'Aptos',italic:true,size:11,color:{argb:'FF7A5A3A'}};
      summary.mergeCells('A19:F19');summary.getCell('A19').value='Para editar valores e manter as fórmulas, altere as colunas Quantidade, Venda unitária e Custo unitário em Orcamentos.';
      summary.getCell('A19').font={name:'Aptos',size:10,color:{argb:'FF64786C'}};
      excelTitle(stage,'FEITO EM FORMA  |  ETAPAS','Acompanhe receita bruta, custo e resultado estimado por fase.');
      const stageHeaders=['Etapa','Orçamentos','Bruto (R$)','Custos (R$)','Líquido (R$)'];
      stage.getRow(5).values=stageHeaders;excelDecorateHeader(stage,5);
      [34,18,22,22,22].forEach((width,i)=>stage.getColumn(i+1).width=width);
      STATUSES().forEach((st,i)=>{
        const row=stage.getRow(i+6),group=all.filter(q=>q.status===st.id);
        row.values=[st.label,
          {formula:`COUNTIF(${ref('M')},A${i+6})`,result:group.length},
          {formula:`SUMIF(${ref('M')},A${i+6},${ref('I')})`,result:group.reduce((n,q)=>n+totalOf(q),0)},
          {formula:`SUMIF(${ref('M')},A${i+6},${ref('J')})`,result:group.reduce((n,q)=>n+costOf(q),0)},
          {formula:`C${i+6}-D${i+6}`,result:group.reduce((n,q)=>n+netOf(q),0)}];
        row.height=26;
        row.eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:i%2?excelCream:'FFFFFFFF'}};c.font={name:'Aptos',size:11,color:{argb:excelInk}};});
        [3,4,5].forEach(c=>row.getCell(c).numFmt=excelMoney);
      });
      excelTitle(help,'FEITO EM FORMA  |  LEIA-ME',onlyFiltered?'Extração dos orçamentos conforme filtros da tela.':'Como usar seu arquivo de backup financeiro.');
      help.getColumn('A').width=110;
      const tips=[
        '1. Orcamentos: cada linha representa um pedido. Filtre por cliente, prazo ou etapa no cabeçalho.',
        '2. Altere quantidade, venda unitária ou custo unitário para recalcular bruto, custo e líquido no Excel.',
        '3. Resultado líquido estimado = valor bruto − custo total de fabricação. Margem = líquido / bruto.',
        '4. O resultado não desconta impostos, taxas, frete ou outras despesas não incluídas no custo unitário.',
        '5. Resumo Financeiro e Por Etapa consolidam automaticamente os valores das linhas presentes neste arquivo.',
        '6. Este XLSX também pode ser IMPORTADO no Planner: Importar dados → selecione o arquivo .xlsx.',
        '7. Na importação, pedidos com o mesmo ID já presentes na conta são ignorados; não substitui registros existentes.',
        '8. Caso edite fórmulas no Excel, o Planner recalcula os valores a partir da quantidade, venda e custo unitário.',
        '9. Guarde o arquivo em local seguro: ele contém dados dos seus clientes e os custos de fabricação.',
        '10. Backup JSON separado continua disponível para preservar o histórico completo e garantir a restauração.',
        '11. Propostas da calculadora mantêm seus totais exatos no Excel e têm itens detalhados na aba Itens Calculadora.'
      ];
      tips.forEach((t,i)=>{const c=help.getCell(`A${i+6}`);c.value=t;c.font={name:'Aptos',size:11,color:{argb:excelInk}};help.getRow(i+6).height=25;});
      const buffer=await wb.xlsx.writeBuffer();
      const period=$('completionMonthFilter').value?`-${$('completionMonthFilter').value}`:'';
      const suffix=fileTag||(onlyFiltered?`filtrados-${$('statusFilter').value}${period}-${todayYmd()}`:`backup-financeiro-${todayYmd()}`);
      fileDownload(buffer,`feito-em-forma-${suffix}.xlsx`,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      toast(`Excel ${fileTag?'do mês':onlyFiltered?'filtrado':'financeiro'} gerado com ${exportedQuotes.length} orçamento(s).`);
      return true;
    }catch(error){console.error(error);toast(`Erro ao criar o Excel: ${error.message}`,true);return false;}
  }
  function exportFilteredXlsx(){
    if(currentView!=='list')return;
    const items=filteredQuotes();
    if(!items.length){toast('Nenhum orçamento corresponde aos filtros. Ajuste os filtros antes de extrair.',true);return;}
    exportExcel(items);
  }
  function getCellValue(cell){
    const raw=cell?.value;
    if(raw==null)return '';
    if(raw instanceof Date)return raw;
    if(typeof raw==='object'){
      if(raw.result!==undefined && raw.result!==null)return raw.result;
      if(typeof raw.text==='string')return raw.text;
      if(Array.isArray(raw.richText))return raw.richText.map(x=>x.text).join('');
      return '';
    }
    return raw;
  }
  function excelText(v){return v instanceof Date ? v.toLocaleDateString('pt-BR') : String(v??'').trim();}
  function excelDateToYmd(v){if(v instanceof Date && !Number.isNaN(v.getTime()))return `${v.getFullYear()}-${String(v.getMonth()+1).padStart(2,'0')}-${String(v.getDate()).padStart(2,'0')}`;return csvDate(v);}
  function excelTimestamp(v){if(v instanceof Date&&!Number.isNaN(v.getTime()))return v.toISOString();return String(v??'').trim();}
  async function parseImportedExcel(file){
    if(!window.ExcelJS?.Workbook)throw new Error('A biblioteca Excel não carregou. Recarregue a página e tente novamente.');
    const book=new window.ExcelJS.Workbook();await book.xlsx.load(await file.arrayBuffer());
    let work=null,headerIndex=0,heads=[];
    const candidates=[book.getWorksheet('Orcamentos'),...book.worksheets].filter(Boolean);
    for(const ws of candidates){
      for(let i=1;i<=Math.min(ws.rowCount,12);i++){
        const values=ws.getRow(i).values.slice(1).map(x=>normalize(excelText(x&&typeof x==='object'&&!(x instanceof Date)&&x.text?x.text:x)).replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim());
        if(values.includes('cliente')&&(values.includes('produto')||values.includes('produto servico'))){work=ws;headerIndex=i;heads=values;break;}
      }
      if(work)break;
    }
    if(!work)throw new Error('Não encontrei as colunas Cliente e Produto na planilha XLSX.');
    const cols={};Object.entries(fieldAliases).forEach(([key,aliases])=>{const i=heads.findIndex(h=>aliases.includes(h));if(i>=0)cols[key]=i+1;});
    const pick=(row,key)=>cols[key] ? getCellValue(row.getCell(cols[key])):'';
    const imported=[];
    work.eachRow((row,i)=>{
      if(i<=headerIndex)return;
      const client=excelText(pick(row,'client')),product=excelText(pick(row,'product'));
      if(!client||!product)return;
      const quantity=safeQuantity(pick(row,'quantity'));
      const unitPrice=cols.unitPrice?parseMoney(pick(row,'unitPrice')):parseMoney(pick(row,'total'))/quantity;
      const unitCost=cols.unitCost?parseMoney(pick(row,'unitCost')):parseMoney(pick(row,'costTotal'))/quantity;
      const paymentStatus=csvPayment(excelText(pick(row,'paymentStatus')));
      const paidAmount=paymentStatus==='pago'?quantity*unitPrice:parseMoney(pick(row,'paidAmount'));
      let history=[];
      try{const h=JSON.parse(excelText(pick(row,'history')));if(Array.isArray(h))history=h;}catch(_){}
      imported.push(sanitizeQuote({
        id:isUuid(excelText(pick(row,'id')))?excelText(pick(row,'id')):uid(),
        code:excelText(pick(row,'code')),client,phone:excelText(pick(row,'phone')),email:excelText(pick(row,'email')),
        product,quantity,unitPrice,unitCost,status:csvStatus(excelText(pick(row,'status'))),priority:csvPriority(excelText(pick(row,'priority'))),
        dueDate:excelDateToYmd(pick(row,'dueDate')),followUpDate:excelDateToYmd(pick(row,'followUpDate')),
        paymentStatus,paidAmount,notes:excelText(pick(row,'notes')),
        createdAt:excelTimestamp(pick(row,'createdAt')),updatedAt:excelTimestamp(pick(row,'updatedAt')),history
      }));
    });
    if(!imported.length)throw new Error('Não encontrei orçamentos válidos na planilha XLSX.');
    return imported;
  }
  function parseCSV(text){
    const input=text.replace(/^\ufeff/,'');
    const firstLine=input.split(/\r?\n/,1)[0];
    const count=c=>(firstLine.match(new RegExp(`\\${c}`,'g'))||[]).length;
    const separator=count(';')>=count(',')?';':',';
    const rows=[];let row=[],cell='',inside=false;
    for(let i=0;i<input.length;i++){
      const c=input[i];
      if(c==='"'){if(inside&&input[i+1]==='"'){cell+='"';i++;}else inside=!inside;}
      else if(c===separator&&!inside){row.push(cell);cell='';}
      else if((c==='\r'||c==='\n')&&!inside){if(c==='\r'&&input[i+1]==='\n')i++;row.push(cell);if(row.some(x=>x.trim()))rows.push(row);row=[];cell='';}
      else cell+=c;
    }
    row.push(cell);if(row.some(x=>x.trim()))rows.push(row);
    return rows;
  }
  function csvDate(raw){
    const value=String(raw||'').trim();
    if(/^\d{2}\/\d{2}\/\d{4}$/.test(value)){const [d,m,y]=value.split('/');return validDate(`${y}-${m}-${d}`);}
    return validDate(value);
  }
  function csvStatus(s){
    const v=normalize(s).replace(/[^a-z0-9 ]/g,' ');
    if(v.includes('stand')||v.includes('pausado'))return 'standby';
    if(v.includes('finaliz')||v.includes('entregue')||v.includes('concluid'))return 'finalizado';
    if(v.includes('pagamento')||v.includes('receber'))return 'pagamento';
    if(v.includes('embal')||v.includes('empacot'))return 'embalagem';
    if(v.includes('produ'))return 'producao';
    if(v.includes('aprova')||v.includes('aceito'))return 'aprovado';
    if(v.includes('envia')||v.includes('cliente')||v.includes('proposta'))return 'enviado';
    return 'a_fazer';
  }
  function csvPriority(s){const v=normalize(s);return v.includes('alta')||v.includes('urgent')?'alta':v.includes('baix')?'baixa':'media';}
  function csvPayment(s){const v=normalize(s);if(v.includes('parcial')||v.includes('sinal'))return 'parcial';if(v.includes('pago')||v.includes('recebido'))return 'pago';if(v.includes('pendente')||v.includes('aguard'))return 'pendente';return 'nao_informado';}
  const fieldAliases={
    client:['cliente','nome do cliente','nome','comprador','customer'],
    phone:['whatsapp','telefone','celular','contato'],email:['e mail','email'],
    product:['produto','produto servico','produto / servico','descricao','pedido','peca','servico','item'],
    quantity:['quantidade','qtd','qtde','unidades'],unitPrice:['valor unitario','preco unitario','venda unitaria r','valor','preco'],
    unitCost:['custo unitario','custo unitario r','custo por unidade','custo de fabricacao por peca','custo de fabricacao','custo de producao'],
    costTotal:['custo total','custo total r'],id:['id do registro'],history:['historico json'],
    createdAt:['criado em'],updatedAt:['atualizado em'],
    total:['valor total','valor bruto','valor bruto r','total','valor do pedido'],status:['etapa','status','situacao','fase'],
    priority:['prioridade'],dueDate:['prazo','prazo entrega','data entrega','entrega','data de entrega'],
    followUpDate:['proximo contato','retorno','follow up','data retorno'],
    paymentStatus:['situacao do pagamento','status pagamento','pagamento'],
    paidAmount:['valor recebido','pago','recebido'],notes:['observacoes','obs','detalhes'],code:['codigo','numero','id']
  };
  function parseImportedCSV(data){
    const rows=parseCSV(data);if(rows.length<2)throw new Error('O CSV está vazio ou não possui linhas de dados.');
    const headings=rows[0].map(v=>normalize(v).replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim());
    const cols={};Object.entries(fieldAliases).forEach(([key,aliases])=>{const idx=headings.findIndex(v=>aliases.some(a=>v===a));if(idx>=0)cols[key]=idx;});
    if(cols.client===undefined||cols.product===undefined)throw new Error('A planilha precisa ter as colunas Cliente e Produto. Baixe o modelo CSV.');
    const val=(row,key)=>cols[key]===undefined?'':String(row[cols[key]]||'').trim();
    const result=[];
    rows.slice(1).forEach(row=>{
      const client=val(row,'client'),product=val(row,'product');if(!client||!product)return;
      const quantity=safeQuantity(val(row,'quantity'));
      const unitPrice=cols.unitPrice!==undefined?parseMoney(val(row,'unitPrice')):parseMoney(val(row,'total'))/quantity;
      const paymentStatus=csvPayment(val(row,'paymentStatus'));
      result.push(sanitizeQuote({id:uid(),code:val(row,'code'),client,phone:val(row,'phone'),email:val(row,'email'),product,quantity,unitPrice,unitCost:cols.unitCost!==undefined?parseMoney(val(row,'unitCost')):parseMoney(val(row,'costTotal'))/quantity,status:csvStatus(val(row,'status')),priority:csvPriority(val(row,'priority')),dueDate:csvDate(val(row,'dueDate')),followUpDate:csvDate(val(row,'followUpDate')),paymentStatus,paidAmount:paymentStatus==='pago'?quantity*unitPrice:parseMoney(val(row,'paidAmount')),notes:val(row,'notes'),history:[]}));
    });
    if(!result.length)throw new Error('Não encontrei linhas válidas com cliente e produto.');
    return result;
  }
  async function onImportFile(e){
    pendingImport=null;pendingModules=null;$('confirmImport').disabled=true;
    const file=e.target.files?.[0];if(!file){$('importInfo').textContent='Nenhum arquivo selecionado.';return;}
    try{
      if(file.size>8*1024*1024)throw new Error('Arquivo muito grande. Limite de 8 MB.');
      const isExcel=file.name.toLowerCase().endsWith('.xlsx');
      const text=isExcel?'':await file.text();let imported=[];
      if(isExcel)imported=await parseImportedExcel(file);
      else if(file.name.toLowerCase().endsWith('.json')){
        const parsed=JSON.parse(text),values=Array.isArray(parsed)?parsed:parsed.quotes;
        if(!Array.isArray(values))throw new Error('O JSON não contém uma lista de orçamentos válida.');
        imported=values.map(sanitizeQuote).filter(q=>q.client&&q.product);
        if(parsed.modules&&typeof parsed.modules==='object')pendingModules=parsed.modules;
      }else if(file.name.toLowerCase().endsWith('.csv'))imported=parseImportedCSV(text);
      else throw new Error('Selecione um arquivo .xlsx, .json ou .csv.');
      const extras=pendingModules?Object.keys(MODULE_COLUMNS).reduce((n,t)=>n+(pendingModules[t]?.length||0),0):0;
      if(!imported.length&&!extras)throw new Error('O arquivo não contém orçamentos válidos.');
      pendingImport=imported;$('confirmImport').disabled=false;
      $('importInfo').textContent=`✓ ${file.name} — ${imported.length} orçamento(s)${extras?` e ${extras} registro(s) de produtos, estoque e financeiro`:''} no arquivo. O que já existe na conta não será alterado.`;
    }catch(error){$('importInfo').textContent=`Erro: ${error.message}`;toast(error.message,true);}
  }
  async function importQuotes(entries){
    if(!entries?.length)return {added:0,skipped:0,failed:0};
    let added=0,skipped=0,failed=0;
    const knownIds=new Set(quotes.map(q=>q.id));
    const knownCodes=new Set(quotes.map(q=>q.code));
    const payload=[];
    for(const entry of entries){
      const q=sanitizeQuote(entry);
      if(isUuid(q.id)&&knownIds.has(q.id)){skipped++;continue;}
      if(!isUuid(q.id))q.id=uid();
      if(!q.code || knownCodes.has(q.code))q.code=`FF-${new Date().getFullYear()}-${q.id.slice(0,8).toUpperCase()}`;
      while(knownCodes.has(q.code))q.code=`FF-${new Date().getFullYear()}-${uid().slice(0,8).toUpperCase()}`;
      knownCodes.add(q.code);knownIds.add(q.id);payload.push(toRow(q,true));
    }
    const success=await withWrite(async()=>{
      for(let i=0;i<payload.length;i+=75){
        const batch=payload.slice(i,i+75);
        const {error}=await db.from('quotes').insert(batch);
        if(error){failed+=batch.length;throw new Error(`Importação interrompida após ${added} registros: ${dbError(error)}`);}
        added+=batch.length;
      }
    });
    if(!success && !failed)failed=1;
    toast(`Importação: ${added} adicionado(s), ${skipped} já existente(s)${failed?', verifique falhas acima':''}.`,!!failed);
    return {added,skipped,failed};
  }
  async function confirmImport(){
    if(!pendingImport)return;
    const imported=pendingImport,modules=pendingModules;
    $('confirmImport').disabled=true;
    try{const result=await importQuotes(imported);
      if(result?.failed===0&&modules){const restored=await restoreModules(modules);toast(`Importação concluída: ${result.added} orçamento(s) e ${restored} outro(s) registro(s) adicionados. ${result.skipped} orçamento(s) já existiam.`);pendingModules=null;}
      if(result?.failed===0){pendingImport=null;closeOverlay('importOverlay');$('importFile').value='';}}
    catch(error){toast(dbError(error),true);console.error(error);}
    finally{$('confirmImport').disabled=false;}
  }
  function updateLegacyBanner(){
    const old=loadQuotes();
    const count=old.filter(q=>!quotes.some(v=>v.id===q.id)).length;
    $('legacyBanner').hidden=!(activeUser && count>0);
    $('legacyCount').textContent=`Encontramos ${count} orçamento(s) da versão anterior neste navegador. Você pode copiá-los para sua conta online sem apagar os originais.`;
  }
  async function migrateLegacy(){
    const old=loadQuotes();
    if(!old.length){toast('Não há registros antigos neste navegador.',true);return;}
    await importQuotes(old);
  }
  function showAuth(mode='login',message=''){
    authMode=mode;
    $('authGate').hidden=false;$('appShell').hidden=true;$('configGate').hidden=true;
    $('authTitle').textContent={login:'Acesse seu Planner',reset:'Recuperar senha',recovery:'Definir nova senha'}[mode];
    $('authSubtitle').textContent={login:'Todos os seus orçamentos, em qualquer dispositivo.',reset:'Enviaremos um link para seu e-mail.',recovery:'Escolha uma senha segura para sua conta.'}[mode];
    $('authPasswordWrap').hidden=mode==='reset';
    $('authEmailWrap').hidden=mode==='recovery';
    $('authAction').textContent={login:'Entrar',reset:'Enviar link de recuperação',recovery:'Atualizar senha'}[mode];
    $('authModeLinks').hidden=mode==='recovery';
    $('authMessage').textContent=message;
    $('authMessage').hidden=!message;
    $('authPass').setAttribute('autocomplete',mode==='recovery'?'new-password':'current-password');
    $('authPass').required=mode!=='reset';
    $('authEmail').required=mode!=='recovery';
  }
  function showConfig(message=''){
    $('configGate').hidden=false;$('appShell').hidden=true;$('authGate').hidden=true;
    $('configMessage').textContent=message||'Conecte o Supabase preenchendo o arquivo config.js e executando o SQL fornecido.';
  }
  async function authSubmit(e){
    e.preventDefault();
    if(!db)return;
    const email=$('authEmail').value.trim(),password=$('authPass').value;
    $('authAction').disabled=true;$('authMessage').hidden=true;
    try{
      let result;
      if(authMode==='login')result=await db.auth.signInWithPassword({email,password});
      if(authMode==='reset')result=await db.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});
      if(authMode==='recovery')result=await db.auth.updateUser({password});
      if(result?.error)throw result.error;
      if(authMode==='reset')showAuth('login','Enviamos um link de recuperação, se o e-mail estiver cadastrado. Confira sua caixa de entrada.');
      if(authMode==='recovery'){recovering=false;showAuth('login','Senha atualizada. Você já pode entrar.');await db.auth.signOut();}
    }catch(err){$('authMessage').textContent=dbError(err);$('authMessage').hidden=false;}
    finally{$('authAction').disabled=false;}
  }
  async function routeAuth(event,session){
    if(event==='PASSWORD_RECOVERY'){recovering=true;showAuth('recovery');return;}
    if(recovering && session?.user)return;
    const user=session?.user||null;
    if(!user){
      activeUser=null;quotes=[];currentSessionUserId=null;calculatorFrameLoaded=false;pendingCalculatorSnapshot=null;$('calculatorFrame').src='about:blank';
      if(realtimeChannel){db.removeChannel(realtimeChannel);realtimeChannel=null;}
      showAuth('login');return;
    }
    if(user.id===currentSessionUserId){activeUser=user;return;}
    if(realtimeChannel){db.removeChannel(realtimeChannel);realtimeChannel=null;}
    currentSessionUserId=user.id;activeUser=user;
    customStatuses=[];coreStatusNames={};missingStatuses=[];refreshStatusMaps();
    restoreBoardSettings(user);populateStatusFilters();
    // A sessão guardada pode estar antiga: busca as colunas salvas por outro aparelho.
    db.auth.getUser().then(({data})=>{if(data?.user&&activeUser?.id===data.user.id){activeUser=data.user;restoreBoardSettings(data.user);render();}}).catch(()=>{});
    $('appShell').hidden=false;$('authGate').hidden=true;$('configGate').hidden=true;
    $('accountEmail').textContent=user.email||'Conta conectada';
    syncLabel('Conectando à nuvem...');
    if(currentView==='calculator')initCalculatorFrame();
    await refreshQuotes(true);
    if(activeUser?.id!==user.id)return;
    realtimeChannel=db.channel(`quotes-${user.id}`)
      .on('postgres_changes',{event:'*',schema:'public',table:'quotes',filter:`owner_id=eq.${user.id}`},scheduleRefresh)
      .subscribe();
  }
  async function startCloud(){
    const cfg=window.FEITO_SUPABASE||{};
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(cfg.url||'') || !cfg.publishableKey || /COLE|SUBSTITUA|SUA_CHAVE/.test(cfg.publishableKey)){
      showConfig();return;
    }
    if(!window.supabase?.createClient){showConfig('A biblioteca Supabase não carregou. Verifique sua conexão e recarregue a página.');return;}
    db=window.supabase.createClient(cfg.url.replace(/\/$/,''),cfg.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
    showAuth('login');
    db.auth.onAuthStateChange((event,session)=>{setTimeout(()=>routeAuth(event,session),0);});
    const {data,error}=await db.auth.getSession();
    if(error){showAuth('login',dbError(error));return;}
    await routeAuth('INITIAL_SESSION',data.session);
  }
  function initEvents(){
    document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.view==='history'){$('searchInput').value='';historyMonth='';}switchView(b.dataset.view);}));
    $('mobileStage').addEventListener('change',()=>{if(currentView==='board')renderBoard();});
    const closeMobileMenu=()=>{
      $('appShell').classList.remove('mobile-menu-open');
      $('mobileNavScrim').hidden=true;
      $('mobileMenuToggle').setAttribute('aria-expanded','false');
    };
    $('mobileMenuToggle').addEventListener('click',()=>{
      const opening=!$('appShell').classList.contains('mobile-menu-open');
      $('appShell').classList.toggle('mobile-menu-open',opening);
      $('mobileNavScrim').hidden=!opening;
      $('mobileMenuToggle').setAttribute('aria-expanded',String(opening));
    });
    $('mobileMenuClose').addEventListener('click',closeMobileMenu);
    $('mobileNavScrim').addEventListener('click',closeMobileMenu);
    $('appSidebar').addEventListener('click',event=>{if(event.target.closest('button'))closeMobileMenu();});
    document.querySelector('.mobile-shortcuts').addEventListener('click',event=>{if(event.target.closest('button'))closeMobileMenu();});
    let lastNarrow=window.innerWidth<=560;
    window.addEventListener('resize',()=>{
      if(window.innerWidth>850)closeMobileMenu();
      const narrow=window.innerWidth<=560;
      if(narrow!==lastNarrow){lastNarrow=narrow;if(currentView==='board')renderBoard();}
    });
    $('newQuoteTop').addEventListener('click',()=>openNew());$('newQuoteMobile').addEventListener('click',()=>openNew());
    $('searchInput').addEventListener('input',render);
    $('priorityFilter').addEventListener('change',render);$('deadlineFilter').addEventListener('change',render);
    $('statusFilter').addEventListener('change',()=>{$('completionMonthFilter').hidden=$('statusFilter').value!=='finalizado'||currentView!=='list';if($('statusFilter').value!=='finalizado')$('completionMonthFilter').value='';render();});
    $('completionMonthFilter').addEventListener('change',render);
    $('clearFilters').addEventListener('click',()=>{$('searchInput').value='';$('priorityFilter').value='all';$('deadlineFilter').value='all';$('statusFilter').value='all';$('completionMonthFilter').value='';$('completionMonthFilter').hidden=true;listGroup='all';render();});
    $('manageColumns').addEventListener('click',openColumnsManager);
    $('storeFinished').addEventListener('click',storeFinished);
    $('boardScroll').addEventListener('scroll',()=>{if(Math.abs($('boardView').scrollLeft-$('boardScroll').scrollLeft)>1)$('boardView').scrollLeft=$('boardScroll').scrollLeft;});
    $('boardView').addEventListener('scroll',()=>{if(Math.abs($('boardView').scrollLeft-$('boardScroll').scrollLeft)>1)$('boardScroll').scrollLeft=$('boardView').scrollLeft;});
    new ResizeObserver(syncBoardScroll).observe($('boardView'));
    $('workspace').addEventListener('click',e=>{if(e.target.closest('[data-open-history]'))openHistory();});
    $('monthNotice').addEventListener('click',e=>{
      const action=e.target.closest('[data-notice]')?.dataset.notice;if(!action)return;
      const month=$('monthNotice').dataset.month;
      if(action==='open')return openHistory(month);
      if(action==='export')return exportExcel(historyItems(month),`historico-${month}`);
      localStorage.setItem(noticeKey(),month);renderMonthNotice();
    });
    const historyPick=target=>{
      if(target.closest('[data-history-back]')){openHistory();return true;}
      if(target.closest('[data-history-export]')){exportExcel(historyItems(historyMonth),`historico-${historyMonth}`);return true;}
      const row=target.closest('tr[data-month],tr[data-id]');if(!row)return false;
      if(row.dataset.month)openHistory(row.dataset.month);else openDetail(row.dataset.id);
      return true;
    };
    $('historyView').addEventListener('click',e=>historyPick(e.target));
    $('historyView').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('tr'))historyPick(e.target);});
    $('columnForm').addEventListener('submit',saveColumnForm);
    $('columnCancelEdit').addEventListener('click',resetColumnForm);
    $('columnRows').addEventListener('click',e=>{
      const btn=e.target.closest('[data-column-action]');if(!btn)return;
      if(btn.dataset.columnAction==='edit')beginColumnEdit(btn.dataset.id);
      if(btn.dataset.columnAction==='delete')deleteCustomColumn(btn.dataset.id);
    });
    $('fQuantity').addEventListener('input',updateFormTotal);$('fUnitPrice').addEventListener('input',updateFormTotal);$('fUnitCost').addEventListener('input',updateFormTotal);
    $('quoteForm').addEventListener('submit',onSubmit);
    $('boardView').addEventListener('click',e=>{
      const next=e.target.closest('[data-advance]');
      if(next){const q=quotes.find(v=>v.id===next.dataset.advance);if(q){next.disabled=true;moveQuote(q.id,nextStage(q)).finally(()=>{next.disabled=false;});}return;}
      const add=e.target.closest('[data-add-status]');if(add){openNew(add.dataset.addStatus);return;}
      const card=e.target.closest('.quote-card');if(card)openDetail(card.dataset.id);
    });
    $('boardView').addEventListener('keydown',e=>{const card=e.target.closest('.quote-card');if(e.target.closest('button'))return;if(card&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openDetail(card.dataset.id);}});
    $('stats').addEventListener('click',e=>{
      const card=e.target.closest('[data-stat-stage]');if(!card)return;
      $('searchInput').value='';$('priorityFilter').value='all';$('deadlineFilter').value=card.dataset.statDeadline;
      listGroup=card.dataset.statGroup;
      $('statusFilter').value=card.dataset.statStage;$('completionMonthFilter').value=card.dataset.statMonth;switchView('list');
    });
    $('listTabs').addEventListener('click',e=>{
      const tab=e.target.closest('[data-group]');if(!tab)return;
      listGroup=tab.dataset.group;
      // O mês de finalização só faz sentido no grupo Finalizados.
      $('statusFilter').value=listGroup==='done'?'finalizado':'all';$('completionMonthFilter').value='';
      $('completionMonthFilter').hidden=listGroup!=='done';render();
    });
    $('filterToggle').addEventListener('click',()=>{const open=$('workspaceToolbar').classList.toggle('filters-open');$('filterToggle').setAttribute('aria-expanded',String(open));});
    $('detailBody').addEventListener('submit',e=>{if(e.target.id==='paymentForm'){e.preventDefault();registerPayment(formMoney($('paymentValue').value));}});
    $('detailBody').addEventListener('click',e=>{if(e.target.id==='paymentAll'){const q=quotes.find(v=>v.id===detailId);if(q)registerPayment(dueOf(q));}if(e.target.id==='detailReturn')returnToBoard();});
    $('detailBody').addEventListener('change',e=>{if(e.target.id==='detailStage')moveQuote(detailId,e.target.value).finally(renderDetail);if(e.target.id==='detailDone')saveCompletionDate(e.target.value);});
    $('detailEdit').addEventListener('click',()=>{const id=detailId;closeOverlay('detailOverlay');openEdit(id);});
    $('detailWhatsapp').addEventListener('click',whatsappCurrent);
    $('detailCopy').addEventListener('click',()=>{const q=quotes.find(v=>v.id===detailId);if(q)copyText(quoteMessage(q));});
    $('attention').addEventListener('click',e=>{
      const chip=e.target.closest('[data-deadline]');if(!chip)return;
      $('deadlineFilter').value=$('deadlineFilter').value===chip.dataset.deadline?'all':chip.dataset.deadline;
      if(currentView==='board')$('mobileStage').value='all';
      render();
    });
    $('fClient').addEventListener('change',suggestClient);$('fProduct').addEventListener('change',suggestProduct);
    $('payHalf').addEventListener('click',()=>quickPayment(.5));$('payAll').addEventListener('click',()=>quickPayment(1));
    $('fPaidAmount').addEventListener('input',()=>{if(formMoney($('fPaidAmount').value)>0&&['nao_informado','pendente'].includes($('fPayment').value))$('fPayment').value='parcial';updateFormTotal();});
    $('fPayment').addEventListener('change',()=>{if(['nao_informado','pendente'].includes($('fPayment').value))$('fPaidAmount').value='';updateFormTotal();});
    window.addEventListener('beforeunload',e=>{if(formDirty())e.preventDefault();});
    let draggedId=null;
    $('boardView').addEventListener('dragstart',e=>{const card=e.target.closest('.quote-card');if(!card)return;draggedId=card.dataset.id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',draggedId);card.classList.add('dragging');});
    $('boardView').addEventListener('dragend',()=>{draggedId=null;document.querySelectorAll('.board-column').forEach(c=>c.classList.remove('drag-over'));});
    $('boardView').addEventListener('dragover',e=>{const col=e.target.closest('.board-column');if(!col)return;e.preventDefault();e.dataTransfer.dropEffect='move';document.querySelectorAll('.board-column').forEach(c=>c.classList.toggle('drag-over',c===col));});
    $('boardView').addEventListener('drop',e=>{const col=e.target.closest('.board-column');if(!col)return;e.preventDefault();const id=draggedId||e.dataTransfer.getData('text/plain');draggedId=null;moveQuote(id,col.dataset.status);document.querySelectorAll('.board-column').forEach(c=>c.classList.remove('drag-over'));});
    $('listView').addEventListener('click',e=>{const sort=e.target.closest('[data-sort]');if(sort){const key=sort.dataset.sort;listSort=listSort.key===key?(listSort.dir>0?{key,dir:-1}:{key:'',dir:1}):{key,dir:1};renderList();return;}if(e.target.id==='emptyNew')openNew();else{const row=e.target.closest('[data-id]');if(row)openDetail(row.dataset.id);}});
    $('listView').addEventListener('keydown',e=>{const tr=e.target.closest('[data-id]');if(tr&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openDetail(tr.dataset.id);}});
    document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>requestClose(b.dataset.close)));
    document.querySelectorAll('.modal-overlay').forEach(modal=>modal.addEventListener('click',e=>{if(e.target===modal&&modal.id!=='confirmOverlay')requestClose(modal.id);}));
    $('deleteQuote').addEventListener('click',()=>{
      const q=quotes.find(q=>q.id===editingId);if(!q)return;
      askConfirm('Excluir este orçamento?',`O pedido ${q.code} de ${q.client} será excluído permanentemente também na nuvem.`,async()=>{
        const success=await withWrite(async()=>{
          const {data,error}=await db.from('quotes').delete().eq('id',q.id).eq('owner_id',activeUser.id)
            .eq('updated_at',editingVersion).select('id').maybeSingle();
          if(error)throw error;
          if(!data)throw new Error('Este pedido mudou em outro dispositivo. Atualize e tente novamente.');
        });
        if(success){closeOverlay('quoteOverlay');toast('Orçamento excluído da nuvem.');}
      });
    });
    $('duplicateQuote').addEventListener('click',duplicateCurrent);
    $('copyQuote').addEventListener('click',()=>{const q=quotes.find(q=>q.id===editingId);if(q)copyText(quoteMessage(q));});
    $('whatsappQuote').addEventListener('click',whatsappCurrent);
    $('exportXlsx').addEventListener('click',exportExcel);
    $('exportFilteredXlsx').addEventListener('click',exportFilteredXlsx);
    $('exportJson').addEventListener('click',exportBackup);$('exportCsv').addEventListener('click',exportCSV);
    $('importButton').addEventListener('click',()=>{pendingImport=null;$('importFile').value='';$('importInfo').textContent='Nenhum arquivo selecionado.';$('confirmImport').disabled=true;openOverlay('importOverlay');});
    $('importFile').addEventListener('change',onImportFile);$('downloadTemplate').addEventListener('click',downloadTemplate);
    $('confirmImport').addEventListener('click',confirmImport);
    $('migrateLegacy').addEventListener('click',migrateLegacy);
    $('refreshCloud').addEventListener('click',()=>refreshQuotes(true));
    $('signOut').addEventListener('click',async()=>{if(!db)return;await db.auth.signOut();});
    $('editInCalculator').addEventListener('click',editQuoteInCalculator);
    window.addEventListener('message',onCalculatorMessage);
    $('calculatorFrame').addEventListener('load',()=>{calculatorFrameLoaded=$('calculatorFrame').src!=='about:blank';if(calculatorFrameLoaded&&pendingCalculatorSnapshot){applyCalculatorSnapshot(pendingCalculatorSnapshot);pendingCalculatorSnapshot=null;}});
    $('authForm').addEventListener('submit',authSubmit);
    $('authLogin').addEventListener('click',()=>showAuth('login'));
    $('authReset').addEventListener('click',()=>showAuth('reset'));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshQuotes();});
    window.addEventListener('online',()=>refreshQuotes(true));
    setInterval(()=>{if(!document.hidden)refreshQuotes();},45000);
    $('cancelConfirm').addEventListener('click',()=>{pendingConfirm=null;closeOverlay('confirmOverlay');});
    $('acceptConfirm').addEventListener('click',()=>{const fn=pendingConfirm;pendingConfirm=null;closeOverlay('confirmOverlay');if(fn)fn();});
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape'){closeMobileMenu();if(!$('confirmOverlay').hidden){$('cancelConfirm').click();return;}const open=document.querySelector('.modal-overlay:not([hidden])');if(open)requestClose(open.id);return;}
      if(document.querySelector('.modal-overlay:not([hidden])'))return;
      const typing=/input|textarea|select/i.test(e.target?.tagName||'')||e.target.isContentEditable;
      if(!typing&&e.key.toLowerCase()==='n'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();openNew();}
      if(!typing&&e.key==='/'){e.preventDefault();$('searchInput').focus();}
    });
  }
  function applyTheme(theme){
    document.documentElement.dataset.theme=theme;
    $('themeToggle').querySelector('span:last-child').textContent=theme==='dark'?'Usar tema claro':'Usar tema escuro';
    document.querySelector('meta[name=theme-color]').content=theme==='dark'?'#000000':'#f5f5f7';
    try{const frame=$('calculatorFrame').contentDocument;if(frame?.documentElement)frame.documentElement.dataset.theme=theme;}catch(_){}
  }
  function init(){
    applyTheme(document.documentElement.dataset.theme||'light');
    $('themeToggle').addEventListener('click',()=>{const theme=document.documentElement.dataset.theme==='dark'?'light':'dark';applyTheme(theme);try{localStorage.setItem('fef_theme',theme);}catch(_){}});
    $('today').textContent=new Date().toLocaleDateString('pt-BR',{day:'2-digit',month:'long',year:'numeric'});
    $('fStatus').innerHTML=STATUSES().map(s=>`<option value="${s.id}">${s.label}</option>`).join('');
    populateStatusFilters();
    $('mobileStage').value='all';
    initEvents();switchView('board');
    startCloud().catch(e=>showConfig(dbError(e)));
    if('serviceWorker'in navigator && window.location.protocol==='https:')navigator.serviceWorker.register('./service-worker.js').catch(()=>{});
  }
  // Integração opcional com os módulos extras. Mantém o login e a tabela
  // original de orçamentos do Planner como fonte única de autenticação.
  window.FeitoPlannerBridge = {
    client: () => db,
    user: () => activeUser,
    quotes: () => quotes.slice(),
    newQuote: () => openNew(),
    openQuote: id => openDetail(id),
    isCommitted: status => COMMITTED.has(status),
    stageLabel: status => statusById[status]?.label||status,
    assistantStages: () => STATUSES().map(({id,label})=>({id,label})),
    today: todayYmd,
    closedMonth: q => q.status==='finalizado'?localMonth(completedAt(q)):'',
    orderInfo: q => ({total:totalOf(q),paid:paidOf(q),due:dueOf(q),cost:costOf(q),net:netOf(q),late:!!isLate(q),followup:!!followupDue(q),payment:paymentInfo(q).label}),
    // Alteração pedida ao agente e confirmada pela pessoa. Mesma proteção das telas: se o pedido
    // mudou em outro aparelho desde que o cartão apareceu, nada é gravado.
    agentUpdate: async (id,expectedAt,patch) => {
      const q=quotes.find(v=>v.id===id);
      if(!q||q.updatedAt!==expectedAt)throw new Error('O pedido mudou depois que este cartão apareceu. Nada foi gravado.');
      const allowed=['status','paidAmount','paymentStatus','dueDate','followUpDate','priority','phone','notes'];
      const changes=Object.fromEntries(Object.entries(patch).filter(([k])=>allowed.includes(k)));
      const moved=changes.status&&changes.status!==q.status;
      if(moved&&!statusById[changes.status])throw new Error('Esta etapa não existe mais.');
      const history=moved?[...(q.history||[]),{at:nowIso(),from:q.status,to:changes.status}].slice(-40):q.history;
      const ok=await withWrite(()=>writeQuote(sanitizeQuote({...q,...changes,history}),q.updatedAt));
      if(!ok)throw new Error('O banco não confirmou a alteração. Nada foi gravado.');
    },
    assistantOpenSaved: code => {const q=quotes.find(x=>x.code===code);switchView('board');if(q)openDetail(q.id);},
    assistantSave: async draft => {
      if(!activeUser||!db)throw new Error('Faça login no Planner para salvar o pedido.');
      if(!draft||typeof draft!=='object'||!Array.isArray(draft.items)||draft.items.length<1||draft.items.length>60)throw new Error('Confira a lista de itens.');
      const client=String(draft.client||'').trim().slice(0,100);
      const phone=String(draft.phone||'').replace(/[^\d+]/g,'').slice(0,25);
      if(!client)throw new Error('Informe o nome do cliente.');
      const items=draft.items.map(i=>{
        const quantity=Number(i.quantity),price=Number(i.unitPrice),production=Number(i.production);
        if(!String(i.name||'').trim()||!Number.isInteger(quantity)||quantity<1||quantity>100000||![price,production].every(Number.isFinite)||price<=0||price>1e9||production<0||production>1e9)throw new Error('Revise quantidades, preços e custos de cada item.');
        return {id:uid(),name:String(i.name).slice(0,120),quantity,unitPrice:moneyRound(price),production:moneyRound(production),description:String(i.description||'').slice(0,180),materialType:String(i.materialType||'PLA').slice(0,60),commissionRate:0,feeFixed:0,channel:'direta',sourceProductId:String(i.sourceProductId||'').slice(0,100),productFields:{prod_nome:String(i.name).slice(0,120),prod_quantidade:String(quantity),prod_preco_manual:String(price)}};
      });
      const qty=items.reduce((sum,i)=>sum+i.quantity,0);
      if(qty>1000000)throw new Error('Quantidade total acima do limite.');
      const revenue=moneyRound(items.reduce((sum,i)=>sum+i.quantity*i.unitPrice,0));
      const cost=moneyRound(items.reduce((sum,i)=>sum+i.quantity*i.production,0));
      if(revenue>1e12||cost>1e12)throw new Error('O valor total ultrapassa o limite permitido.');
      const now=nowIso(),d=new Date();
      const pad=n=>String(n).padStart(2,'0');
      const day=`${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}`;
      let code='';
      for(let n=0;n<10;n++){
        const suffix=Math.floor(Math.random()*1e6).toString().padStart(6,'0');
        const candidate=`FF-${day}-${suffix}`;
        if(!quotes.some(q=>q.code===candidate)){code=candidate;break;}
      }
      if(!code)throw new Error('Não foi possível gerar o número do pedido.');
      const stage=validStatus(draft.status||'a_fazer');
      const itemSummary=items.length===1?items[0].name:`${items.length} produtos: ${items.slice(0,3).map(i=>i.name).join(', ')}`;
      const note=[`Importado pelo Assistente de Pedidos`,...items.map(i=>`${i.quantity}x ${i.name}${i.description?' ('+i.description+')':''}`),draft.notes?`Observações: ${String(draft.notes).slice(0,600)}`:''].filter(Boolean).join(' | ').slice(0,1800);
      const candidate=sanitizeQuote({id:uid(),code,client,phone,product:itemSummary.slice(0,180),quantity:qty,unitPrice:Math.ceil(revenue/qty*100-1e-8)/100,unitCost:Math.ceil(cost/qty*100-1e-8)/100,status:stage,priority:'media',paymentStatus:'pendente',paidAmount:0,notes:note,createdAt:now,updatedAt:now,history:[{at:now,from:'',to:stage}],calculatorData:{version:1,ref:code,source:'assistente',items,fields:{cliente_nome:client,cliente_telefone:phone,orc_desconto:'0',orc_frete:'0',orc_custo_frete:'0',orc_prazo:'',orc_pagamento:'',orc_observacoes:String(draft.notes||'').slice(0,600)},totals:{revenue,cost}}});
      const ok=await withWrite(()=>writeQuote(candidate));
      if(!ok)throw new Error('O Supabase não confirmou o salvamento. Confira a conexão e tente novamente.');
      return {code,total:revenue,cost,profit:moneyRound(revenue-cost)};
    },

    newQuoteFromProduct: product => {
      switchView('board');
      openNew();
      $('fProduct').value=String(product.name||'');
      $('fUnitPrice').value=formatMoneyInput(Number(product.price)||0);
      $('fQuantity').value='1';
      updateFormTotal();
    }
  };
  init();
})();
