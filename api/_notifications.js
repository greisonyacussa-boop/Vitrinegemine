// Regras puras das notificações do cliente (testáveis sem banco).
function notificationTitle(type) {
  return {
    message: 'Nova mensagem da UltraView',
    system: 'Atualização do seu pedido',
    delivery: 'Entrega liberada',
    broadcast: 'Comunicado da UltraView',
  }[type] || 'Notificação';
}
function validBroadcast({ title, body } = {}) {
  const t = String(title || '').trim();
  const b = String(body || '').trim();
  if (t.length < 1 || t.length > 160) return null;
  if (b.length < 1 || b.length > 2000) return null;
  return { title: t, body: b };
}
function unreadCount(notifications) {
  return (notifications || []).filter((n) => !n.read_at).length;
}
module.exports = { notificationTitle, validBroadcast, unreadCount };
