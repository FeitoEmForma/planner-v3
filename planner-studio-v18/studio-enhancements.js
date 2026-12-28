/* Feito em Forma Studio dentro do Planner original.
 * Mantém o login Supabase já existente e a identidade visual do Planner.
 */
(function () {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const host = $('#studioExtraContent');
  const container = $('#studioExtraWorkspace');
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const brl = value => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(value)||0);
  const qty = value => new Intl.NumberFormat('pt-BR',{maximumFractionDigits:3}).format(Number(value)||0);
  const num = value => Number(value)||0;
  const dateToday = () => {
    const d = new Date(), n = value => String(value).padStart(2,'0');
    return d.getFullYear()+'-'+n(d.getMonth()+1)+'-'+n(d.getDate());
  };
  const bridge = window.FeitoPlannerBridge;
  const TABLES = Object.freeze({inventory:'studio_inventory',finance:'studio_finance',catalog:'studio_products'});
  const names = {
    inventory:['Estoque','Estoque.','Filamentos, insumos e peças prontas.'],
    finance:['Financeiro','Financeiro.','Quem falta pagar, o que entrou e o que saiu.']
  };
  const fields = {
    inventory:[
      ['name','Nome do item','text',true],
      ['type','Tipo','select',false,['Filamento','Insumo','Produto pronto','Embalagem','Outro']],
      ['quantity','Quantidade disponível','number',true],
      ['unit','Unidade','select',false,['un','kg','g','m','rolo','caixa']],
      ['min_quantity','Estoque mínimo','number',true],
      ['cost','Custo unitário (R$)','number',true],
      ['notes','Observações','textarea',false]
    ],
    finance:[
      ['description','Descrição da movimentação','text',true],
      ['type','Tipo','select',true,[['income','Receita'],['expense','Despesa']]],
      ['amount','Valor (R$)','number',true],
      ['date','Data','date',true],
      ['category','Categoria','select',false,['Venda','Filamento','Energia','Embalagem','Manutenção','Transporte','Outros']],
      ['notes','Observações','textarea',false]
    ]
  };
  let current = '', currentUser = '', currentLoad = 0, editing = null, saving = false, inventoryCatalogProductId = null, updateDebounce;
  let stockSearch='', stockFilter='all', cashMonth='';
  const rows = {inventory:[],finance:[],catalog:[]};
  let toastTimer;
  function notify(message,error=false) {
    const el=$('#toast');
    clearTimeout(toastTimer);
    el.textContent=String(message);
    el.classList.toggle('error',error);
    el.classList.add('show');
    toastTimer=setTimeout(()=>el.classList.remove('show'),5000);
  }
  function db() { return bridge?.client?.(); }
  function user() { return bridge?.user?.(); }
  function resetView() {
    if (!current) return;
    ++currentLoad;current='';container.hidden=true;
    document.querySelectorAll('[data-studio-view]').forEach(el=>el.classList.remove('active'));
  }
  async function show(view) {
    if(!names[view])return;
    if(!user()||!db()){notify('Entre na sua conta para abrir este módulo.',true);return;}
    const userId=user().id;
    if(currentUser!==userId){currentUser=userId;stockSearch='';stockFilter='all';cashMonth='';for(const k of Object.keys(rows))rows[k]=[];}
    current=view;editing=null;inventoryCatalogProductId=null;
    document.querySelectorAll('[data-view]').forEach(el=>el.classList.remove('active'));
    document.querySelectorAll('[data-studio-view]').forEach(el=>el.classList.toggle('active',el.dataset.studioView===view));
    container.hidden=false;
    $('#workspace').hidden=true;
    $('#calculatorWorkspace').hidden=true;
    $('#assistantWorkspace').hidden=true;
    $('#stats').hidden=true;
    $('#attention').hidden=true;
    $('#breadcrumbTitle').textContent=names[view][0];
    $('#pageTitle').innerHTML=names[view][1].slice(0,-1)+'<span class="heading-period">.</span>';
    $('#pageSubtitle').textContent=names[view][2];
    host.innerHTML='<div class="studio-loading">Buscando dados da sua conta...</div>';
    const run=++currentLoad;
    try {
      const response=await db().from(TABLES[view]).select('*').eq('owner_id',userId).order('created_at',{ascending:false}).limit(1000);
      if(response.error)throw response.error;
      if(run!==currentLoad||current!==view||user()?.id!==userId)return;
      rows[view]=response.data||[];
      if(view==='inventory'){
        const products=await db().from(TABLES.catalog).select('*').eq('owner_id',userId).order('created_at',{ascending:false}).limit(1000);
        if(products.error)throw products.error;
        rows.catalog=products.data||[];
        await importQuoteProducts(userId,run);
      }
      if(run!==currentLoad||current!==view||user()?.id!==userId)return;
      renderBusiness();
    }catch(error){
      if(run!==currentLoad||current!==view)return;
      console.error('Módulo Studio:',error);
      const missing=['42P01','PGRST205'].includes(error.code);
      host.innerHTML='<div class="studio-error"><h2>'+ (missing?'Ative o banco dos novos módulos':'Não foi possível carregar seus dados') +'</h2><p>'+ (missing?'Execute o arquivo <b>ATIVAR-MODULOS-STUDIO.sql</b> no SQL Editor do mesmo Supabase do Planner. Os orçamentos atuais não serão alterados.':escapeHtml(error.message||'Verifique a conexão e tente novamente.')) +'</p><button class="button primary" data-module-action="reload">Tentar novamente</button></div>';
    }
  }
  const normalizedKey = value => String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/\s+/g,' ');
  const productKey = (name,material) => `${normalizedKey(name)}|${normalizedKey(material||'PLA')}`;
  function quoteProducts(){
    const found=new Map();
    for(const quote of bridge?.quotes?.()||[]){
      const detailed=quote.calculatorData?.items;
      const items=Array.isArray(detailed)&&detailed.length?detailed:[{name:quote.product,materialType:'PLA',unitPrice:quote.unitPrice}];
      for(const item of items){
        const name=String(item.name||'').trim().slice(0,150);
        const material=String(item.materialType||item.material||'PLA').trim().slice(0,60);
        if(!name)continue;
        const key=productKey(name,material);
        const productFields=item.productFields&&typeof item.productFields==='object'&&!Array.isArray(item.productFields)?item.productFields:{};
        const product_data={...productFields,prod_nome:name,prod_material:material,prod_quantidade:String(item.quantity||quote.quantity||1),
          prod_preco_manual:String(Math.max(0,num(item.unitPrice))),prod_descricao:String(item.description||'')};
        if(!found.has(key))found.set(key,{name,material,price:Math.max(0,num(item.unitPrice)),source_key:key,product_data});
      }
    }
    return [...found.values()];
  }
  async function importQuoteProducts(userId,run){
    // Apenas cadastros ausentes: preço, descrição e estoque editados pelo usuário prevalecem.
    const existing=new Set(rows.catalog.map(p=>productKey(p.name,p.material)));
    const missing=quoteProducts().filter(p=>!existing.has(p.source_key)).slice(0,250);
    if(!missing.length)return;
    const payload=missing.map(p=>({...p,owner_id:userId,category:'Impressão 3D',stock:0}));
    const result=await db().from(TABLES.catalog).upsert(payload,{onConflict:'owner_id,source_key',ignoreDuplicates:true});
    if(result.error)throw result.error;
    if(run!==currentLoad||current!=='inventory'||user()?.id!==userId)return;
    const updated=await db().from(TABLES.catalog).select('*').eq('owner_id',userId).order('created_at',{ascending:false}).limit(1000);
    if(updated.error)throw updated.error;
    rows.catalog=updated.data||[];
  }
  function tableHead(cells){return '<thead><tr>'+cells.map(s=>'<th'+(s==='Ações'?' class="act"':'')+'>'+s+'</th>').join('')+'</tr></thead>';}
  function actions(id,extra='') {
    return '<div class="studio-actions">'+extra+'<button class="studio-small-button" data-module-action="edit" data-id="'+escapeHtml(id)+'">Editar</button><button class="studio-small-button danger" data-module-action="remove" data-id="'+escapeHtml(id)+'">Excluir</button></div>';
  }
  function top(button) {
    return '<div class="studio-module-buttons"><button class="button primary" data-module-action="add">'+button+'</button><button class="button quiet" data-module-action="backup">Baixar cópia</button></div>';
  }
  function tile(label,value,detail,tone=''){return '<div class="studio-kpi '+tone+'"><span>'+label+'</span><strong>'+value+'</strong><small>'+detail+'</small></div>';}
  const isLow = item => num(item.quantity)<=num(item.min_quantity);
  const shortDate = value => /^\d{4}-\d{2}-\d{2}/.test(value||'')?value.slice(8,10)+'/'+value.slice(5,7)+'/'+value.slice(0,4):'—';
  function visibleStock(){
    const text=normalizedKey(stockSearch);
    return rows.inventory.filter(item=>(stockFilter==='all'||(stockFilter==='low'?isLow(item):item.type===stockFilter))&&(!text||normalizedKey(item.name+' '+item.type+' '+(item.notes||'')).includes(text)))
      .sort((a,b)=>Number(isLow(b))-Number(isLow(a))||String(a.name).localeCompare(String(b.name),'pt-BR'));
  }
  function stockTable(){
    const items=visibleStock();
    if(!items.length)return empty(rows.inventory.length?'Nenhum item neste grupo.':'Seu estoque está vazio. Cadastre o primeiro item.');
    return '<div class="studio-table-wrap"><table class="stock-table">'+tableHead(['Item','Disponível','Custo','Ações'])+'<tbody>'+items.map(item=>'<tr><td><strong>'+escapeHtml(item.name)+'</strong><small>'+escapeHtml(item.type)+'</small></td><td data-label="Disponível"><b class="stock-qty">'+qty(item.quantity)+' '+escapeHtml(item.unit)+'</b>'+(isLow(item)?'<span class="studio-tag warning">Repor</span>':'')+'<small>mínimo '+qty(item.min_quantity)+'</small></td><td data-label="Custo">'+brl(item.cost)+'<small>total '+brl(num(item.quantity)*num(item.cost))+'</small></td><td>'+actions(item.id,'<button class="studio-small-button strong" data-module-action="move" data-id="'+escapeHtml(item.id)+'">Entrada ou saída</button>')+'</td></tr>').join('')+'</tbody></table></div>';
  }
  function renderInventory(items){
    const low=items.filter(isLow),value=items.reduce((s,x)=>s+num(x.quantity)*num(x.cost),0);
    const types=[...new Set(items.map(x=>x.type))].sort();
    const chip=(id,label)=>'<button type="button" class="chip-button" data-stock-filter="'+escapeHtml(id)+'" aria-pressed="'+(stockFilter===id)+'">'+escapeHtml(label)+'</button>';
    return top('Cadastrar item')+
      '<div class="studio-kpis">'+tile('Itens',items.length,'cadastrados')+tile('Para repor',low.length,'no mínimo ou abaixo',low.length?'warn':'')+tile('Valor em estoque',brl(value),'pelo custo')+'</div>'+
      '<div class="studio-filter"><input type="search" id="stockSearch" placeholder="Buscar no estoque" aria-label="Buscar no estoque" value="'+escapeHtml(stockSearch)+'"><div class="chip-row">'+chip('all','Todos')+chip('low','Para repor')+types.map(t=>chip(t,t)).join('')+'</div>'+(low.length?'<button class="button quiet" data-module-action="shopping">Copiar lista de compras</button>':'')+'</div>'+
      '<div class="studio-panel" id="stockTable">'+stockTable()+'</div>';
  }
  function renderFinance(items){
    const income=items.filter(x=>x.type==='income').reduce((s,x)=>s+num(x.amount),0);
    const expense=items.filter(x=>x.type==='expense').reduce((s,x)=>s+num(x.amount),0);
    const orders=bridge?.quotes?.()||[];
    const approved=new Set(['aprovado','producao','embalagem','pagamento','finalizado']);
    const committed=orders.filter(q=>bridge?.isCommitted?bridge.isCommitted(q.status):approved.has(q.status));
    const finalized=orders.filter(q=>q.status==='finalizado');
    const totalOf=q=>q.calculatorData?.totals?.revenue!=null?num(q.calculatorData.totals.revenue):num(q.quantity)*num(q.unitPrice);
    const costOf=q=>q.calculatorData?.totals?.cost!=null?num(q.calculatorData.totals.cost):num(q.quantity)*num(q.unitCost);
    const paidOf=q=>q.paymentStatus==='pago'?totalOf(q):Math.min(totalOf(q),num(q.paidAmount));
    const committedTotal=committed.reduce((s,q)=>s+totalOf(q),0);
    const committedCost=committed.reduce((s,q)=>s+costOf(q),0);
    const paid=orders.reduce((s,q)=>s+paidOf(q),0);
    const receivables=committed.reduce((s,q)=>s+Math.max(0,totalOf(q)-paidOf(q)),0);
    const finishedGross=finalized.reduce((s,q)=>s+totalOf(q),0);
    const finishedCost=finalized.reduce((s,q)=>s+costOf(q),0);
    const cash=paid+income-expense;
    const debtors=committed.filter(q=>totalOf(q)-paidOf(q)>0.004).sort((a,b)=>(totalOf(b)-paidOf(b))-(totalOf(a)-paidOf(a)));
    const settled=committed.filter(q=>!debtors.includes(q));
    const orderRow=q=>'<tr data-open-quote="'+escapeHtml(q.id)+'" tabindex="0"><td><strong>'+escapeHtml(q.client)+'</strong><small>'+escapeHtml(q.product)+'</small></td><td data-label="Total">'+brl(totalOf(q))+'</td><td data-label="Pago">'+brl(paidOf(q))+'</td><td data-label="Falta"><strong>'+brl(Math.max(0,totalOf(q)-paidOf(q)))+'</strong></td><td data-label="Lucro" class="'+(totalOf(q)-costOf(q)<0?'studio-negative':'')+'">'+brl(totalOf(q)-costOf(q))+'</td></tr>';
    const orderTable=list=>'<div class="studio-table-wrap"><table>'+tableHead(['Cliente','Total','Pago','Falta','Lucro previsto'])+'<tbody>'+list.map(orderRow).join('')+'</tbody></table></div>';
    const months=[...new Set(items.map(x=>String(x.date||'').slice(0,7)).filter(Boolean))].sort().reverse();
    if(cashMonth&&!months.includes(cashMonth))cashMonth='';
    const entries=items.filter(x=>!cashMonth||String(x.date||'').startsWith(cashMonth)).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    const sum=type=>entries.filter(x=>x.type===type).reduce((s,x)=>s+num(x.amount),0);
    const byCategory=new Map();entries.filter(x=>x.type==='expense').forEach(x=>byCategory.set(x.category,(byCategory.get(x.category)||0)+num(x.amount)));
    const maxCategory=Math.max(1,...byCategory.values());
    const categories=[...byCategory].sort((a,b)=>b[1]-a[1]).map(([name,value])=>'<div class="report-row"><div class="report-row-header"><span>'+escapeHtml(name)+'</span><span>'+brl(value)+'</span></div><div class="bar-back"><div class="bar-front" style="width:'+(100*value/maxCategory)+'%"></div></div></div>').join('');
    const monthName=m=>{const text=new Date(m+'-15T12:00:00').toLocaleDateString('pt-BR',{month:'long',year:'numeric'});return text[0].toUpperCase()+text.slice(1);};
    const body=entries.map(item=>'<tr><td><strong>'+escapeHtml(item.description)+'</strong><small>'+shortDate(item.date)+', '+escapeHtml(item.category)+'</small></td><td data-label="Valor" class="'+(item.type==='income'?'studio-positive':'studio-negative')+'"><strong>'+(item.type==='income'?'+ ':'− ')+brl(item.amount)+'</strong></td><td>'+actions(item.id)+'</td></tr>').join('');
    return top('Nova movimentação')+
      '<div class="studio-kpis">'+tile('Falta receber',brl(receivables),'em '+debtors.length+' pedido(s) aprovado(s)',receivables?'warn':'')+tile('Saldo de caixa',brl(cash),'pagamentos de pedidos + entradas − despesas')+tile('Lucro previsto',brl(committedTotal-committedCost),brl(finishedGross-finishedCost)+' já finalizados')+'</div>'+
      '<div class="studio-panel"><div class="studio-panel-title">Quem falta pagar</div>'+(debtors.length?orderTable(debtors):empty('Nenhum pedido aprovado com saldo em aberto.'))+(settled.length?'<details class="studio-more"><summary>Ver '+settled.length+' pedido(s) pago(s)</summary>'+orderTable(settled)+'</details>':'')+'</div>'+
      '<div class="studio-panel"><div class="studio-panel-title">Outras entradas e despesas'+(months.length?'<select id="cashMonth" aria-label="Mês das movimentações"><option value="">Todos os meses</option>'+months.map(m=>'<option value="'+m+'" '+(m===cashMonth?'selected':'')+'>'+monthName(m)+'</option>').join('')+'</select>':'')+'</div>'+(items.length?'<p class="cash-summary">Entradas <b class="studio-positive">'+brl(sum('income'))+'</b> Despesas <b class="studio-negative">'+brl(sum('expense'))+'</b> Resultado <b>'+brl(sum('income')-sum('expense'))+'</b></p>'+(categories?'<div class="cash-categories">'+categories+'</div>':'')+'<div class="studio-table-wrap"><table>'+tableHead(['Descrição','Valor','Ações'])+'<tbody>'+body+'</tbody></table></div>':empty('Lance aqui o que não vem dos pedidos: filamento, energia, manutenção, feiras.'))+'</div>'+
      '<details class="studio-info"><summary>Como estes valores são calculados</summary><p>O saldo de caixa soma os pagamentos registrados nos pedidos ('+brl(paid)+') e as outras entradas ('+brl(income)+'), menos as despesas lançadas ('+brl(expense)+'). O custo de fabricação aparece só no lucro previsto. Não lance como entrada um pagamento já registrado no pedido, para não contar duas vezes.</p></details>';
  }
  function empty(message){return '<div class="studio-empty">'+escapeHtml(message)+'</div>';}
  function renderBusiness() {
    if(!names[current])return;
    host.innerHTML=current==='inventory'?renderInventory(rows.inventory):renderFinance(rows.finance);
  }
  function renderField([key,label,type,required,options],item) {
    const defaults={quantity:0,min_quantity:0,cost:0,amount:0,unit:'un',type:'Filamento',date:dateToday()};
    const raw=item?.[key]??defaults[key]??'';
    const val=escapeHtml(raw);
    const attrs='name="'+key+'" id="st-field-'+key+'" '+(required?'required':'');
    let input;
    if(type==='select'){
      input='<select '+attrs+'>'+options.map(o=>{const value=Array.isArray(o)?o[0]:o,caption=Array.isArray(o)?o[1]:o;return '<option value="'+escapeHtml(value)+'" '+(String(raw)===String(value)?'selected':'')+'>'+escapeHtml(caption)+'</option>';}).join('')+'</select>';
    }else if(type==='textarea')input='<textarea '+attrs+' maxlength="2000" rows="3">'+val+'</textarea>';
    else input='<input '+attrs+' type="'+type+'" value="'+val+'" '+(type==='number'?'min="0" step="'+(key==='stock'?'1':'any')+'"':'')+' '+(type==='text'?'maxlength="180"':'')+'>';
    return '<label class="'+(type==='textarea'?'studio-form-wide':'')+'">'+label+input+'</label>';
  }
  function formModal(item={}) {
    const id=editing,section=current,head={inventory:'item de estoque',finance:'movimentação'}[section];
    const form='<div class="studio-form-grid">'+fields[section].map(f=>renderField(f,item)).join('')+'</div>';
    const productOptions=rows.catalog.filter(p=>p.id&&p.name).sort((a,b)=>String(a.name).localeCompare(String(b.name),'pt-BR'))
      .map(p=>'<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+' · '+escapeHtml(p.material||'Material não informado')+'</option>').join('');
    const picker=section==='inventory'&&!id?'<div class="studio-product-picker"><label for="st-saved-product">Selecionar um produto já cadastrado<select id="st-saved-product"><option value="">Novo item / preenchimento manual</option>'+productOptions+'</select></label><small>Produtos salvos na Calculadora ou nos pedidos. Você pode escolher um deles ou criar um item novo.</small></div>':'';
    const linkNote=section==='inventory'?'<p id="studioProductLinkHint" class="studio-form-hint" '+(!(inventoryCatalogProductId||item.catalog_product_id)?'hidden':'')+'>Produto vinculado à Calculadora. Ao salvar, a quantidade disponível ficará sincronizada com o produto cadastrado.</p>':'';
    host.insertAdjacentHTML('beforeend','<div id="studioFormOverlay" class="studio-form-overlay"><div class="studio-form-card" role="dialog" aria-modal="true" aria-labelledby="studioFormTitle"><div class="studio-form-head"><div><h2 id="studioFormTitle">'+(id?'Editar ':'Adicionar ')+head+'</h2></div><button class="studio-close" data-module-action="close" aria-label="Fechar">×</button></div><form id="studioForm">'+picker+linkNote+form+'<div class="studio-form-actions"><button type="button" class="button muted" data-module-action="close">Cancelar</button><button type="submit" class="button primary">Salvar dados</button></div></form></div></div>');
    (picker?$('#st-saved-product'):$('#studioForm input'))?.focus();
  }
  function applySavedProduct(productId){
    if(current!=='inventory'||!$('#studioForm'))return;
    const selected=rows.catalog.find(p=>String(p.id)===String(productId));
    const existing=selected&&rows.inventory.find(inv=>inv.catalog_product_id===selected.id);
    editing=existing?.id||null;
    inventoryCatalogProductId=selected?.id||null;
    const values=selected?{
      name:existing?.name||selected.name,
      type:existing?.type||'Produto pronto',
      quantity:existing?.quantity??selected.stock??0,
      unit:existing?.unit||'un',
      min_quantity:existing?.min_quantity??0,
      cost:existing?.cost??0,
      notes:existing?.notes||'Produto cadastrado · Material: '+(selected.material||'não informado')
    }:{name:'',type:'Filamento',quantity:0,unit:'un',min_quantity:0,cost:0,notes:''};
    for(const [key,value] of Object.entries(values)){
      const input=$('#st-field-'+key);
      if(input)input.value=String(value);
    }
    $('#studioFormTitle').textContent=(existing?'Editar':'Adicionar')+' item de estoque';
    $('#studioProductLinkHint').hidden=!selected;
  }
  function moveModal(item){
    editing=item.id;
    host.insertAdjacentHTML('beforeend','<div id="studioFormOverlay" class="studio-form-overlay"><div class="studio-form-card small" role="dialog" aria-modal="true" aria-labelledby="studioFormTitle"><div class="studio-form-head"><div><h2 id="studioFormTitle">'+escapeHtml(item.name)+'</h2><p>Disponível agora: <b>'+qty(item.quantity)+' '+escapeHtml(item.unit)+'</b></p></div><button class="studio-close" data-module-action="close" aria-label="Fechar">×</button></div><form id="stockMoveForm"><div class="studio-form-grid"><label>Movimento<select name="kind"><option value="out">Saída (usei ou vendi)</option><option value="in">Entrada (comprei ou produzi)</option></select></label><label>Quantidade ('+escapeHtml(item.unit)+')<input name="amount" type="number" min="0" step="'+(item.catalog_product_id?'1':'any')+'" required></label></div><div class="studio-form-actions"><button type="button" class="button muted" data-module-action="close">Cancelar</button><button type="submit" class="button primary">Salvar</button></div></form></div></div>');
    $('#stockMoveForm input')?.focus();
  }
  async function saveMove(event){
    event.preventDefault();if(saving||!user())return;
    const item=rows.inventory.find(x=>x.id===editing),form=new FormData(event.target),amount=Number(form.get('amount')),userId=user().id;
    if(!item)return;
    if(!Number.isFinite(amount)||amount<=0){notify('Informe uma quantidade maior que zero.',true);return;}
    const quantity=Math.round((num(item.quantity)+(form.get('kind')==='in'?amount:-amount))*1000)/1000;
    if(quantity<0){notify('A saída é maior que o disponível ('+qty(item.quantity)+' '+item.unit+').',true);return;}
    if(item.catalog_product_id&&!Number.isInteger(quantity)){notify('Este produto é controlado em unidades inteiras.',true);return;}
    saving=true;const button=event.target.querySelector('button[type="submit"]');button.disabled=true;
    try{
      // Só grava se a quantidade não mudou em outro aparelho nesse meio-tempo.
      const {data,error}=await db().from(TABLES.inventory).update({quantity}).eq('id',item.id).eq('owner_id',userId).eq('quantity',item.quantity).select('id').maybeSingle();
      if(error)throw error;
      if(!data)throw new Error('a quantidade mudou em outro aparelho. Reabra o estoque e tente de novo.');
      if(item.catalog_product_id){
        const sync=await db().from(TABLES.catalog).update({stock:quantity}).eq('id',item.catalog_product_id).eq('owner_id',userId);
        if(sync.error)notify('Estoque salvo, mas a quantidade do produto na calculadora não foi atualizada.',true);
      }
      editing=null;await show('inventory');notify(item.name+': '+qty(quantity)+' '+item.unit+' disponível.');
    }catch(error){notify('Não foi possível salvar: '+error.message,true);button.disabled=false;}
    finally{saving=false;}
  }
  async function copyShopping(){
    const text='Lista de compras\n'+rows.inventory.filter(isLow).map(x=>'- '+x.name+' (tem '+qty(x.quantity)+' '+x.unit+', mínimo '+qty(x.min_quantity)+')').join('\n');
    try{await navigator.clipboard.writeText(text);notify('Lista de compras copiada.');}catch(_){notify('Não foi possível copiar neste navegador.',true);}
  }
  async function saveForm(event) {
    event.preventDefault();if(saving||!TABLES[current]||!user())return;
    const view=current,id=editing,userId=user().id,form=new FormData(event.target),record={};
    for(const [key,value] of form)record[key]=value;
    const numeric=view==='inventory'?['quantity','min_quantity','cost']:['amount'];
    for(const key of numeric){
      const v=Number(record[key]);
      if(!Number.isFinite(v)||v<0){notify('Informe números válidos e não negativos.',true);return;}
      record[key]=v;
    }
    const title=(record.name||record.description||'').trim();
    if(!title){notify('Informe um nome ou descrição.',true);return;}
    const linkedProductId=view==='inventory'?(inventoryCatalogProductId||rows.inventory.find(x=>x.id===id)?.catalog_product_id):null;
    if(linkedProductId){
      if(!Number.isInteger(record.quantity)||record.unit!=='un'){
        notify('Para produtos prontos vinculados ao catálogo, use unidades inteiras (un).',true);return;
      }
      record.catalog_product_id=linkedProductId;
    }
    saving=true;
    const button=event.target.querySelector('button[type="submit"]');button.disabled=true;
    try{
      const request=id?db().from(TABLES[view]).update(record).eq('id',id).eq('owner_id',userId):db().from(TABLES[view]).insert({...record,owner_id:userId});
      const {data,error}=await request.select('id').single();
      if(error)throw error;
      // Se o registro foi criado e a sincronização vinculada falhar, uma nova
      // tentativa atualiza o mesmo ID em vez de inserir um item duplicado.
      if(!id&&data?.id)editing=data.id;
      if(linkedProductId){
        const sync=await db().from(TABLES.catalog).update({stock:record.quantity}).eq('id',linkedProductId).eq('owner_id',userId);
        if(sync.error)throw new Error('Estoque salvo, mas não foi possível atualizar a quantidade do produto na calculadora: '+sync.error.message);
      }
      if(current!==view||user()?.id!==userId)return;
      editing=null;
      inventoryCatalogProductId=null;
      await show(view);
      notify('Registro salvo na nuvem.');
    }catch(error){
      notify('Erro ao salvar: '+(error.message||'verifique o Supabase'),true);
      button.disabled=false;
    }finally{saving=false;}
  }
  function backup() {
    const payload={version:1,exportedAt:new Date().toISOString(),module:current,records:rows[current]};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url;anchor.download='FeitoEmForma-'+current+'-'+dateToday()+'.json';anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function moduleAction(event){
    const button=event.target.closest('[data-module-action]');if(!button||!current)return;
    const action=button.dataset.moduleAction,id=button.dataset.id,view=current;
    const item=rows[view]?.find(x=>x.id===id);
    if(action==='reload'){show(view);return;}
    if(action==='backup'){backup();return;}
    if(action==='shopping'){copyShopping();return;}
    if(action==='move'&&item){moveModal(item);return;}
    if(action==='close'){$('#studioFormOverlay')?.remove();editing=null;inventoryCatalogProductId=null;return;}
    if(action==='add'||action==='edit'){editing=action==='edit'?id:null;inventoryCatalogProductId=null;formModal(item);return;}
    if(action==='remove'&&item){
      if(!confirm('Excluir “'+(item.name||item.description)+'” da sua conta?'))return;
      const response=await db().from(TABLES[view]).delete().eq('id',id).eq('owner_id',user().id);
      if(response.error)notify('Não foi possível excluir: '+response.error.message,true);
      else{notify('Registro excluído.');show(view);}
    }
  }
  document.querySelectorAll('[data-studio-view]').forEach(button=>button.addEventListener('click',()=>show(button.dataset.studioView)));
  document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',resetView,{capture:true}));
  window.addEventListener('feito:quotes-updated',()=>{
    if(current!=='finance'&&current!=='inventory')return;
    clearTimeout(updateDebounce);
    updateDebounce=setTimeout(()=>{if(current==='finance'){if(!$('#studioFormOverlay'))renderBusiness();}else if(current==='inventory'&&!$('#studioFormOverlay'))show('inventory');},600);
  });
  host.addEventListener('click',event=>{
    const chip=event.target.closest('[data-stock-filter]');
    if(chip){stockFilter=chip.dataset.stockFilter;renderBusiness();return;}
    const quote=event.target.closest('[data-open-quote]');
    if(quote){bridge?.openQuote?.(quote.dataset.openQuote);return;}
    moduleAction(event);
  });
  host.addEventListener('keydown',event=>{
    const quote=event.target.closest('[data-open-quote]');
    if(quote&&event.key==='Enter')bridge?.openQuote?.(quote.dataset.openQuote);
  });
  host.addEventListener('input',event=>{
    if(event.target.id==='stockSearch'){stockSearch=event.target.value;$('#stockTable').innerHTML=stockTable();}
  });
  host.addEventListener('submit',event=>{
    if(event.target.id==='studioForm')saveForm(event);
    if(event.target.id==='stockMoveForm')saveMove(event);
  });
  host.addEventListener('change',event=>{
    if(event.target.id==='cashMonth'){cashMonth=event.target.value;renderBusiness();}
    if(event.target.id==='st-saved-product')applySavedProduct(event.target.value);
  });
})();
