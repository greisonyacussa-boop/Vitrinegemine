const assert = require('node:assert/strict');
const { aggregateTraffic, aggregateFunnel, campaignSlug } = require('../assets/analytics');
const now = Date.parse('2026-12-27T12:00:00Z'), date = '2026-12-27T10:00:00Z';
const events = [
{session_id:'s1',event_type:'page_view',referrer:'instagram',campaign:'natal',created_at:date},
{session_id:'s1',event_type:'add_to_cart',created_at:date},
{session_id:'s2',event_type:'page_view',referrer:'direto',created_at:date},
{session_id:'s2',event_type:'add_to_cart',created_at:date},
{session_id:'s3',event_type:'page_view',referrer:'whatsapp',created_at:date},
{session_id:'s3',event_type:'add_to_cart',created_at:date},
];
const orders = [
{analytics_session_id:'s1',status:'delivered',paid_at:date,created_at:date},
{analytics_session_id:'s3',status:'awaiting_payment',mp_preference_id:'x',created_at:date},
{status:'paid',paid_at:date,created_at:date},
{status:'paid',created_at:date},
];
const f = aggregateFunnel(events,orders,now);
assert.deepEqual([f.visits,f.carts,f.checkouts,f.paid,f.paidOrders,f.unattributed,f.abandoned],[3,3,2,1,2,1,1]);
assert.equal(f.campaigns.find(g=>g.campaign==='natal').paid,1);
assert.equal(campaignSlug('Promoção Natal'),'promocao-natal');
assert.equal(campaignSlug('email@domain.com'),null);
assert.equal(aggregateTraffic([{event_type:'page_view',referrer:'__proto__'}]).topOrigins[0].count,1);
console.log('Funil e campanha OK');
