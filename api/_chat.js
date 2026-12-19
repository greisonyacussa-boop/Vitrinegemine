// Regras puras do chat por pedido (testáveis sem banco).
function canAccessChat({ userId, isAdmin, order }) {
  if (!userId || !order) return false;
  return Boolean(isAdmin) || order.user_id === userId;
}
function senderRoleFor({ userId, isAdmin, order }) {
  if (!canAccessChat({ userId, isAdmin, order })) return null;
  return isAdmin ? 'admin' : 'customer';
}
function validMessage(content) {
  const text = String(content || '').trim();
  return text.length >= 1 && text.length <= 2000 ? text : null;
}
// Filtros da lista de compras (busca, período em dias, status).
function filterPurchases(orders, { query = '', periodDays = 0, status = 'todos', now = Date.now() } = {}) {
  const q = String(query).trim().toLowerCase();
  return (orders || []).filter((o) => {
    if (status !== 'todos' && o.status !== status) return false;
    if (periodDays > 0 && now - new Date(o.created_at).getTime() > periodDays * 86400000) return false;
    if (!q) return true;
    const items = (o.order_items || []).map((i) => i.name_snapshot).join(' ');
    return `${o.id} ${items}`.toLowerCase().includes(q);
  });
}
module.exports = { canAccessChat, senderRoleFor, validMessage, filterPurchases };
