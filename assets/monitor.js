(function(){
"use strict";
const el=id=>document.getElementById(id);
const text=(tag,value,cls)=>{const n=document.createElement(tag);n.className=cls||"";n.textContent=String(value??"");return n;};
const money=c=>Number(c/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
let data=null,sequence=0;
async function request(payload){
 const {data:session}=await supabaseClient.auth.getSession();
 const token=session?.session?.access_token;if(!token)throw Error("Entre novamente como administrador.");
 const r=await fetch("/api/admin?action=monitor",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},body:JSON.stringify(payload),cache:"no-store"});
 const out=await r.json().catch(()=>({}));
 if(!r.ok||!out.ok)throw Error(r.status===429?"Muitas consultas. Aguarde um minuto.":r.status===401||r.status===403?"Acesso administrativo necessário.":"Não foi possível consultar. Tente novamente.");
 return out;
}
function metric(label,value,detail){
 const card=text("div","","rounded-xl border border-white/10 bg-black/25 p-3 min-w-0");
 card.append(text("p",label,"text-xs text-gray-400"),text("p",value,"text-lg font-bold text-white break-words mt-1"),text("p",detail,"text-xs text-gray-500 mt-1"));return card;
}
window.paintMonitorFindings=function(){
 const root=el("monitorFindings");root.replaceChildren();
 if(!data)return;
 const type=el("monitorFilter").value,list=data.findings.filter(f=>!type||f.kind===type);
 if(!list.length)root.append(text("p",data.findingsCount>data.findings.length?"Nenhum alerta deste tipo na lista exibida.":"Nenhum alerta identificado nesta consulta.","text-sm text-gray-400"));
 for(const f of list){
   const card=text("article","",f.level==="critical"?"rounded-xl border border-rose-500/40 p-3 bg-rose-500/5":"rounded-xl border border-amber-500/25 p-3 bg-amber-500/5");
   card.append(text("p",f.level==="critical"?"Conferência prioritária":"Atenção","text-xs font-bold "+(f.level==="critical"?"text-rose-300":"text-amber-300")),text("p",f.reason,"text-sm text-white"));
   if(f.orderId||f.product)card.append(text("p",[f.orderId?"Pedido #"+f.orderId.slice(0,8):"",f.product||""].filter(Boolean).join(" · "),"text-xs text-gray-400 mt-1 break-words"));
   root.append(card);
 }
 if(data.findingsCount>data.findings.length)root.append(text("p","Exibindo os 200 primeiros alertas, de "+data.findingsCount+". Reduza o período.","text-xs text-amber-300"));
};
const messages={confirmed:"Confirmado pelo Mercado Pago",local_mismatch:"Pagamento aprovado, mas registro local divergente",mismatch:"Pagamento não corresponde aos critérios de confirmação; conferir no Mercado Pago",no_proof:"Sem ID de pagamento verificável",unavailable:"Consulta indisponível — não conclusiva",provider_not_found:"Mercado Pago não localizou o pagamento com a credencial atual (404). Confira na conta que recebeu a venda.",provider_access_denied:"Mercado Pago recusou a credencial ou o acesso (401/403). Confira a conta e a autorização.",provider_rate_limited:"Limite temporário de consultas do Mercado Pago (429). Tente novamente depois.",provider_unavailable:"Mercado Pago indisponível no momento (5xx). Tente novamente.",provider_not_configured:"Credencial de consulta não configurada. Confira a Vercel.",provider_response_invalid:"Resposta inesperada do Mercado Pago; não conclusiva.",provider_request_rejected:"Mercado Pago recusou a consulta. Confira o pagamento no painel.",provider_timeout:"Tempo limite da consulta ao Mercado Pago. Tente novamente.",provider_network:"Falha de comunicação com Mercado Pago. Tente novamente.",not_found:"Pedido não encontrado",invalid:"Pedido inválido"};
function paintPayments(){
 const root=el("monitorPayments");root.replaceChildren();
 if(!data.rows.length)root.append(text("p","Nenhum pedido elegível para conferência no período.","text-sm text-gray-400"));
 for(const o of data.rows){
   const card=text("article","","rounded-xl bg-black/25 border border-white/10 p-3");
   const line=text("div","","flex flex-wrap gap-2 items-center justify-between");
   const desc=text("div","","min-w-0");desc.append(text("p","#"+o.id.slice(0,8)+" · "+money(o.totalCents),"font-bold text-sm text-white"),text("p",o.proof?"Comprovante local registrado":"Comprovante local ausente ou status divergente","text-xs "+(o.proof?"text-gray-400":"text-amber-300")));
   line.append(desc);
   const status=text("p","","text-xs mt-2");status.setAttribute("role","status");
   const btn=text("button","Conferir pagamento","rounded-lg bg-violet-600 text-white text-xs font-semibold p-2 disabled:opacity-40");btn.type="button";btn.disabled=!o.canVerify;
   btn.onclick=async()=>{btn.disabled=true;status.textContent="Consultando Mercado Pago…";try{const result=await request({operation:"verify",orderId:o.id});status.textContent=messages[result.state]||"Consulta inconclusiva";status.className="text-xs mt-2 "+(result.state==="confirmed"?"text-emerald-300":"text-amber-300");}catch(e){status.textContent=e.message;}finally{btn.disabled=false;}};
   if(!o.canVerify)status.textContent="Sem ID de pagamento. Confira no painel do Mercado Pago.";
   line.append(btn);card.append(line,status);root.append(card);
 }
 if(data.rowsCount>data.rows.length)root.append(text("p","Exibindo os 100 pedidos mais recentes de "+data.rowsCount+". Reduza o período para consultar outros.","text-xs text-amber-300"));
}
window.loadAdminMonitor=async function(){
 const v=++sequence;data=null;
 for(const id of ["monitorMetrics","monitorFindings","monitorPayments"])el(id).replaceChildren();
 el("monitorStatus").textContent="Consultando registros da loja…";
 if(!isAdminAuthenticated||!isCloudMode){el("monitorStatus").textContent="Entre como administrador da loja conectada.";return;}
 if(typeof window.refreshPushCards==="function")window.refreshPushCards();
 try{
   const result=await request({operation:"snapshot",days:Number(el("monitorDays").value)});
   if(v!==sequence||!isAdminAuthenticated)return;
   data=result.data;const t=data.totals;
   el("monitorMetrics").append(metric("Valor registrado",money(t.recordedCents),t.paidOrders+" pedidos pagos na loja"),metric("Com comprovante local",money(t.proofCents),"Ainda não conciliado com o MP"),metric("Sem comprovante local",money(t.missingProofCents),t.missingProofOrders+" pedidos para conferir"),metric("Aguardando pagamento",money(t.awaitingCents),"Não é receita"),metric("Falhas de entrega",t.failures,"Itens com erro ou falta de estoque"),metric("Duplicidades",t.duplicates,"Indícios para conferência"),metric("Configurações a revisar",t.configIssues,"Produtos ativos"),metric("Pedidos de valor zero",t.zeroOrders,"Inclui testes e descontos"));
   el("monitorStatus").textContent=data.ordersCount+" pedidos e "+data.productsCount+" produtos ativos consultados · "+data.findingsCount+" alertas · "+new Date(data.checkedAt).toLocaleString("pt-BR")+(data.capped||data.catalogCapped?" · Limite de 1.000 registros atingido; resultado parcial.":"");
   window.paintMonitorFindings();paintPayments();
 }catch(e){if(v===sequence)el("monitorStatus").textContent=e.message;}
};
})();
