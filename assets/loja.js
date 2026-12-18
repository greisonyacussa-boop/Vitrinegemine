// Loja completa UltraView: conta do cliente, Meus pedidos, checkout online
// (Mercado Pago) e aba de pedidos/entregas no Admin.
// Carregado depois do script principal do index.html; usa os globais dele
// (supabaseClient, isCloudMode, storeConfigured, cart, products, settings,
// showToast, formatBRL). WhatsApp aqui é só suporte, nunca checkout.

(function () {
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

  const ORDER_STATUS = {
    awaiting_payment: 'Aguardando pagamento',
    paid: 'Pago',
    manual_pending: 'Entrega pendente',
    delivered: 'Entregue',
    cancelled: 'Cancelado',
    expired: 'Expirado',
  };
  const ITEM_STATUS = {
    pending: 'Aguardando pagamento',
    manual_pending: 'Entrega pendente — você recebe aqui na plataforma',
    out_of_stock: 'Entrega pendente — você recebe aqui na plataforma',
    delivered: 'Entregue',
  };

  // ---------- Modal de conta / Meus pedidos ----------
  function ensureAccountModal() {
    if (document.getElementById('accountModal')) return;
    const div = document.createElement('div');
    div.id = 'accountModal';
    div.className =
      'fixed inset-0 z-[70] hidden items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto';
    div.innerHTML = `
      <div class="w-full max-w-lg bg-[#13131f] border border-white/10 rounded-2xl p-5 my-8">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-bold text-white">Minha conta</h3>
          <button onclick="closeAccount()" class="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
        <div id="accountBody"></div>
      </div>`;
    document.body.appendChild(div);
  }

  window.closeAccount = function () {
    const m = document.getElementById('accountModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
  };

  window.openAccount = async function () {
    ensureAccountModal();
    const modal = document.getElementById('accountModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    await renderAccount();
  };

  async function currentUser() {
    if (!isCloudMode || !supabaseClient) return null;
    const { data } = await supabaseClient.auth.getSession();
    return data?.session?.user || null;
  }

  async function renderAccount() {
    const body = document.getElementById('accountBody');
    if (!isCloudMode || !supabaseClient) {
      body.innerHTML = `<p class="text-sm text-gray-400">A loja está em configuração. As contas e os pedidos ficam disponíveis assim que o pagamento online for ativado. Para suporte, chame no WhatsApp.</p>`;
      return;
    }
    const user = await currentUser();
    if (!user) {
      body.innerHTML = `
        <form onsubmit="handleAccountAuth(event)" class="space-y-3">
          <input id="accEmail" type="email" required placeholder="Seu e-mail"
            class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
          <input id="accPassword" type="password" required minlength="6" placeholder="Sua senha"
            class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
          <p id="accError" class="hidden text-xs text-rose-400"></p>
          <button class="w-full py-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold text-sm">Entrar</button>
          <button type="button" onclick="handleAccountAuth(event, true)"
            class="w-full py-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-sm">Criar conta</button>
          <p class="text-[11px] text-gray-500">Sua conta guarda seus pedidos e entregas aqui na plataforma.</p>
        </form>`;
      return;
    }
    body.innerHTML = `
      <div class="flex items-center justify-between mb-4">
        <p class="text-sm text-gray-300 truncate">${esc(user.email)}</p>
        <button onclick="handleAccountLogout()" class="text-xs text-rose-400 hover:text-rose-300 shrink-0 ml-3">Sair</button>
      </div>
      <h4 class="text-sm font-bold text-white mb-2">Meus pedidos</h4>
      <div id="myOrders" class="space-y-3 text-sm text-gray-400">Carregando…</div>`;
    await renderMyOrders(user);
  }

  window.handleAccountAuth = async function (e, signUp) {
    e.preventDefault();
    const email = document.getElementById('accEmail').value.trim();
    const password = document.getElementById('accPassword').value;
    const errEl = document.getElementById('accError');
    const { data, error } = signUp
      ? await supabaseClient.auth.signUp({ email, password })
      : await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) {
      errEl.textContent = signUp ? 'Não foi possível criar a conta. Tente entrar.' : 'E-mail ou senha inválidos.';
      errEl.classList.remove('hidden');
      return;
    }
    if (signUp && !data.session) {
      errEl.textContent = 'Conta criada. Confirme pelo e-mail e depois entre.';
      errEl.className = 'text-xs text-emerald-400';
      return;
    }
    showToast(signUp ? 'Conta criada!' : 'Bem-vindo!', 'success');
    await refreshAdminFlag();
    await renderAccount();
  };

  window.handleAccountLogout = async function () {
    await supabaseClient.auth.signOut();
    isAdminAuthenticated = false;
    await renderAccount();
  };

  async function renderMyOrders(user) {
    const box = document.getElementById('myOrders');
    const { data: orders, error } = await supabaseClient
      .from('orders')
      .select('id,status,total_cents,created_at,order_items(id,name_snapshot,quantity,delivery_type,delivery_status,deliveries(content,created_at))')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) { box.textContent = 'Não foi possível carregar seus pedidos.'; return; }
    if (!orders.length) { box.textContent = 'Você ainda não fez pedidos.'; return; }
    box.innerHTML = orders.map((o) => `
      <div class="bg-[#0a0a0f] border border-white/10 rounded-xl p-3.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-gray-500">${new Date(o.created_at).toLocaleString('pt-BR')}</span>
          <span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30">${esc(ORDER_STATUS[o.status] || o.status)}</span>
        </div>
        <p class="text-sm font-bold text-white mt-1">${formatBRL(o.total_cents / 100)}</p>
        ${(o.order_items || []).map((it) => `
          <div class="mt-2 pt-2 border-t border-white/5">
            <p class="text-xs text-gray-200">${it.quantity}x ${esc(it.name_snapshot)}</p>
            <p class="text-[11px] text-gray-500">${esc(ITEM_STATUS[it.delivery_status] || it.delivery_status)}</p>
            ${(it.deliveries || []).map((d) => `
              <div class="mt-1.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                <p class="text-[11px] font-semibold text-emerald-300 mb-0.5">Seu acesso:</p>
                <p class="text-xs text-emerald-100 break-all whitespace-pre-wrap select-all">${esc(d.content)}</p>
              </div>`).join('')}
          </div>`).join('')}
      </div>`).join('');
  }

  // ---------- Admin flag (perfil com is_admin) ----------
  window.refreshAdminFlag = async function () {
    isAdminAuthenticated = false;
    if (!isCloudMode || !supabaseClient) return;
    const user = await currentUser();
    if (!user) return;
    const { data } = await supabaseClient
      .from('profiles').select('is_admin').eq('id', user.id).maybeSingle();
    isAdminAuthenticated = Boolean(data?.is_admin);
  };

  // ---------- Checkout online ----------
  window.checkoutOnline = async function () {
    if (!cart.length) return;
    if (!storeConfigured) {
      showToast('Pagamento online em configuração. Chame no WhatsApp para suporte.', 'info');
      return;
    }
    const user = await currentUser();
    if (!user) {
      showToast('Entre ou crie sua conta para finalizar a compra.', 'info');
      toggleCart(false);
      openAccount();
      return;
    }
    const btn = document.getElementById('checkoutOnlineBtn');
    btn.disabled = true;
    btn.querySelector('span').textContent = 'Gerando pagamento…';
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          items: cart.map((i) => ({ id: i.productId, quantity: i.qty })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkoutUrl) {
        const msg = data.error === 'out_of_stock'
          ? `Sem estoque de códigos para: ${data.product || 'um item do carrinho'}`
          : 'Não foi possível gerar o pagamento. Tente de novo.';
        showToast(msg, 'error');
        return;
      }
      cart = [];
      saveCart();
      updateCartBadge();
      window.location.href = data.checkoutUrl;
    } catch (err) {
      showToast('Erro de conexão ao gerar o pagamento.', 'error');
    } finally {
      btn.disabled = false;
      btn.querySelector('span').textContent = 'Pagar online';
    }
  };

  // ---------- Admin: aba Pedidos & Entregas ----------
  function ensureAdminOrdersTab() {
    if (document.getElementById('tabBtn-orders')) return;
    const tabsBar = document.getElementById('tabBtn-products')?.parentElement;
    const productsTab = document.getElementById('adminTab-products');
    if (!tabsBar || !productsTab) return;
    const btn = document.createElement('button');
    btn.id = 'tabBtn-orders';
    btn.className = 'admin-tab-btn px-4 py-2 rounded-xl text-sm font-semibold transition whitespace-nowrap bg-white/5 text-gray-300 hover:bg-white/10';
    btn.textContent = 'Pedidos & Entregas';
    btn.onclick = () => switchAdminTab('orders');
    tabsBar.appendChild(btn);
    const panel = document.createElement('div');
    panel.id = 'adminTab-orders';
    panel.className = 'hidden space-y-5';
    panel.innerHTML = `
      <div>
        <h3 class="text-sm font-bold text-white mb-2">Entregas manuais pendentes</h3>
        <div id="adminPendingDeliveries" class="space-y-3 text-sm text-gray-400">Carregando…</div>
      </div>
      <div>
        <h3 class="text-sm font-bold text-white mb-2">Estoque de códigos (entrega automática)</h3>
        <div class="bg-[#0a0a0f] border border-white/10 rounded-xl p-3.5 space-y-2.5">
          <select id="stockProductSelect" class="w-full bg-[#13131f] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-violet-500"></select>
          <textarea id="stockCodesInput" rows="4" placeholder="Um código por linha"
            class="w-full bg-[#13131f] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-violet-500"></textarea>
          <button onclick="adminAddStockCodes()" class="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold">Adicionar códigos</button>
          <p id="stockCountInfo" class="text-[11px] text-gray-500"></p>
        </div>
      </div>
      <div>
        <h3 class="text-sm font-bold text-white mb-2">Pedidos recentes</h3>
        <div id="adminOrdersList" class="space-y-3 text-sm text-gray-400">Carregando…</div>
      </div>`;
    productsTab.parentElement.appendChild(panel);
  }

  window.renderAdminOrders = async function () {
    ensureAdminOrdersTab();
    const pendingBox = document.getElementById('adminPendingDeliveries');
    const ordersBox = document.getElementById('adminOrdersList');
    const select = document.getElementById('stockProductSelect');
    if (!pendingBox) return;
    if (!isCloudMode || !supabaseClient) {
      pendingBox.textContent = 'Conecte o Supabase para ver pedidos e entregas.';
      ordersBox.textContent = '';
      return;
    }
    select.innerHTML = products
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${p.deliveryType === 'auto' ? 'automática' : 'manual'})</option>`)
      .join('');
    select.onchange = updateStockCount;
    updateStockCount();

    const { data: items, error } = await supabaseClient
      .from('order_items')
      .select('id,name_snapshot,quantity,delivery_status,orders(id,status,created_at,user_id)')
      .in('delivery_status', ['manual_pending', 'out_of_stock'])
      .order('created_at', { ascending: true })
      .limit(50);
    if (error) {
      pendingBox.textContent = 'Não foi possível carregar as entregas pendentes.';
    } else if (!items.length) {
      pendingBox.textContent = 'Nenhuma entrega manual pendente. 🎉';
    } else {
      pendingBox.innerHTML = items.map((it) => `
        <div class="bg-[#0a0a0f] border border-amber-500/30 rounded-xl p-3.5">
          <p class="text-sm font-bold text-white">${it.quantity}x ${esc(it.name_snapshot)}</p>
          <p class="text-[11px] text-gray-500">${new Date(it.orders.created_at).toLocaleString('pt-BR')} • ${esc(ORDER_STATUS[it.orders.status] || it.orders.status)}</p>
          <textarea id="manualContent-${it.id}" rows="2" placeholder="Cole aqui o acesso/código para o cliente"
            class="w-full mt-2 bg-[#13131f] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-violet-500"></textarea>
          <button onclick="adminSendManual('${it.id}')" class="mt-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Enviar entrega</button>
        </div>`).join('');
    }

    const { data: orders, error: ordErr } = await supabaseClient
      .from('orders')
      .select('id,status,total_cents,created_at,order_items(name_snapshot,quantity,delivery_status)')
      .order('created_at', { ascending: false })
      .limit(30);
    if (ordErr) { ordersBox.textContent = 'Não foi possível carregar os pedidos.'; return; }
    ordersBox.innerHTML = orders.length
      ? orders.map((o) => `
        <div class="bg-[#0a0a0f] border border-white/10 rounded-xl p-3.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-gray-500">${new Date(o.created_at).toLocaleString('pt-BR')}</span>
            <span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30">${esc(ORDER_STATUS[o.status] || o.status)}</span>
          </div>
          <p class="text-sm font-bold text-white mt-1">${formatBRL(o.total_cents / 100)}</p>
          ${(o.order_items || []).map((it) => `<p class="text-xs text-gray-400 mt-0.5">${it.quantity}x ${esc(it.name_snapshot)} — ${esc(ITEM_STATUS[it.delivery_status] || it.delivery_status)}</p>`).join('')}
        </div>`).join('')
      : 'Nenhum pedido ainda.';
  };

  async function updateStockCount() {
    const select = document.getElementById('stockProductSelect');
    const info = document.getElementById('stockCountInfo');
    if (!select || !info || !isCloudMode) return;
    const { count, error } = await supabaseClient
      .from('delivery_stock')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', select.value)
      .eq('status', 'available');
    info.textContent = error ? '' : `Códigos disponíveis deste produto: ${count ?? 0}`;
  }

  window.adminAddStockCodes = async function () {
    const productId = document.getElementById('stockProductSelect').value;
    const codes = document.getElementById('stockCodesInput').value
      .split('\n').map((s) => s.trim()).filter(Boolean);
    if (!productId || !codes.length) {
      showToast('Escolha o produto e cole pelo menos um código.', 'info');
      return;
    }
    const { error } = await supabaseClient
      .from('delivery_stock')
      .insert(codes.map((content) => ({ product_id: productId, content })));
    if (error) { showToast('Erro ao salvar códigos. Confira se você é admin.', 'error'); return; }
    document.getElementById('stockCodesInput').value = '';
    showToast(`${codes.length} código(s) adicionado(s) ao estoque.`, 'success');
    updateStockCount();
  };

  window.adminSendManual = async function (orderItemId) {
    const content = document.getElementById(`manualContent-${orderItemId}`).value.trim();
    if (!content) { showToast('Cole o acesso antes de enviar.', 'info'); return; }
    const { data, error } = await supabaseClient.rpc('admin_send_manual_delivery', {
      p_order_item_id: orderItemId,
      p_content: content,
    });
    if (error || data !== 'delivered') {
      showToast('Não foi possível enviar a entrega.', 'error');
      return;
    }
    showToast('Entrega enviada para o cliente na plataforma!', 'success');
    renderAdminOrders();
  };

  // Retorno do Mercado Pago: abre Meus pedidos para o cliente ver a entrega.
  document.addEventListener('DOMContentLoaded', () => {
    ensureAdminOrdersTab();
    const params = new URLSearchParams(window.location.search);
    if (params.get('checkout') === 'success') {
      showToast('Pagamento recebido! Sua entrega aparece em Minha conta.', 'success');
      setTimeout(() => openAccount(), 600);
    } else if (params.get('checkout') === 'pending') {
      showToast('Pagamento pendente. Assim que aprovar, a entrega aparece em Minha conta.', 'info');
    } else if (params.get('checkout') === 'failure') {
      showToast('Pagamento não concluído. Você pode tentar de novo.', 'error');
    }
  });
})();
