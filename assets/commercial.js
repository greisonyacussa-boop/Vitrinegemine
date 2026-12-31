(function(){
"use strict";
const el=id=>document.getElementById(id);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money=v=>Number(v/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const inputValue=v=>v==null?"":(v/100).toFixed(2);
let data=null, sequence=0;
const days=()=>Number(el("commercialDays").value);
async function call(operation,extra={}){
  const {data:session}=await supabaseClient.auth.getSession();
  if(!session?.session?.access_token)throw Error("Entre como administrador.");
  const r=await fetch("/api/admin?action=commercial",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+session.session.access_token},body:JSON.stringify({operation,days:days(),...extra}),cache:"no-store"});
  const json=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(r.status===429?(json.message||"Limite de consultas atingido. Tente mais tarde."):r.status===401||r.status===403?"Acesso administrativo necessário.":json.message||"Não foi possível concluir. Confira a conexão.");
  return json;
}
const metric=(label,value,sub)=>'<div class="rounded-xl border border-white/10 bg-black/25 p-3"><p class="text-xs text-gray-400">'+label+'</p><p class="text-xl sm:text-2xl font-bold text-white mt-1 break-words">'+esc(value)+'</p><p class="text-xs text-gray-500 mt-1">'+esc(sub||"")+'</p></div>';
function render(d,ms){
  const complete=d.coveredOrders>0;
  el("commercialMetrics").innerHTML=metric("Receita recebida",money(d.cashCents),d.paidOrders+" pedidos confirmados")+metric("Ticket médio",d.paidOrders?money(Math.round(d.cashCents/d.paidOrders)):"—","Sem saldo de carteira")+metric("Contribuição de caixa",complete?money(d.contributionCents):"—",d.coveredOrders+" de "+d.paidOrders+" pedidos com custos")+metric("Custos e taxas informados",complete?money(d.costCents+d.feeCents+d.otherCents):"—","Somente pedidos completos");
  el("commercialInsights").innerHTML=d.insights.slice(0,3).map(x=>'<div class="border-l-2 border-violet-400 pl-3"><b class="text-white text-sm">'+esc(x.title)+'</b><p class="text-xs text-gray-300 mt-1">'+esc(x.text)+'</p></div>').join("");
  el("commercialHealth").innerHTML=[
    ["API e banco responderam",ms+" ms"],["Pagamentos aguardando > 30 min (7 dias)",d.pending],["Itens com erro de provedor (período)",d.deliveryIssues],["Itens manuais não entregues (período)",d.manualWaiting],["Estoque baixo (sem variantes)",d.lowStock]
  ].map(([name,v])=>'<div class="flex items-center justify-between gap-3 py-1 border-b border-white/5"><span class="text-gray-300">'+name+'</span><b class="text-white">'+esc(v)+'</b></div>').join("");
  const products=d.products.slice(0,30);
  el("commercialProducts").innerHTML='<p class="text-xs text-gray-400 mb-2">Receita externa: descontos e carteira já deduzidos; contribuição dos produtos com custos completos, rateio por valor dos itens. Não é lucro contábil. Produto pode ser comprado sem abrir detalhes.</p>'+
  (products.length?'<table class="w-full text-xs text-left text-gray-300 min-w-[520px]"><thead><tr><th class="p-2">Produto</th><th class="p-2">Vistas</th><th class="p-2">Un.</th><th class="p-2">Receita</th><th class="p-2">Contribuição parcial</th></tr></thead><tbody>'+products.map(p=>'<tr class="border-t border-white/10"><td class="p-2">'+esc(p.name)+'</td><td class="p-2">'+p.views+'</td><td class="p-2">'+p.quantity+'</td><td class="p-2">'+money(p.cashCents)+'</td><td class="p-2">'+(p.coveredQuantity?money(p.contributionCents)+' ('+p.coveredQuantity+'/'+p.quantity+' un.)':"—")+'</td></tr>').join("")+'</tbody></table>':'<p class="text-xs text-gray-500">Sem vendas ou visualizações no período.</p>');
  el("commercialChannels").innerHTML='<h5 class="text-sm font-bold text-white mb-2">Origem das compras confirmadas</h5>'+ (d.channels.length?d.channels.slice(0,15).map(c=>'<p class="text-xs text-gray-300 py-2 border-t border-white/10">'+esc(c.channel)+' · '+c.orders+' pedido(s) · '+money(c.cashCents)+'</p>').join(""):'<p class="text-xs text-gray-500">Sem compras confirmadas.</p>');
  const ordered=[...d.recordable].sort((a,b)=>Number(a.complete)-Number(b.complete));
  el("commercialCosts").innerHTML=ordered.length?ordered.map(o=>'<details class="rounded-xl border border-white/10 p-3" id="commercial-order-'+esc(o.id)+'"><summary class="cursor-pointer text-sm text-white">#'+esc(o.id.slice(0,8))+' • '+money(o.cashCents)+' • '+esc(new Date(o.paidAt).toLocaleDateString("pt-BR"))+' <span class="text-xs '+(o.complete?'text-emerald-300':'text-amber-300')+'">'+(o.complete?'Completo':'Pendente')+'</span></summary><form class="space-y-2 mt-3" onsubmit="event.preventDefault();saveCommercialCosts(\''+esc(o.id)+'\',this)">'+o.items.map(it=>'<label class="block text-xs text-gray-300">'+esc(it.name)+' ('+esc(it.quantity)+' un.) — custo total R$<input required min="0" max="10000000" step="0.01" type="number" data-item="'+esc(it.id)+'" value="'+inputValue(it.costCents)+'" class="mt-1 rounded-lg w-full bg-gray-900 text-white p-2 border border-white/10"></label>').join("")+'<div class="grid grid-cols-2 gap-2"><label class="text-xs text-gray-300">Taxa de pagamento R$<input required min="0" max="10000000" step="0.01" type="number" name="fee" value="'+inputValue(o.feeCents)+'" class="mt-1 w-full bg-gray-900 rounded-lg p-2 text-white"></label><label class="text-xs text-gray-300">Outros custos R$<input required min="0" max="10000000" step="0.01" type="number" name="other" value="'+inputValue(o.otherCents)+'" class="mt-1 w-full bg-gray-900 rounded-lg p-2 text-white"></label></div><button type="submit" class="bg-emerald-600 text-white font-bold rounded-xl px-3 py-2 text-xs">Salvar custos</button><p role="status" class="cost-status text-xs text-gray-300"></p></form></details>').join(""):'<p class="text-xs text-gray-400">Nenhum pedido pago no período.</p>';
  if(d.paidOrders>d.recordable.length)el("commercialCosts").insertAdjacentHTML("beforeend",'<p class="text-xs text-gray-400">Até 150 pedidos recentes são editáveis nesta consulta. Reduza o período para outros pedidos recentes.</p>');
  el("commercialAIState").textContent=d.geminiConfigured?"Gemini configurado":"Gemini pendente de chave";
  el("commercialAskBtn").disabled=!d.geminiConfigured;
  el("commercialAnswer").textContent=d.geminiConfigured?"":"As oportunidades acima já funcionam por regras, sem chave de IA. Configure GEMINI_API_KEY na Vercel para habilitar as perguntas.";
}
let dashboardSequence=0;
window.loadAdminDashboard=async function(){
  const version=++dashboardSequence, status=el("dashStatus");
  if(!status)return;
  for(const id of ["dashCash","dashContribution"])el(id).textContent="—";
  el("dashPaid").textContent="Pagamentos confirmados";
  el("dashCoverage").textContent="Custos e taxas registrados";
  status.textContent="Consultando indicadores financeiros…";
  try{
    const [today,month]=await Promise.all([call("snapshot",{days:1}),call("snapshot",{days:30})]);
    if(version!==dashboardSequence||!isAdminAuthenticated)return;
    const a=today.data,b=month.data;
    el("dashCash").textContent=a.capped?"—":money(a.cashCents);
    el("dashPaid").textContent=a.capped?"Limite de registros atingido":a.paidOrders+" pedidos confirmados";
    el("dashContribution").textContent=!b.capped&&b.coveredOrders>0?money(b.contributionCents):"—";
    el("dashCoverage").textContent=b.capped?"Limite de registros atingido":b.coveredOrders+" de "+b.paidOrders+" pedidos com custos"+(b.coveredOrders<b.paidOrders?" · parcial":"");
    status.textContent="Receita externa confirmada; contribuição dos pedidos com custos informados, não lucro contábil. Atualizado às "+new Date().toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
  }catch(e){if(version===dashboardSequence)status.textContent="Indicadores financeiros indisponíveis. "+e.message;}
};
window.loadCommercial=async function(){
  const version=++sequence;data=null;el("commercialStatus").textContent="Consultando indicadores…";el("commercialAskBtn").disabled=true;
  for(const id of ["commercialMetrics","commercialInsights","commercialHealth","commercialProducts","commercialChannels","commercialCosts"])el(id).textContent="";
  try{
    const start=performance.now(),r=await call("snapshot");
    if(version!==sequence)return;data=r.data;render(data,Math.round(performance.now()-start));
    el("commercialStatus").textContent="Atualizado em "+new Date(data.checkedAt).toLocaleString("pt-BR")+" • Carteira usada: "+money(data.walletCents)+" • Descontos: "+money(data.discountCents)+(data.capped?" • Limite de registros atingido; reduza o período.":"");
  }catch(e){if(version===sequence)el("commercialStatus").textContent=e.message;}
};
window.saveCommercialCosts=async function(id,form){
  const status=form.querySelector(".cost-status"),btn=form.querySelector("button[type=submit]");
  const parse=input=>Math.round(Number(input.value)*100);
  if(!form.reportValidity())return;
  const itemCosts={};form.querySelectorAll("[data-item]").forEach(n=>itemCosts[n.dataset.item]=parse(n));
  btn.disabled=true;status.textContent="Salvando…";
  try{await call("save_costs",{orderId:id,itemCosts,feeCents:parse(form.elements.fee),otherCents:parse(form.elements.other)});status.textContent="Custos registrados.";await window.loadCommercial();}
  catch(e){status.textContent=e.message;btn.disabled=false;}
};
window.commercialPreset=q=>{el("commercialQuestion").value=q;el("commercialQuestion").focus();};
window.askCommercial=async function(){
  const q=el("commercialQuestion").value.trim(),btn=el("commercialAskBtn"),answer=el("commercialAnswer"),version=sequence;
  if(!q||!data?.geminiConfigured)return;
  btn.disabled=true;answer.textContent="Analisando indicadores…";
  try{const r=await call("ask",{question:q});if(version===sequence)answer.textContent=r.answer||r.message||"Sem resposta.";}
  catch(e){if(version===sequence)answer.textContent=e.message;}
  finally{if(version===sequence)btn.disabled=false;}
};
})();