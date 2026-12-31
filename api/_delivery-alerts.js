// Best-effort admin alerts after an existing fulfillment attempt.
// Only notification rows are written; no payment, order, inventory or supplier changes.
const {db}=require("./_lib");
const {ORDER_ID}=require("./_payment-guard");
const STATES=["provider_error","provider_uncertain","out_of_stock"];
const TITLES={provider_error:"Falha na entrega automática",provider_uncertain:"Entrega com resultado incerto",out_of_stock:"Entrega sem estoque"};
async function queueDeliveryAlerts(orderId,{dbImpl=db}={}){
  if(!ORDER_ID.test(String(orderId||"")))return 0;
  try{
    const [order]=await dbImpl("orders?id=eq."+orderId+"&select=id,status,total_cents,paid_at,mp_payment_id");
    if(!order||!["paid","manual_pending","delivered"].includes(order.status)||!order.paid_at||!order.mp_payment_id||!(order.total_cents>0))return 0;
    const items=await dbImpl("order_items?order_id=eq."+orderId+"&delivery_status=in.("+STATES.join(",")+")&select=id,delivery_status&limit=100");
    if(!items?.length)return 0;
    const admins=await dbImpl("profiles?is_admin=eq.true&select=id&limit=100");
    const rows=[];
    for(const item of items){
      const title=TITLES[item.delivery_status];
      if(!title||!ORDER_ID.test(String(item.id||"")))continue;
      for(const admin of admins||[]){
        if(!ORDER_ID.test(String(admin.id||"")))continue;
        rows.push({user_id:admin.id,order_id:null,type:"system",title,
          body:"Pedido #"+orderId.slice(0,8)+". Consulte Minha Loja > Segurança e Pedidos & Entregas. "+(item.delivery_status==="provider_uncertain"?"Confira o fornecedor antes de reenviar.":""),
          dedupe_key:"delivery_alert:"+item.id+":"+item.delivery_status+":"+admin.id});
      }
    }
    if(rows.length)await dbImpl("notifications?on_conflict=dedupe_key",{method:"POST",prefer:"resolution=ignore-duplicates,return=minimal",body:JSON.stringify(rows)});
    return rows.length;
  }catch(e){console.warn("delivery_alert_queue_failed",e?.status||"internal");return 0;}
}
module.exports={queueDeliveryAlerts};
