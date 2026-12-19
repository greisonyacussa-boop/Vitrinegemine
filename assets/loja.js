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
    provider_pending: 'Pendente — enviando ao provedor',
    provider_processing: 'Pendente — enviando ao provedor',
    processing: 'Em andamento',
    partial: 'Parcialmente entregue',
    cancelled: 'Cancelado',
    provider_error: 'Entrega pendente — você recebe aqui na plataforma',
    provider_uncertain: 'Entrega pendente — você recebe aqui na plataforma',
  };

  // Abas de Meus pedidos: status de cada aba (espelha api/_orders.js).
  const ORDER_TABS = [
    { id: 'todos', label: 'Todos', statuses: null, empty: 'Você ainda não fez pedidos.' },
    { id: 'pendentes', label: 'Pendentes', statuses: ['awaiting_payment'], empty: 'Nenhum pedido aguardando pagamento. 🎉' },
    { id: 'pagos', label: 'Pagos', statuses: ['paid', 'manual_pending'], empty: 'Nenhum pedido pago aguardando entrega.' },
    { id: 'entregues', label: 'Entregues', statuses: ['delivered'], empty: 'Nenhum pedido entregue ainda. Suas entregas aparecem aqui.' },
    { id: 'cancelados', label: 'Cancelados', statuses: ['cancelled', 'expired'], empty: 'Nenhum pedido cancelado.' },
  ];
  let myOrdersCache = [];
  let myOrdersTab = 'todos';
  function ordersInTab(tabId) {
    const tab = ORDER_TABS.find((t) => t.id === tabId) || ORDER_TABS[0];
    if (!tab.statuses) return myOrdersCache;
    return myOrdersCache.filter((o) => tab.statuses.includes(o.status));
  }
  window.setMyOrdersTab = function (tabId) {
    myOrdersTab = tabId;
    paintMyOrders();
  };
  function paintMyOrders() {
    const box = document.getElementById('myOrders');
    if (!box) return;
    const tabsHtml = `<div class="flex flex-wrap gap-1.5 mb-3">${ORDER_TABS.map((t) => {
      const count = ordersInTab(t.id).length;
      const active = t.id === myOrdersTab;
      return `<button onclick="setMyOrdersTab('${t.id}')" class="text-[11px] font-semibold px-2.5 py-1.5 rounded-full border ${active ? 'bg-violet-600 text-white border-violet-500' : 'bg-white/5 text-gray-300 border-white/10 hover:bg-white/10'}">${t.label} (${count})</button>`;
    }).join('')}</div>`;
    const list = ordersInTab(myOrdersTab);
    const tab = ORDER_TABS.find((t) => t.id === myOrdersTab) || ORDER_TABS[0];
    if (!list.length) {
      box.innerHTML = tabsHtml + `<p class="text-sm text-gray-400 py-2">${tab.empty}</p>`;
      return;
    }
    box.innerHTML = tabsHtml + list.map((o) => orderCardHtml(o)).join('');
  }
  function orderCardHtml(o) {
    return `
      <div class="bg-[#0a0a0f] border border-white/10 rounded-xl p-3.5 mb-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-gray-500">${new Date(o.created_at).toLocaleString('pt-BR')}</span>
          <span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/30">${esc(ORDER_STATUS[o.status] || o.status)}</span>
        </div>
        <p class="text-sm font-bold text-white mt-1">${formatBRL(o.total_cents / 100)}</p>
        ${o.status === 'awaiting_payment' ? `
        <div class="flex gap-2 mt-2">
          <button onclick="payOrderAgain('${o.id}', this)" class="flex-1 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold">Pagar agora / trocar forma</button>
          <button onclick="cancelMyOrder('${o.id}', this)" class="py-2 px-3 rounded-lg bg-white/5 hover:bg-rose-500/20 border border-white/10 text-rose-300 text-xs font-semibold">Cancelar</button>
        </div>` : ''}
        ${(o.order_items || []).map((it) => `
          <div class="mt-2 pt-2 border-t border-white/5">
            <p class="text-xs text-gray-200">${it.quantity}x ${esc(it.name_snapshot)}</p>
            <p class="text-[11px] text-gray-500">${esc(ITEM_STATUS[it.delivery_status] || it.delivery_status)}${it.delivery_type === 'api' && it.delivery_target ? ` • para: ${esc(it.delivery_target)}` : ''}${it.delivery_type === 'api' && it.provider_remains !== null && it.provider_remains !== undefined ? ` • faltam ${esc(it.provider_remains)}` : ''}</p>
            ${(it.deliveries || []).map((d) => `
              <div class="mt-1.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                <p class="text-[11px] font-semibold text-emerald-300 mb-0.5">Seu acesso:</p>
                <p class="text-xs text-emerald-100 break-all whitespace-pre-wrap select-all">${esc(d.content)}</p>
              </div>`).join('')}
          </div>`).join('')}
      </div>`;
  }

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
      <div class="flex items-center justify-between mb-2">
        <h4 class="text-sm font-bold text-white">Meus pedidos</h4>
        <button onclick="syncMyOrders(this)" class="text-xs text-violet-300 hover:text-violet-200 border border-violet-500/40 rounded-lg px-2.5 py-1">Atualizar pedidos</button>
      </div>
      <div id="myOrders" class="space-y-3 text-sm text-gray-400">Carregando…</div>`;
    await renderMyOrders(user);
    // Confirma pagamentos pendentes direto no Mercado Pago e segue
    // conferindo por ~1 min (entrega aparece sem recarregar).
    window.syncMyOrders(null);
    pollPendingOrders();
    // Atualiza status SMM em andamento (servidor limita a frequência).
    refreshSmmStatus(false);
  }

  window.refreshSmmStatus = async function (rerender = true) {
    if (!isCloudMode || !supabaseClient) return;
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      if (!sessionData?.session) return;
      const res = await fetch('/api/smm-status', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.updated > 0) {
        const user = await currentUser();
        if (user && document.getElementById('myOrders')) await renderMyOrders(user);
        if (document.getElementById('adminOrdersList')) renderAdminOrders();
      } else if (rerender) {
        showToast('Status já atualizado há pouco ou nada em andamento.', 'info');
      }
    } catch (e) { /* status continua visível do banco */ }
  };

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
      .select('id,status,total_cents,created_at,order_items(id,name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_status,provider_remains,provider_start_count,deliveries(content,created_at))')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) { box.textContent = 'Não foi possível carregar seus pedidos.'; return; }
    myOrdersCache = orders || [];
    paintMyOrders();
  }

  async function orderAction(payload) {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    if (!sessionData?.session) return { ok: false, data: { error: 'login_required' } };
    const res = await fetch('/api/order-action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionData.session.access_token}`,
      },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  }

  window.cancelMyOrder = async function (orderId, btn) {
    if (!confirm('Cancelar este pedido aguardando pagamento?')) return;
    btn.disabled = true;
    try {
      const { ok } = await orderAction({ action: 'cancel', orderId });
      showToast(ok ? 'Pedido cancelado.' : 'Não foi possível cancelar agora.', ok ? 'success' : 'error');
      const user = await currentUser();
      if (user) await renderMyOrders(user);
    } catch (e) { showToast('Erro de conexão.', 'error'); btn.disabled = false; }
  };

  window.payOrderAgain = async function (orderId, btn) {
    btn.disabled = true; btn.textContent = 'Gerando pagamento…';
    try {
      const { ok, data } = await orderAction({ action: 'pay', orderId });
      if (ok && data.checkoutUrl) { window.location.href = data.checkoutUrl; return; }
      const msg = data.error === 'out_of_stock' ? 'Sem estoque no momento para este pedido.'
        : data.error === 'delivery_message_missing' ? 'Produto indisponível no momento.'
        : data.error === 'order_not_pending' ? 'Este pedido não está mais aguardando pagamento.'
        : 'Não foi possível gerar o pagamento. Tente de novo.';
      showToast(msg, 'error');
      const user = await currentUser();
      if (user) await renderMyOrders(user);
    } catch (e) { showToast('Erro de conexão.', 'error'); btn.disabled = false; }
  };

  // Pergunta ao Mercado Pago pelos pedidos pendentes (recupera webhook que
  // não chegou) e recarrega a lista com a entrega/mensagem quando pago.
  window.syncMyOrders = async function (btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Atualizando…'; }
    try {
      const { data } = await orderAction({ action: 'sync' });
      const user = await currentUser();
      if (user && document.getElementById('myOrders')) await renderMyOrders(user);
      if (data.updated > 0) showToast('Pagamento confirmado! Sua entrega está no pedido.', 'success');
    } catch (e) { /* lista do banco continua visível */ }
    if (btn) { btn.disabled = false; btn.textContent = 'Atualizar pedidos'; }
  };

  // Polling curto ao abrir Meus pedidos com pagamento pendente: confere
  // algumas vezes sem o cliente precisar recarregar a página.
  let ordersPollTimer = null;
  function pollPendingOrders() {
    clearInterval(ordersPollTimer);
    let tries = 0;
    ordersPollTimer = setInterval(async () => {
      tries += 1;
      if (tries > 4 || !document.getElementById('myOrders')) {
        clearInterval(ordersPollTimer); return;
      }
      await window.syncMyOrders(null);
    }, 15000);
  }

  // ---------- Admin flag (perfil com is_admin) ----------
  window.refreshAdminFlag = async function () {
    isAdminAuthenticated = false;
    if (!isCloudMode || !supabaseClient) return;
    const user = await currentUser();
    if (!user) return;
    const { data, error } = await supabaseClient
      .from('profiles').select('is_admin').eq('id', user.id).maybeSingle();
    if (error) console.error('[loja] falha ao verificar perfil admin:', error.code || '', error.message || error);
    isAdminAuthenticated = Boolean(data?.is_admin);
  };

  // ---------- Checkout online ----------
  window.checkoutOnline = async function () {
    if (!cart.length) return;
    if (!storeConfigured) {
      showToast('Pagamento online em configuração. Chame no WhatsApp para suporte.', 'info');
      return;
    }
    const missingTarget = cart.find((i) => {
      const p = products.find((prod) => prod.id === i.productId);
      return p && p.deliveryType === 'api' && !String(i.target || '').trim();
    });
    if (missingTarget) {
      showToast('Informe o link ou usuário (sem @) do produto de entrega via API no carrinho.', 'error');
      toggleCart(true);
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
          items: cart.map((i) => ({ id: i.productId, quantity: i.qty, target: i.target || null })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkoutUrl) {
        const msg = data.error === 'out_of_stock'
          ? `Sem estoque para: ${data.product || 'um item do carrinho'}`
          : data.error === 'delivery_message_missing'
            ? `Produto automático indisponível no momento: ${data.product || ''}`
          : data.error === 'missing_target'
            ? `Informe o link ou usuário (sem @) para: ${data.product || 'o produto via API'}`
            : data.error === 'smm_not_configured' || data.error === 'smm_product_unconfigured'
              ? `Produto de entrega via API indisponível no momento: ${data.product || ''}`
            : data.error === 'login_required' || data.error === 'auth_error'
              ? 'Sua sessão expirou. Saia, entre de novo na sua conta e tente outra vez.'
            : data.error === 'database_error'
              ? 'Falha temporária ao registrar o pedido. Tente de novo em instantes; se continuar, chame no suporte no WhatsApp.'
            : data.error === 'payment_provider_error'
              ? 'O provedor de pagamento recusou gerar a cobrança agora. Tente de novo em instantes; se continuar, chame no suporte no WhatsApp.'
            : data.error === 'store_not_configured'
              ? 'Pagamento online em configuração. Chame no suporte no WhatsApp.'
              : 'Não foi possível gerar o pagamento. Tente de novo; se continuar, chame no suporte no WhatsApp.';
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
        <h3 class="text-sm font-bold text-white mb-2">Entrega automática por mensagem</h3>
        <div class="bg-[#0a0a0f] border border-white/10 rounded-xl p-3.5 space-y-2">
          <p class="text-xs text-gray-400">Produto automático entrega a <b class="text-gray-200">mensagem de resgate</b> escrita no cadastro do produto, e cada venda consome 1 unidade do estoque dele. Para configurar, edite o produto e preencha <b class="text-gray-200">Mensagem de entrega automática (como resgatar)</b>.</p>
          <div id="autoMessageInfo" class="text-xs text-gray-400"></div>
        </div>
      </div>
      <div>
        <div class="flex items-center justify-between mb-2">
          <h3 class="text-sm font-bold text-white">Pedidos recentes</h3>
          <button onclick="refreshSmmStatus()" class="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold">Atualizar status SMM</button>
        </div>
        <div id="adminOrdersList" class="space-y-3 text-sm text-gray-400">Carregando…</div>
      </div>`;
    productsTab.parentElement.appendChild(panel);
  }

  window.renderAdminOrders = async function () {
    ensureAdminOrdersTab();
    const pendingBox = document.getElementById('adminPendingDeliveries');
    const ordersBox = document.getElementById('adminOrdersList');
    if (!pendingBox) return;
    if (!isCloudMode || !supabaseClient) {
      pendingBox.textContent = 'Conecte o Supabase para ver pedidos e entregas.';
      ordersBox.textContent = '';
      return;
    }
    const autoInfo = document.getElementById('autoMessageInfo');
    if (autoInfo) {
      const autoProducts = products.filter((p) => p.deliveryType === 'auto');
      const semMensagem = autoProducts.filter((p) => !p.hasDeliveryMessage);
      autoInfo.innerHTML = !autoProducts.length
        ? 'Nenhum produto com entrega automática por mensagem ainda.'
        : semMensagem.length
          ? `<span class="text-amber-300">⚠️ Sem mensagem (indisponível/esgotado): ${semMensagem.map((p) => esc(p.name)).join(', ')}</span>`
          : `<span class="text-emerald-300">${autoProducts.length} produto(s) automático(s) com mensagem configurada.</span>`;
    }

    const { data: items, error } = await supabaseClient
      .from('order_items')
      .select('id,name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_service_id,provider_quantity,provider_error,orders(id,status,created_at,user_id)')
      .in('delivery_status', ['manual_pending', 'out_of_stock', 'provider_error', 'provider_uncertain'])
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
          ${it.delivery_type === 'api' ? `<p class="text-[11px] text-cyan-300 mt-1">API SMM • serviço ${esc(it.provider_service_id)} • qtd ${esc(it.provider_quantity)} • para: ${esc(it.delivery_target || '')}</p>
          <p class="text-[11px] text-rose-300 mt-0.5">${it.delivery_status === 'provider_uncertain' ? '⚠️ Envio incerto (timeout): confira no painel do provedor se o pedido existe antes de reenviar. ' : ''}${esc(it.provider_error || '')}</p>
          <button onclick="adminRetrySmm('${it.id}', ${it.delivery_status === 'provider_uncertain'})" class="mt-2 mr-2 px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold">Reenviar para o provedor</button>` : ''}
          <textarea id="manualContent-${it.id}" rows="2" placeholder="Cole aqui o acesso/código para o cliente"
            class="w-full mt-2 bg-[#13131f] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-violet-500"></textarea>
          <button onclick="adminSendManual('${it.id}')" class="mt-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Enviar entrega</button>
        </div>`).join('');
    }

    const { data: orders, error: ordErr } = await supabaseClient
      .from('orders')
      .select('id,status,total_cents,created_at,order_items(name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_order_id,provider_status,provider_charge,provider_remains)')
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
        ${o.status === 'awaiting_payment' ? `
        <div class="flex gap-2 mt-2">
          <button onclick="payOrderAgain('${o.id}', this)" class="flex-1 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold">Pagar agora / trocar forma</button>
          <button onclick="cancelMyOrder('${o.id}', this)" class="py-2 px-3 rounded-lg bg-white/5 hover:bg-rose-500/20 border border-white/10 text-rose-300 text-xs font-semibold">Cancelar</button>
        </div>` : ''}
          ${(o.order_items || []).map((it) => `<p class="text-xs text-gray-400 mt-0.5">${it.quantity}x ${esc(it.name_snapshot)} — ${esc(ITEM_STATUS[it.delivery_status] || it.delivery_status)}${it.delivery_type === 'api' ? ` • ${esc(it.delivery_target || '')}${it.provider_order_id ? ` • pedido provedor #${esc(it.provider_order_id)} (${esc(it.provider_status || '')}${it.provider_remains !== null && it.provider_remains !== undefined ? `, faltam ${esc(it.provider_remains)}` : ''})` : ''}` : ''}</p>`).join('')}
        </div>`).join('')
      : 'Nenhum pedido ainda.';
  };

  window.adminRetrySmm = async function (orderItemId, uncertain) {
    if (uncertain && !confirm('O envio anterior foi incerto (timeout). Você conferiu no painel do provedor que NÃO existe pedido para este link/serviço? Reenviar sem conferir pode duplicar a entrega e o custo.')) return;
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-retry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionData?.session?.access_token || ''}`,
      },
      body: JSON.stringify({ itemId: orderItemId, confirmNotSent: Boolean(uncertain) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast('Não foi possível reenviar. Confira a chave SMM e o saldo no provedor.', 'error'); return; }
    showToast(data.ok ? 'Pedido reenviado ao provedor!' : 'Provedor recusou de novo; veja o motivo na fila.', data.ok ? 'success' : 'error');
    renderAdminOrders();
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
