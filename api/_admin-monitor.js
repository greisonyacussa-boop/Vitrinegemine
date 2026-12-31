// Admin-only read-only monitoring. No supplier calls, no delivery or payment mutations.
const {configured,send,db,authUser,readJson}=require("./_lib");
const {ORDER_ID,PAYMENT_ID,matchesApprovedPayment,lookupPayment}=require("./_payment-guard");
const {checkRateLimit,sendRateLimited}=require("./_rate-limit");
const {iptvProductReady,KNOWN_PROVIDERS}=require("./_iptv");
const PAID=new Set(["paid","manual_pending","delivered"]);
const FAILED=new Set(["provider_error","provider_uncertain","out_of_stock"]);
const LIMIT=1000;
const validProof=o=>PAID.has(o.status)&&Boolean(o.paid_at)&&PAYMENT_ID.test(String(o.mp_payment_id||""));
const positive=o=>Number.isInteger(o.total_cents)&&o.total_cents>0;
function summarize(orders,products,{capped=false,catalogCapped=false,now=Date.now(),providers=KNOWN_PROVIDERS}={}){
  const providerMap=new Map(providers.map(p=>[String(p.id).toLowerCase(),p]));
  const findings=[],paymentIds=new Map(),providerIds=new Map(),rows=[];
  const totals={recordedCents:0,proofCents:0,missingProofCents:0,awaitingCents:0,zeroOrders:0,paidOrders:0,missingProofOrders:0,failures:0,duplicates:0,configIssues:0};
  const add=(kind,orderId,product,reason,level="warning")=>findings.push({kind,orderId,product,reason,level});
  for(const o of orders){
    const paid=PAID.has(o.status),proof=validProof(o),amount=positive(o)?o.total_cents:0;
    if(paid&&amount){
      totals.paidOrders++;totals.recordedCents+=amount;
      if(proof)totals.proofCents+=amount;
      else {totals.missingProofCents+=amount;totals.missingProofOrders++;add("payment",o.id,null,"Status pago sem comprovante de pagamento gravado.","critical");}
    }
    if(paid&&o.total_cents===0)totals.zeroOrders++;
    if(o.status==="awaiting_payment")totals.awaitingCents+=amount;
    if(o.mp_payment_id&&PAYMENT_ID.test(String(o.mp_payment_id))){
      const key=String(o.mp_payment_id),previous=paymentIds.get(key);
      if(previous&&previous!==o.id){totals.duplicates++;add("duplicate",o.id,null,"ID de pagamento repetido em outro pedido do período.","critical");}
      else paymentIds.set(key,o.id);
    }
    let issue=false;
    for(const it of o.order_items||[]){
      const name=String(it.name_snapshot||"Produto").slice(0,120);
      const external=["api","iptv"].includes(it.delivery_type);
      const fulfilled=it.delivery_status==="delivered"||Boolean(it.provider_order_id);
      if(fulfilled&&amount&&!proof){issue=true;add("delivery",o.id,name,"Item liberado ou registrado no provedor sem comprovação local de pagamento.","critical");}
      if(fulfilled&&o.total_cents===0&&it.delivery_type==="api"){issue=true;add("delivery",o.id,name,"Entrega Ggram de valor zero; requer conferência.","critical");}
      if(FAILED.has(it.delivery_status)){issue=true;totals.failures++;add("failure",o.id,name,it.delivery_status==="provider_uncertain"?"Envio incerto: conferir fornecedor antes de reenviar.":it.delivery_status==="out_of_stock"?"Entrega sem estoque.":"Falha de entrega registrada no provedor.");}
      if(paid&&it.delivery_status==="manual_pending"&&now-Date.parse(o.paid_at||o.created_at)>3600000){issue=true;add("pending",o.id,name,"Entrega manual pendente há mais de uma hora.");}
      if(external&&it.provider_order_id&&!it.renew_of_item_id){
        const scope=it.delivery_type==="iptv"?it.iptv_provider_id:it.provider_url;
        if(scope){
          const key=JSON.stringify([it.delivery_type,scope,String(it.provider_order_id)]),prev=providerIds.get(key);
          if(prev&&prev!==it.id){issue=true;totals.duplicates++;add("duplicate",o.id,name,"Identificador do provedor repetido em outro item não identificado como renovação.","critical");}
          else providerIds.set(key,it.id);
        }
      }
    }
    if(amount&&(paid||o.mp_payment_id||issue))rows.push({id:o.id,status:o.status,totalCents:amount,paidAt:o.paid_at,proof,canVerify:PAYMENT_ID.test(String(o.mp_payment_id||""))});
  }
  for(const p of products){
    if(!p.active)continue;
    let reason;
    if(p.delivery_type==="api")reason="Produto ativo ainda configurado para Ggram; atendimento manual recomendado.";
    else if(p.delivery_type==="auto"&&!String(p.delivery_message||"").trim())reason="Entrega automática sem mensagem configurada.";
    else if(p.delivery_type==="iptv"){
      const key=String(p.iptv_provider_id||"wmanage").trim().toLowerCase();
      const provider=providerMap.get(key)||KNOWN_PROVIDERS.find(x=>x.id===key);
      if(!provider||!["granorbit","wmanage"].includes(provider.adapter)||provider.active===false)reason="Servidor IPTV não identificado ou desativado; conferir configuração.";
      else if(!iptvProductReady(p,provider))reason=provider.adapter==="granorbit"?"Granorbit sem duração válida.":"IPTV Warez/wmanage sem duração, plano ou pacote válido.";
    }
    if(reason){totals.configIssues++;add("configuration",null,String(p.name||"Produto").slice(0,120),reason);}
  }
  findings.sort((a,b)=>Number(b.level==="critical")-Number(a.level==="critical"));
  return {totals,findings:findings.slice(0,200),findingsCount:findings.length,rows:rows.slice(0,100),rowsCount:rows.length,ordersCount:orders.length,productsCount:products.length,capped,catalogCapped,checkedAt:new Date(now).toISOString()};
}
async function pages(path,dbImpl=db){
  const rows=[];
  for(let offset=0;offset<LIMIT;offset+=100){
    const batch=await dbImpl(path+"&limit=100&offset="+offset);
    if(!Array.isArray(batch))throw Error("invalid_data");
    rows.push(...batch);
    if(batch.length<100)return {rows,capped:false};
  }
  return {rows,capped:true};
}
async function snapshot(days,dbImpl=db){
  const since=encodeURIComponent(new Date(Date.now()-days*86400000).toISOString());
  const fields="id,status,total_cents,mp_payment_id,created_at,paid_at,order_items(id,name_snapshot,delivery_type,delivery_status,provider_order_id,provider_url,iptv_provider_id,renew_of_item_id)";
  const [orders,products,providers]=await Promise.all([
    pages("orders?or=(created_at.gte."+since+",paid_at.gte."+since+")&select="+fields+"&order=created_at.desc,id.desc",dbImpl),
    pages("products?active=eq.true&select=id,name,active,delivery_type,delivery_message,iptv_plan_id,iptv_provider_id,iptv_duration_days,iptv_package_iptv,iptv_package_p2p&order=id.asc",dbImpl),
    dbImpl("iptv_providers?select=id,adapter,active&limit=100")
  ]);
  return summarize(orders.rows,products.rows,{capped:orders.capped,catalogCapped:products.capped,providers:Array.isArray(providers)?providers:[]});
}
// The fulfillment guard is unchanged. Only the admin's read-only query observes safe HTTP diagnostics.
function diagnosticError(state){return Object.assign(new Error("payment_lookup_unavailable"),{monitorState:state});}
async function lookupWithDiagnostics(paymentId,{fetchImpl=fetch,token}={}){
  let status=0;
  let payment;
  try{
    payment=await lookupPayment(paymentId,{token,fetchImpl:async(...args)=>{
      const response=await fetchImpl(...args);status=response.status;return response;
    }});
  }catch(e){
    throw diagnosticError(e?.name==="TimeoutError"||e?.name==="AbortError"?"provider_timeout":status>=200&&status<300?"provider_response_invalid":"provider_network");
  }
  if(payment&&typeof payment==="object"&&!Array.isArray(payment))return payment;
  const state=status===404?"provider_not_found":status===401||status===403?"provider_access_denied":status===429?"provider_rate_limited":status>=500?"provider_unavailable":status===0?"provider_not_configured":status>=200&&status<300?"provider_response_invalid":"provider_request_rejected";
  throw diagnosticError(state);
}
const DIAGNOSTIC_STATES=new Set(["provider_not_found","provider_access_denied","provider_rate_limited","provider_unavailable","provider_not_configured","provider_response_invalid","provider_request_rejected","provider_timeout","provider_network"]);
async function verify(orderId,{dbImpl=db,lookup=lookupWithDiagnostics}={}){
  if(!ORDER_ID.test(String(orderId||"")))return {state:"invalid"};
  const [o]=await dbImpl("orders?id=eq."+orderId+"&select=id,status,total_cents,mp_payment_id,paid_at");
  if(!o)return {state:"not_found"};
  if(!positive(o)||!PAYMENT_ID.test(String(o.mp_payment_id||"")))return {state:"no_proof"};
  let payment;
  try{payment=await lookup(o.mp_payment_id);}catch(e){return {state:DIAGNOSTIC_STATES.has(e?.monitorState)?e.monitorState:"unavailable"};}
  if(!payment)return {state:"unavailable"};
  return {state:matchesApprovedPayment(payment,o,o.mp_payment_id)?(validProof(o)?"confirmed":"local_mismatch"):"mismatch"};
}
function makeHandler({dbImpl=db,authenticated=authUser,isConfigured=configured,limit=checkRateLimit,lookup=lookupWithDiagnostics}={}){
  return async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    if(req.method!=="POST")return send(res,405,{error:"method_not_allowed"});
    if(!isConfigured())return send(res,503,{error:"not_configured"});
    try{
      const user=await authenticated(req);if(!user)return send(res,401,{error:"login_required"});
      if(!ORDER_ID.test(String(user.id||"")))return send(res,403,{error:"admin_only"});
      const [profile]=await dbImpl("profiles?id=eq."+user.id+"&select=is_admin");
      if(profile?.is_admin!==true)return send(res,403,{error:"admin_only"});
      const body=await readJson(req);
      if(body.operation==="snapshot"){
        const hit=await limit(req,{bucket:"admin_monitor_snapshot",key:user.id,limit:12,windowSeconds:60});
        if(!hit.allowed)return sendRateLimited(res,hit);
        const days=[7,30,90].includes(Number(body.days))?Number(body.days):30;
        return send(res,200,{ok:true,data:await snapshot(days,dbImpl)});
      }
      if(body.operation==="verify"){
        const hit=await limit(req,{bucket:"admin_monitor_verify",key:user.id,limit:20,windowSeconds:60});
        if(!hit.allowed)return sendRateLimited(res,hit);
        return send(res,200,{ok:true,...await verify(body.orderId,{dbImpl,lookup})});
      }
      return send(res,400,{error:"invalid_operation"});
    }catch(e){console.error("admin_monitor_failed",e?.status||"internal");return send(res,500,{error:"monitor_failed"});}
  };
}
module.exports=makeHandler();
module.exports.summarize=summarize;
module.exports.verify=verify;
module.exports.makeHandler=makeHandler;
module.exports.pages=pages;
module.exports.lookupWithDiagnostics=lookupWithDiagnostics;
