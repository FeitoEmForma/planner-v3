/* Feito em Forma | Conversa com o agente Claude.
 * O Claude roda na Edge Function "agente" do Supabase, que guarda a chave da API. Aqui ficam a tela
 * e as ferramentas: elas usam o login da pessoa e só gravam depois do toque em Confirmar.
 * Sem a função ativada, a tela continua com o assistente de mensagens de antes.
 */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const bridge=window.FeitoPlannerBridge,assistant=window.FeitoAssistente;
  if(!bridge||!assistant||!$('assistantWorkspace'))return;
  const money=n=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(n)||0);
  const round=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
  const norm=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  const str=(v,max=200)=>String(v??'').trim().slice(0,max);
  const day=v=>v?new Date(`${v}T12:00:00`).toLocaleDateString('pt-BR'):'sem data';
  const isDay=v=>{const d=new Date(`${v}T12:00:00Z`);return /^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===v;};
  const box=$('assistantMessages'),input=$('assistantText'),shell=box.closest('.assistant-shell');
  const local={hello:box.innerHTML,placeholder:input.placeholder,send:$('assistantAnalyze').textContent,label:document.querySelector('.assistant-compose-label').textContent};
  const EXAMPLES=['O que está atrasado?','Quem falta me pagar?','O que preciso comprar para o estoque?','Quanto faturei este mês?'];

  let on=false,owner='',checking=null,checkedAt=0,busy=false,run=0;
  let history=[],events=[],photo=null,card=null,queued='';

  // ---------- Tela ----------
  const scroll=()=>{box.scrollTop=box.scrollHeight;};
  function add(className,fill){const el=document.createElement('div');el.className=className;fill(el);box.append(el);scroll();return el;}
  // O texto do Claude entra sempre como texto, nunca como HTML.
  function rich(el,text){
    text.replace(/^\s*[*-]\s+/gm,'• ').replace(/^#+\s*/gm,'').split(/\*\*(.+?)\*\*/g).forEach((part,i)=>{
      if(i%2){const b=document.createElement('strong');b.textContent=part;el.append(b);}else el.append(part);
    });
  }
  function say(text){
    text.split(/```mensagem\s*\n([\s\S]*?)(?:```|$)/g).forEach((part,i)=>{
      const value=part.trim();if(!value)return;
      if(i%2===0){add('assistant-bubble assistant-bot',el=>rich(el,value.replace(/```/g,'')));return;}
      add('agent-copy',el=>{
        const pre=document.createElement('pre');pre.textContent=value;
        const copy=document.createElement('button');copy.type='button';copy.className='button secondary';copy.textContent='Copiar mensagem';
        copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(value);copy.textContent='Copiada';}catch(_){copy.textContent='Não foi possível copiar';}setTimeout(()=>copy.textContent='Copiar mensagem',2500);});
        el.append(pre,copy);
      });
    });
  }
  function human(text,image){add('assistant-bubble assistant-human',el=>{el.append(text);if(image){const img=document.createElement('img');img.src=image;img.alt='Foto enviada';el.append(img);}});}
  let waiting=null;
  function wait(text){waiting?.remove();waiting=text?add('assistant-bubble assistant-bot agent-wait',el=>{el.textContent=text;}):null;}
  function setBusy(value){busy=value;$('agentAttach').disabled=value;$('assistantAnalyze').disabled=value&&!card;}
  function chips(){
    $('agentChips').hidden=!on||history.length>0;
    $('agentChips').replaceChildren(...EXAMPLES.map(text=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.addEventListener('click',()=>send(text));return b;}));
  }
  function paint(){
    $('assistantWorkspace').classList.toggle('agent-on',on);
    $('agentHead').hidden=$('agentAttach').hidden=!on;$('assistantExample').hidden=on;
    document.querySelector('.assistant-compose-label').textContent=on?'Mensagem para o agente':local.label;
    input.placeholder=on?'Peça algo ou cole a mensagem do cliente':local.placeholder;input.rows=on?1:7;
    $('assistantAnalyze').textContent=on?'Enviar':local.send;
    chips();
  }
  function reset(){
    run++;card?.cancel('nova');history=[];events=[];queued='';setPhoto(null);waiting=null;setBusy(false);
    shell.classList.remove('has-draft');
    if(on){box.replaceChildren();add('assistant-bubble assistant-bot',el=>{el.textContent='Oi! Pergunte sobre pedidos, pagamentos e estoque, ou peça para eu montar um pedido, registrar um pagamento ou escrever uma mensagem para o cliente. Antes de gravar qualquer coisa, eu mostro um cartão para você confirmar.';});}
    chips();
  }

  // ---------- Ligação com a função ----------
  async function call(body){
    const client=bridge.client?.();
    if(!client?.functions)throw Object.assign(new Error('Agente não ativado.'),{code:'ausente'});
    const {data,error}=await client.functions.invoke('agente',{body});
    if(!error)return data;
    let detail=null;try{detail=(await error.context?.json?.())?.erro;}catch(_){}
    if(detail?.mensagem)throw Object.assign(new Error(detail.mensagem),{code:detail.codigo});
    const missing=error.context?.status===404;
    throw Object.assign(new Error(missing?'Agente não ativado.':'Não consegui falar com o agente. Confira a internet e tente de novo.'),{code:missing?'ausente':'rede'});
  }
  function check(){
    const id=bridge.user?.()?.id||'';if(!id)return Promise.resolve();
    if(owner!==id){owner=id;on=false;checkedAt=0;reset();box.innerHTML=local.hello;paint();}
    if(on||checking||Date.now()-checkedAt<60000)return checking||Promise.resolve();
    checking=(async()=>{
      let note='';
      try{await call({ping:true});if(owner===id){on=true;reset();}}
      // "rede" também é o que o navegador informa quando a função ainda não existe.
      catch(error){note=['ausente','rede'].includes(error.code)?'O agente Claude ainda não está ativado. O passo a passo está no arquivo COMO-ATIVAR.md.':`Agente Claude: ${error.message}`;}
      if(owner!==id)return;
      $('agentNote').textContent=note;$('agentNote').hidden=!note;paint();
    })().finally(()=>{checking=null;checkedAt=Date.now();});
    return checking;
  }

  // ---------- Ferramentas de consulta ----------
  const stages=()=>bridge.assistantStages();
  function order(code){
    const q=bridge.quotes().find(v=>norm(v.code)===norm(code));
    if(!q)throw new Error(`Não existe pedido com o código ${str(code,40)}. Use buscar_pedidos.`);
    return q;
  }
  const amount=(v,label)=>{const n=round(v);if(typeof v!=='number'||!Number.isFinite(n)||n<=0||n>1e8)throw new Error(`${label} precisa ser um número maior que zero.`);return n;};
  const line=q=>{const i=bridge.orderInfo(q);return {codigo:q.code,cliente:q.client,produto:q.product,quantidade:q.quantity,etapa:bridge.stageLabel(q.status),entrega:q.dueDate||null,atrasado:i.late,total:i.total,pago:i.paid,falta:i.due,pagamento:i.payment,finalizado_em_mes:bridge.closedMonth(q)||undefined};};
  function plusDays(n){const d=new Date();d.setDate(d.getDate()+n);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
  const month=v=>{if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(v))throw new Error('O mês precisa estar no formato AAAA-MM.');return v;};
  const sum=(list,f)=>round(list.reduce((n,x)=>n+(Number(f(x))||0),0));
  async function table(name){
    const id=bridge.user().id,{data,error}=await bridge.client().from(name).select('*').eq('owner_id',id).order('created_at',{ascending:false}).limit(1000);
    if(error)throw new Error('Não consegui ler os dados no banco: '+error.message);
    return data||[];
  }
  const reads={
    buscar_pedidos(a){
      const words=norm(a.texto).split(/\s+/).filter(Boolean),info=bridge.orderInfo,today=bridge.today(),week=plusDays(7);
      if(a.etapa&&!stages().some(s=>s.id===a.etapa))throw new Error('Etapa desconhecida. Use um identificador do contexto.');
      if(a.mes_finalizado)month(a.mes_finalizado);
      const tests={
        em_aberto:q=>q.status!=='finalizado',atrasados:q=>info(q).late,finalizados:q=>q.status==='finalizado',
        entrega_7_dias:q=>q.status!=='finalizado'&&q.dueDate>=today&&q.dueDate<=week,
        falta_pagar:q=>bridge.isCommitted(q.status)&&info(q).due>0,pagos:q=>info(q).total>0&&info(q).due<=0,retornar_cliente:q=>info(q).followup
      };
      if(a.situacao&&!Object.hasOwn(tests,a.situacao))throw new Error('Situação desconhecida.');
      const found=bridge.quotes().filter(q=>{
        const text=norm([q.code,q.client,q.product,q.phone,q.notes,...(q.calculatorData?.items||[]).map(i=>i.name)].join(' '));
        return words.every(w=>text.includes(w))&&(!a.etapa||q.status===a.etapa)&&(!a.situacao||tests[a.situacao](q))&&(!a.mes_finalizado||bridge.closedMonth(q)===a.mes_finalizado);
      }).sort((x,y)=>String(x.dueDate||'9999').localeCompare(String(y.dueDate||'9999')));
      return {encontrados:found.length,soma_total:sum(found,q=>info(q).total),soma_falta:sum(found,q=>info(q).due),pedidos:found.slice(0,30).map(line)};
    },
    ver_pedido(a){
      const q=order(a.codigo),i=bridge.orderInfo(q);
      return {...line(q),telefone:q.phone||null,email:q.email||null,prioridade:q.priority,proximo_contato:q.followUpDate||null,custo:i.cost,lucro_estimado:i.net,observacoes:q.notes||'',criado_em:q.createdAt,
        itens:(q.calculatorData?.items||[]).map(x=>({nome:x.name,quantidade:x.quantity,preco_unitario:x.unitPrice,material:x.materialType,descricao:x.description})),
        historico:(q.history||[]).slice(-12).map(h=>({data:h.at,etapa:bridge.stageLabel(h.to)}))};
    },
    async resumo_financeiro(a){
      const m=a.mes?month(a.mes):'',info=bridge.orderInfo,all=bridge.quotes();
      const closed=all.filter(q=>q.status==='finalizado'&&(!m||bridge.closedMonth(q)===m)),owing=all.filter(q=>bridge.isCommitted(q.status)&&info(q).due>0);
      const cash=(await table('studio_finance')).filter(x=>!m||String(x.date).startsWith(m)),income=cash.filter(x=>x.type==='income'),spent=cash.filter(x=>x.type==='expense');
      const categories={};spent.forEach(x=>{categories[x.category]=round((categories[x.category]||0)+Number(x.amount));});
      const result={periodo:m||'todo o período',pedidos_finalizados:closed.length,faturamento_finalizados:sum(closed,q=>info(q).total),custo_finalizados:sum(closed,q=>info(q).cost),lucro_finalizados:sum(closed,q=>info(q).net),
        a_receber_hoje:sum(owing,q=>info(q).due),pedidos_com_valor_a_receber:owing.length,outras_entradas:sum(income,x=>x.amount),despesas:sum(spent,x=>x.amount),despesas_por_categoria:categories,
        lancamentos:cash.slice(0,25).map(x=>({data:x.date,tipo:x.type==='income'?'entrada':'despesa',descricao:x.description,categoria:x.category,valor:Number(x.amount)}))};
      if(!m){const paid=sum(all,q=>info(q).paid);result.recebido_de_pedidos=paid;result.saldo_de_caixa=round(paid+result.outras_entradas-result.despesas);}
      return result;
    },
    async buscar_produtos(a){
      const words=norm(a.texto).split(/\s+/).filter(Boolean),found=(await assistant.catalog()).filter(p=>words.every(w=>norm(p.name).includes(w)));
      return {encontrados:found.length,produtos:found.slice(0,40).map(p=>({nome:p.name,material:p.material,preco:p.price,custo:p.cost,origem:p.origin==='historico'?'pedido anterior':'cadastro'}))};
    },
    async ver_estoque(a){
      const words=norm(a.texto).split(/\s+/).filter(Boolean),low=x=>Number(x.quantity)<=Number(x.min_quantity);
      const found=(await table('studio_inventory')).filter(x=>words.every(w=>norm(x.name).includes(w))&&(!a.so_repor||low(x)));
      return {encontrados:found.length,itens:found.slice(0,60).map(x=>({id:x.id,nome:x.name,tipo:x.type,quantidade:Number(x.quantity),unidade:x.unit,minimo:Number(x.min_quantity),repor:low(x),custo:Number(x.cost)}))};
    },
    abrir_pedido(a){const q=order(a.codigo);bridge.openQuote(q.id);return {aberto:q.code};},
    async preparar_pedido(a){
      if(!Array.isArray(a.itens)||!a.itens.length||a.itens.length>60)throw new Error('Envie de 1 a 60 itens.');
      const optional=(v,label)=>v==null?null:amount(v,label);
      const items=a.itens.map(i=>{
        const name=str(i?.produto,120);if(!name)throw new Error('Todo item precisa do nome do produto.');
        if(!Number.isInteger(i.quantidade)||i.quantidade<1||i.quantidade>100000)throw new Error(`A quantidade de ${name} precisa ser um número inteiro.`);
        return {name,quantity:i.quantidade,price:optional(i.preco_unitario,'O preço'),cost:i.custo_unitario===0?0:optional(i.custo_unitario,'O custo'),measures:str(i.medidas,160)};
      });
      const result=await assistant.prepare({client:str(a.cliente,100),phone:str(a.telefone,25),stage:str(a.etapa,40),notes:str(a.observacoes,600),estimated:optional(a.total_informado,'O total'),items});
      shell.classList.add('has-draft');
      add('agent-card',el=>{
        el.innerHTML='<strong>Prévia do pedido pronta</strong><div class="agent-card-actions"><button type="button" class="button primary">Conferir e salvar</button></div>';
        el.querySelector('button').addEventListener('click',()=>shell.querySelector('.assistant-result').scrollIntoView({behavior:'smooth',block:'start'}));
      });
      return {previa_na_tela:true,salvo:false,cliente_informado:!!str(a.cliente),total:result.total,falta_preencher_preco_ou_custo:result.missing,
        itens:result.items.map(i=>({produto:i.name,vinculado_a:i.linked||null,parecidos:i.similar,quantidade:i.quantity,preco:i.price,custo:i.cost}))};
    }
  };

  // ---------- Ferramentas que gravam ----------
  // Cada uma confere os dados e devolve o cartão. `save` só roda depois do Confirmar.
  const writes={
    registrar_pagamento(a){
      const q=order(a.codigo),i=bridge.orderInfo(q);
      if(i.total<=0)throw new Error('Este pedido ainda não tem preço definido.');
      if(i.due<=0)throw new Error('Este pedido já está pago.');
      const value=a.quitar===true?i.due:amount(a.valor,'O valor');
      if(value>i.due+0.005)throw new Error(`O valor passa do que falta receber (${money(i.due)}).`);
      const paid=Math.min(i.total,round(i.paid+value)),done=paid>=i.total;
      return {title:'Registrar pagamento',rows:[['Pedido',`${q.client}, ${q.code}`],['Recebido agora',money(value)],['Vai faltar',done?'Nada, pedido pago':money(i.total-paid)]],
        save:async()=>{await bridge.agentUpdate(q.id,q.updatedAt,{paidAmount:paid,paymentStatus:done?'pago':'parcial'});return {pago:paid,falta:round(i.total-paid)};}};
    },
    mudar_etapa(a){
      const q=order(a.codigo),to=stages().find(s=>s.id===a.etapa),i=bridge.orderInfo(q);
      if(!to)throw new Error('Etapa desconhecida. Use um identificador do contexto.');
      if(q.status===to.id)throw new Error(`O pedido já está em ${to.label}.`);
      const rows=[['Pedido',`${q.client}, ${q.code}`],['De',bridge.stageLabel(q.status)],['Para',to.label]];
      if(to.id==='finalizado'&&i.due>0)rows.push(['Ainda falta receber',money(i.due)]);
      return {title:'Mudar etapa',rows,save:async()=>{await bridge.agentUpdate(q.id,q.updatedAt,{status:to.id});return {etapa:to.label};}};
    },
    atualizar_pedido(a){
      const q=order(a.codigo),patch={},rows=[['Pedido',`${q.client}, ${q.code}`]];
      const date=(key,field,label)=>{if(a[key]===undefined)return;const v=str(a[key],10);if(v&&!isDay(v))throw new Error('A data precisa estar no formato AAAA-MM-DD.');patch[field]=v;rows.push([label,v?day(v):'Sem data']);};
      date('entrega','dueDate','Entrega');date('proximo_contato','followUpDate','Próximo contato');
      if(a.prioridade!==undefined){if(!['baixa','media','alta'].includes(a.prioridade))throw new Error('Prioridade inválida.');patch.priority=a.prioridade;rows.push(['Prioridade',{baixa:'Baixa',media:'Média',alta:'Alta'}[a.prioridade]]);}
      if(a.telefone!==undefined){const p=str(a.telefone,24);if(p.replace(/\D/g,'').length<8)throw new Error('Telefone incompleto.');patch.phone=p;rows.push(['Telefone',p]);}
      const note=str(a.acrescentar_observacao,600);
      if(note){const all=[q.notes,note].filter(Boolean).join('\n');if(all.length>1800)throw new Error('As observações deste pedido já estão no limite de tamanho.');patch.notes=all;rows.push(['Nova observação',note]);}
      if(rows.length<2)throw new Error('Diga o que deve mudar no pedido.');
      return {title:'Atualizar pedido',rows,save:async()=>{await bridge.agentUpdate(q.id,q.updatedAt,patch);return {};}};
    },
    lancar_movimentacao(a){
      const type={entrada:'income',despesa:'expense'}[a.tipo],description=str(a.descricao,180),value=amount(a.valor,'O valor'),date=a.data?str(a.data,10):bridge.today(),user=bridge.user().id;
      if(!type||!description)throw new Error('Informe o tipo e a descrição.');
      if(!isDay(date))throw new Error('A data precisa estar no formato AAAA-MM-DD.');
      const category=['Venda','Filamento','Energia','Embalagem','Manutenção','Transporte','Outros'].includes(a.categoria)?a.categoria:'Outros';
      return {title:type==='income'?'Lançar entrada':'Lançar despesa',rows:[['Descrição',description],['Valor',money(value)],['Data',day(date)],['Categoria',category]],
        save:async()=>{const {error}=await bridge.client().from('studio_finance').insert({owner_id:user,description,type,amount:value,date,category,notes:'Lançado pelo agente'});if(error)throw new Error(error.message);return {};}};
    },
    async movimentar_estoque(a){
      const item=(await table('studio_inventory')).find(x=>x.id===a.id),user=bridge.user().id;
      if(!item)throw new Error('Item não encontrado. Use ver_estoque para pegar o id.');
      const n=Number(a.quantidade);if(typeof a.quantidade!=='number'||!(n>0)||!['entrada','saida'].includes(a.movimento))throw new Error('Informe entrada ou saída e uma quantidade maior que zero.');
      const before=Number(item.quantity),after=Math.round((before+(a.movimento==='entrada'?n:-n))*1000)/1000,q=v=>`${new Intl.NumberFormat('pt-BR',{maximumFractionDigits:3}).format(v)} ${item.unit}`;
      if(after<0)throw new Error(`A saída é maior que o disponível (${q(before)}).`);
      if(item.catalog_product_id&&!Number.isInteger(after))throw new Error('Este produto é controlado em unidades inteiras.');
      return {title:a.movimento==='entrada'?'Entrada no estoque':'Saída do estoque',rows:[['Item',item.name],['Quantidade',q(n)],['Tinha',q(before)],['Vai ficar',q(after)]],
        save:async()=>{
          const db=bridge.client(),{data,error}=await db.from('studio_inventory').update({quantity:after}).eq('id',item.id).eq('owner_id',user).eq('quantity',item.quantity).select('id').maybeSingle();
          if(error)throw new Error(error.message);
          if(!data)throw new Error('A quantidade mudou em outro aparelho. Nada foi gravado.');
          if(item.catalog_product_id){const sync=await db.from('studio_products').update({stock:after}).eq('id',item.catalog_product_id).eq('owner_id',user);if(sync.error)return {disponivel:after,aviso:'O estoque foi salvo, mas a quantidade no cadastro do produto não foi atualizada.'};}
          return {disponivel:after};
        }};
    }
  };
  // Mostra o cartão e espera a decisão. Uma mensagem nova cancela o cartão.
  function confirmCard(plan){
    return new Promise(resolve=>{
      const el=add('agent-card',node=>{
        const title=document.createElement('strong');title.textContent=plan.title;
        const list=document.createElement('dl');plan.rows.forEach(([k,v])=>{const row=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;row.append(dt,dd);list.append(row);});
        const actions=document.createElement('div');actions.className='agent-card-actions';
        actions.innerHTML='<button type="button" class="button secondary" data-no>Cancelar</button><button type="button" class="button primary" data-yes>Confirmar</button>';
        node.append(title,list,actions);
      });
      const finish=(text,tone,result)=>{el.querySelector('.agent-card-actions')?.remove();el.querySelector('.agent-card-state')?.remove();const p=document.createElement('p');p.className='agent-card-state '+tone;p.textContent=text;el.append(p);scroll();if(result)resolve(result);};
      const cancel=reason=>{if(!card)return;card=null;finish('Cancelado','',{ok:false,reason});};
      const accept=async()=>{
        if(!card)return;card=null;setBusy(true);finish('Salvando…','');
        try{const data=await plan.save();finish('✓ Salvo','ok',{ok:true,data});}
        catch(error){finish(error.message||'Não foi possível salvar.','bad',{ok:false,error:error.message||'erro ao salvar'});}
      };
      card={cancel,accept};setBusy(true);
      el.querySelector('[data-no]').addEventListener('click',()=>cancel('cancelou'));el.querySelector('[data-yes]').addEventListener('click',accept);
    });
  }
  const LABELS={buscar_pedidos:'Procurando pedidos',ver_pedido:'Abrindo o pedido',resumo_financeiro:'Somando os valores',buscar_produtos:'Procurando produtos',ver_estoque:'Olhando o estoque',preparar_pedido:'Montando o pedido'};
  async function runTool(block){
    const args=block.input&&typeof block.input==='object'?block.input:{};
    const done=(value,failed)=>({type:'tool_result',tool_use_id:block.id,content:typeof value==='string'?value:JSON.stringify(value),...(failed?{is_error:true}:{})});
    try{
      if(Object.hasOwn(reads,block.name)){wait(LABELS[block.name]||'Um instante');return done(await reads[block.name](args));}
      if(!Object.hasOwn(writes,block.name))return done('Ferramenta desconhecida.',true);
      if(queued)return done('Não foi mostrado: a pessoa escreveu uma mensagem nova antes. Nada foi gravado.');
      const plan=await writes[block.name](args);wait('');
      const answer=await confirmCard(plan);
      if(answer.ok)return done({confirmado_e_salvo:true,...answer.data});
      if(answer.error)return done(`A pessoa confirmou, mas não foi salvo: ${answer.error}`,true);
      return done(answer.reason==='mensagem'?'A pessoa não confirmou e escreveu outra mensagem. Nada foi gravado.':'A pessoa tocou em Cancelar. Nada foi gravado.');
    }catch(error){return done(error.message||'Erro ao usar a ferramenta.',true);}
  }

  // ---------- Conversa ----------
  function context(){
    const now=new Date(),parts=[`Agora: ${now.toLocaleDateString('pt-BR',{weekday:'long',day:'2-digit',month:'2-digit',year:'numeric'})}, ${now.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})} (hoje é ${bridge.today()})`,`Etapas do quadro: ${stages().map(s=>`${s.id} = ${s.label}`).join('; ')}`,...events];
    events=[];return `<contexto>\n${parts.join('\n')}\n</contexto>\n`;
  }
  async function loop(){
    const mine=++run,alive=()=>mine===run;
    setBusy(true);
    try{
      for(let step=0;step<16;step++){
        wait('Pensando');
        // Só acrescenta mensagens. O Claude recusa a conversa se algo anterior for alterado.
        let answer;
        try{answer=await call({messages:history});}
        catch(error){if(error.code!=='ocupado'||!alive())throw error;await new Promise(r=>setTimeout(r,2500));if(!alive())return;answer=await call({messages:history});}
        if(!alive())return;
        wait('');
        const content=Array.isArray(answer?.content)?answer.content:[],uses=content.filter(b=>b.type==='tool_use');
        // Resposta interrompida pode trazer uma ação pela metade: mostra o aviso e não executa nada.
        if(!['end_turn','tool_use'].includes(answer?.stop_reason)||(answer.stop_reason==='tool_use')!==uses.length>0){
          const why={refusal:'Não posso ajudar com esse pedido. Tente escrever de outro jeito.',max_tokens:'A resposta ficou longa demais e foi cortada. Peça uma parte por vez.',model_context_window_exceeded:'A conversa ficou longa demais. Toque em Nova conversa.'};
          say(why[answer?.stop_reason]||'A resposta veio incompleta. Tente de novo.');return;
        }
        if(content.length)history.push({role:'assistant',content});
        content.filter(b=>b.type==='text').forEach(b=>say(b.text));
        if(answer.stop_reason==='end_turn')return;
        const results=[];
        for(const block of uses){results.push(await runTool(block));if(!alive())return;}
        if(queued){results.push({type:'text',text:context()+queued});queued='';}
        history.push({role:'user',content:results});
      }
      say('Parei aqui porque foram muitos passos seguidos. Diga como quer continuar.');
    }catch(error){
      if(!alive())return;
      wait('');
      if(['ausente','acesso','config','chave','login'].includes(error.code))checkedAt=0;
      add('assistant-bubble assistant-bot',el=>{
        el.append(error.message);
        const again=document.createElement('button');again.type='button';again.className='button secondary';again.style.cssText='display:block;margin-top:10px';again.textContent='Tentar de novo';
        again.addEventListener('click',()=>{if(busy)return;el.remove();loop();});el.append(again);
      });
    }finally{if(alive()){wait('');setBusy(false);}}
  }
  function send(value){
    const text=str(value,15000);
    if(card){
      if(!text)return;
      human(text);input.value='';grow();
      if(/^(sim|pode( sim)?|ok|confirm[ao]r?|isso|certo)[\s.!]*$/i.test(text))card.accept();
      else{queued=text;card.cancel('mensagem');}
      return;
    }
    if(busy||(!text&&!photo))return;
    human(text,photo?.url);
    const content=[];
    if(photo)content.push({type:'image',source:{type:'base64',media_type:'image/jpeg',data:photo.data}});
    content.push({type:'text',text:context()+(text||'Veja a foto.')});
    history.push({role:'user',content});
    input.value='';setPhoto(null);grow();chips();loop();
  }
  function grow(){input.style.height='';if(on&&input.value)input.style.height=Math.min(200,input.scrollHeight+2)+'px';}

  // ---------- Foto ----------
  function setPhoto(value){
    photo=value;$('agentPhoto').hidden=!value;$('agentPhoto').replaceChildren();$('agentFile').value='';
    if(!value)return;
    const img=document.createElement('img'),remove=document.createElement('button');img.src=value.url;img.alt='Foto escolhida';remove.type='button';remove.className='button quiet';remove.textContent='Tirar foto da mensagem';remove.addEventListener('click',()=>setPhoto(null));
    $('agentPhoto').append(img,remove);
  }
  async function pick(file){
    if(!file)return;
    const source=URL.createObjectURL(file);
    try{
      const img=new Image();img.src=source;await img.decode();
      const scale=Math.min(1,1400/Math.max(img.naturalWidth,img.naturalHeight)),canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,canvas.width,canvas.height);g.drawImage(img,0,0,canvas.width,canvas.height);
      const url=canvas.toDataURL('image/jpeg',.82);setPhoto({url,data:url.slice(url.indexOf(',')+1)});
    }catch(_){say('Não consegui abrir essa foto. Tente uma imagem JPG ou PNG.');}
    finally{URL.revokeObjectURL(source);}
  }

  window.FeitoAgente={active:()=>on};
  $('assistantMessageForm').addEventListener('submit',event=>{event.preventDefault();if(on)send(input.value);});
  input.addEventListener('input',grow);
  input.addEventListener('keydown',event=>{if(on&&event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&matchMedia('(pointer:fine)').matches){event.preventDefault();send(input.value);}});
  $('agentNew').addEventListener('click',reset);
  $('agentAttach').addEventListener('click',()=>$('agentFile').click());
  $('agentFile').addEventListener('change',event=>pick(event.target.files[0]));
  window.addEventListener('feito:assistant-saved',event=>{const d=event.detail;events.push(`A pessoa salvou o pedido ${d.code} de ${d.client}, total ${money(d.total)}.`);});
  window.addEventListener('feito:assistant-open',check);
})();
