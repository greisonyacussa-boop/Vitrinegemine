// Loja completa UltraView: conta do cliente, Meus pedidos, checkout online
// (Mercado Pago) e aba de pedidos/entregas no Admin.
// Carregado depois do script principal do index.html; usa os globais dele
// (supabaseClient, isCloudMode, storeConfigured, cart, products, settings,
// showToast, formatBRL). Suporte só pelo site: chat do pedido e área
// do cliente, sem contato externo.

(function () {
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

  // Limite de tentativas de login/cadastro/recuperação neste aparelho.
  // O Supabase Auth também limita no servidor; isto aqui segura o erro
  // repetido e o abuso pelo navegador, com espera crescente.
  const AUTH_LIMITS = {
    login: { max: 8, windowMs: 15 * 60 * 1000, label: 'entrar' },
    signup: { max: 5, windowMs: 60 * 60 * 1000, label: 'criar conta' },
    forgot: { max: 3, windowMs: 60 * 60 * 1000, label: 'pedir recuperação de senha' },
  };
  function authThrottleKey(action, email) {
    const raw = action + ':' + String(email || '').trim().toLowerCase();
    let hash = 5381;
    for (let i = 0; i < raw.length; i++) hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
    return 'uv-auth-' + hash.toString(36);
  }
  function authThrottleCheck(attempts, action, now) {
    const limit = AUTH_LIMITS[action] || AUTH_LIMITS.login;
    const recent = (attempts || []).filter((t) => now - t < limit.windowMs);
    if (recent.length < limit.max) return { ok: true, attempts: recent };
    const retrySeconds = Math.max(1, Math.ceil((recent[0] + limit.windowMs - now) / 1000));
    const minutes = Math.ceil(retrySeconds / 60);
    return {
      ok: false, attempts: recent, retrySeconds,
      message: 'Muitas tentativas para ' + limit.label + '. Aguarde ' +
        (minutes > 1 ? minutes + ' minutos' : '1 minuto') + ' e tente de novo.',
    };
  }
  function authAttempts(action, email) {
    try {
      const raw = localStorage.getItem(authThrottleKey(action, email));
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((t) => typeof t === 'number') : [];
    } catch { return []; }
  }
  window.ultraviewAuthGate = function (action, email) {
    return authThrottleCheck(authAttempts(action, email), action, Date.now());
  };
  window.ultraviewAuthRecord = function (action, email, success) {
    try {
      const key = authThrottleKey(action, email);
      if (success && action === 'login') { localStorage.removeItem(key); return; }
      const now = Date.now();
      const limit = AUTH_LIMITS[action] || AUTH_LIMITS.login;
      const recent = authAttempts(action, email).filter((t) => now - t < limit.windowMs);
      recent.push(now);
      localStorage.setItem(key, JSON.stringify(recent.slice(-20)));
    } catch { /* sem storage, segue sem limite local */ }
  };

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
    box.innerHTML = purchasesHtml();
  }
  // ---- Área do cliente: compras em tabela + filtros + chat ----
  let purchaseFilters = { query: '', periodDays: 0, status: 'todos' };
  let myReviewsByItem = {};
  const STATUS_BADGE = {
    awaiting_payment: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    paid: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    manual_pending: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    delivered: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    cancelled: 'bg-gray-500/15 text-gray-400 border-gray-500/30',
    expired: 'bg-gray-500/15 text-gray-400 border-gray-500/30',
  };
  function filteredPurchases() {
    const q = purchaseFilters.query.trim().toLowerCase();
    return myOrdersCache.filter((o) => {
      if (purchaseFilters.status !== 'todos' && o.status !== purchaseFilters.status) return false;
      if (purchaseFilters.periodDays > 0 && Date.now() - new Date(o.created_at).getTime() > purchaseFilters.periodDays * 86400000) return false;
      if (!q) return true;
      const items = (o.order_items || []).map((i) => i.name_snapshot).join(' ');
      return `${o.id} ${items}`.toLowerCase().includes(q);
    });
  }
  window.setPurchaseFilter = function (key, value) {
    purchaseFilters[key] = key === 'periodDays' ? Number(value) : value;
    paintMyOrders();
    const input = document.getElementById('purchaseSearch');
    if (input && key === 'query') { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  };

  function reviewFormHtml(order, item) {
    if (!item || item.delivery_status !== 'delivered' || !item.product_id) return '';
    const mine = myReviewsByItem[item.id] || {};
    const rating = Number(mine.rating || 0);
    return `<div class="mt-3 rounded-xl bg-black/25 border border-white/10 px-4 py-3" data-review-item="${esc(item.id)}">
      <p class="text-sm font-semibold text-white">${mine.saved ? 'Sua avaliação' : 'Avalie este produto'}</p>
      <div class="flex gap-1 mt-2" role="radiogroup" aria-label="Nota de 1 a 5">
        ${[1,2,3,4,5].map((n)=>`<button type="button" onclick="setReviewRating('${esc(item.id)}',${n})" aria-label="${n} estrela${n===1?'':'s'}" class="text-2xl ${n<=rating?'text-amber-300':'text-gray-600'} hover:text-amber-200"><i class="fa-solid fa-star"></i></button>`).join('')}
      </div>
      <input id="reviewComment-${esc(item.id)}" maxlength="500" value="${esc(mine.comment || '')}" placeholder="Comentário (opcional)" class="mt-2 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white" />
      <button type="button" onclick="saveProductReview('${esc(order.id)}','${esc(item.id)}','${esc(item.product_id)}',this)" class="mt-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-sm font-bold">${mine.saved ? 'Atualizar avaliação' : 'Enviar avaliação'}</button>
    </div>`;
  }
  window.setReviewRating = function (itemId, rating) {
    const draft = document.getElementById('reviewComment-' + itemId);
    myReviewsByItem[itemId] = { ...(myReviewsByItem[itemId] || {}), ...(draft ? { comment: draft.value } : {}), rating };
    paintMyOrders();
  };
  window.saveProductReview = async function (orderId, itemId, productId, btn) {
    const rating = Number((myReviewsByItem[itemId] || {}).rating || 0);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) { showToast('Toque numa estrela para dar a nota.', 'error'); return; }
    const comment = (document.getElementById('reviewComment-' + itemId)?.value || '').trim().slice(0, 500) || null;
    myReviewsByItem[itemId] = { ...(myReviewsByItem[itemId] || {}), rating, comment };
    if (btn) btn.disabled = true;
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (!token) { showToast('Entre na sua conta para avaliar.', 'error'); return; }
      const res = await fetch('/api/order-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ action: 'review_save', orderItemId: itemId, rating, comment }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showToast(data.error === 'review_not_eligible' ? 'Somente compras pagas e entregues da sua conta podem ser avaliadas.' : data.error === 'login_required' ? 'Entre novamente na sua conta para avaliar.' : 'Não foi possível salvar a avaliação. Tente novamente.', 'error');
        return;
      }
      myReviewsByItem[itemId] = { rating: data.rating, comment: data.comment, saved: true };
      showToast('Avaliação salva. Obrigado!', 'success');
      paintMyOrders();
    } catch (err) {
      showToast('Não foi possível salvar a avaliação. Verifique a conexão e tente novamente.', 'error');
    } finally { if (btn) btn.disabled = false; }
  };
  // Renovação IPTV em um clique: mesmo acesso, sem usuário novo. O
  // produto precisa continuar à venda no mesmo servidor.
  function renewIptvHtml(order, item) {
    if (!item || item.delivery_type !== 'iptv' || item.delivery_status !== 'delivered'
        || !item.provider_order_id) return '';
    const prod = findOrderProduct(item);
    if (!prod || !prod.active) return '';
    return `<div class="mt-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-4 py-3">
      <p class="text-sm font-semibold text-emerald-200"><i class="fa-solid fa-rotate-right mr-1.5"></i>Renovar este acesso</p>
      <p class="text-xs text-gray-400 mt-1">Renova o mesmo usuário e senha por mais um período de ${esc(prod.name)}, sem trocar nada no aplicativo.</p>
      <button type="button" onclick="renewIptvAccess('${esc(item.id)}','${esc(prod.id)}')" class="mt-2.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold">Renovar agora — ${formatBRL(prod.price)}</button>
    </div>`;
  }
  window.renewIptvAccess = function (itemId, productId) {
    const prod = products.find((p) => p.id === productId);
    if (!prod || !prod.active) { showToast('Este plano não está mais à venda. Veja os planos IPTV na loja.', 'error'); return; }
    const existing = cart.find((i) => i.productId === productId && i.renewOfItemId === itemId);
    if (!existing) cart.push({ productId, qty: 1, renewOfItemId: itemId });
    saveCart();
    updateCartBadge();
    closeAccount();
    toggleCart(true);
    showToast('Renovação no carrinho: é só pagar para estender o mesmo acesso.', 'success');
  };
  function purchasesHtml() {
    const list = filteredPurchases();
    const rows = list.map((o) => {
      const first = (o.order_items || [])[0] || {};
      const prod = products.find((x) => x.name === first.name_snapshot);
      const img = prod && prod.image ? `<img src="${esc(prod.image)}" alt="" loading="lazy" decoding="async" class="w-16 h-16 rounded-xl object-cover border border-white/10" onerror="this.style.display='none'" />` : `<span class="w-16 h-16 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-300"><i class="fa-solid fa-bolt"></i></span>`;
      return `<tr class="border-t border-white/5 align-top">
        <td class="py-5 pr-4"><div class="flex gap-4 min-w-0"><button onclick="openOrderProduct('${o.id}')" class="shrink-0" title="Ver produto">${img}</button><div><button onclick="openOrderProduct('${o.id}')" class="text-left text-base font-semibold text-white hover:text-violet-300">${esc(first.name_snapshot || 'Pedido')}${(o.order_items||[]).length > 1 ? ` +${o.order_items.length - 1} item(ns)` : ''}</button><p class="text-sm text-gray-500 mt-1">Pedido ${esc(String(o.id).slice(0, 8))}</p>
        ${(o.order_items||[]).flatMap((it)=>(it.deliveries||[]).map((d)=>`<div class="delivery-box mt-1.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-4 py-3 mt-3"><p class="text-sm font-semibold text-emerald-300">Seu acesso:</p><p class="text-base text-emerald-100 delivery-text whitespace-pre-wrap select-all">${esc(d.content)}</p></div>`)).join('')}
        ${(o.order_items||[]).map((it)=>renewIptvHtml(o,it)).join('')}
        ${(o.order_items||[]).map((it)=>reviewFormHtml(o,it)).join('')}
        </div></div></td>
        <td class="py-5 pr-4 text-base text-gray-400 whitespace-nowrap">${new Date(o.created_at).toLocaleDateString('pt-BR')}</td>
        <td class="py-5 pr-4 text-lg font-bold text-white whitespace-nowrap">${formatBRL(o.total_cents / 100)}</td>
        <td class="py-5 pr-4"><span class="text-sm font-bold px-3 py-1.5 whitespace-nowrap rounded-full border ${STATUS_BADGE[o.status] || ''}">${esc(ORDER_STATUS[o.status] || o.status)}</span></td>
        <td class="py-5"><div class="flex flex-wrap gap-2">
          <button onclick="openOrderChat('${o.id}')" class="px-5 py-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold"><i class="fa-solid fa-comments"></i> Chat</button>
          ${o.status === 'awaiting_payment' ? `<button onclick="payOrderAgain('${o.id}', this)" class="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold">Pagar</button><button onclick="cancelMyOrder('${o.id}', this)" class="px-5 py-3 rounded-xl bg-white/5 border border-white/10 text-rose-300 text-sm font-semibold">Cancelar</button>` : ''}
          ${o.status === 'awaiting_payment' && o.recovery_opt_in && !o.recovery_sent_at ? `<button type="button" onclick="optOutRecovery('${esc(o.id)}', this)" class="px-3 py-2 rounded-xl border border-white/10 text-gray-300 text-xs">Não receber lembrete</button>` : ''}
          ${['delivered','cancelled','expired'].includes(o.status) ? `<button onclick="buyAgain('${o.id}')" class="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold"><i class="fa-solid fa-cart-shopping"></i> Comprar novamente</button>` : ''}
        </div></td></tr>`;
    }).join('');
    return `
      <div class="flex flex-col xl:flex-row gap-3 mb-5">
        <input id="purchaseSearch" value="${esc(purchaseFilters.query)}" oninput="setPurchaseFilter('query', this.value)" placeholder="Buscar por produto ou código do pedido" class="flex-1 bg-[#0a0a0f] border border-white/10 rounded-xl px-5 py-4 text-base text-white focus:outline-none focus:border-violet-500" />
        <select onchange="setPurchaseFilter('periodDays', this.value)" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-4 py-4 text-base text-gray-200">
          <option value="0" ${purchaseFilters.periodDays===0?'selected':''}>Período: tudo</option>
          <option value="7" ${purchaseFilters.periodDays===7?'selected':''}>Últimos 7 dias</option>
          <option value="30" ${purchaseFilters.periodDays===30?'selected':''}>Últimos 30 dias</option>
          <option value="90" ${purchaseFilters.periodDays===90?'selected':''}>Últimos 90 dias</option>
        </select>
        <select onchange="setPurchaseFilter('status', this.value)" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-4 py-4 text-base text-gray-200">
          <option value="todos">Status: todos</option>
          ${Object.entries(ORDER_STATUS).map(([k,v])=>`<option value="${k}" ${purchaseFilters.status===k?'selected':''}>${v}</option>`).join('')}
        </select>
      </div>
      ${list.length ? `<div class="overflow-x-auto"><table class="w-full min-w-[820px] text-left"><thead><tr class="text-sm uppercase tracking-wide text-gray-500"><th class="pb-3 pr-4">Produto</th><th class="pb-3 pr-4">Data</th><th class="pb-3 pr-4">Valor</th><th class="pb-3 pr-4">Status</th><th class="pb-2">Ações</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="text-base text-gray-400 py-8">Nenhuma compra encontrada com esses filtros.</p>'}`;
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
          ${o.status === 'awaiting_payment' && o.recovery_opt_in && !o.recovery_sent_at ? `<button type="button" onclick="optOutRecovery('${esc(o.id)}', this)" class="px-3 py-2 rounded-xl border border-white/10 text-gray-300 text-xs">Não receber lembrete</button>` : ''}
        ${(o.order_items || []).map((it) => `
          <div class="mt-2 pt-2 border-t border-white/5">
            <p class="text-xs text-gray-200">${it.quantity}x ${esc(it.name_snapshot)}</p>
            <p class="text-[11px] text-gray-500">${esc(ITEM_STATUS[it.delivery_status] || it.delivery_status)}${it.delivery_type === 'api' && it.delivery_target ? ` • para: ${esc(it.delivery_target)}` : ''}${it.delivery_type === 'api' && it.provider_remains !== null && it.provider_remains !== undefined ? ` • faltam ${esc(it.provider_remains)}` : ''}</p>
            ${(it.deliveries || []).map((d) => `
              <div class="delivery-box mt-1.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                <p class="text-[11px] font-semibold text-emerald-300 mb-0.5">Seu acesso:</p>
                <p class="text-xs text-emerald-100 delivery-text whitespace-pre-wrap select-all">${esc(d.content)}</p>
              </div>`).join('')}
          </div>`).join('')}
      </div>`;
  }

  // ---- Comprar novamente + detalhe do produto a partir da compra ----
  function findOrderProduct(item) {
    if (!item) return null;
    return products.find((p) => p.id === item.product_id)
      || products.find((p) => p.name === item.name_snapshot)
      || null;
  }
  window.buyAgain = function (orderId) {
    const order = myOrdersCache.find((o) => o.id === orderId);
    if (!order) return;
    let added = 0;
    const missing = [];
    (order.order_items || []).forEach((it) => {
      const prod = findOrderProduct(it);
      if (!prod || !prod.active || (typeof isGranorbitProduct === 'function' && isGranorbitProduct(prod))) { missing.push(it.name_snapshot); return; }
      for (let i = 0; i < (it.quantity || 1); i += 1) {
        const vName = it.variant_name || (String(it.name_snapshot || '').startsWith(prod.name + ' — ')
          ? String(it.name_snapshot).slice(prod.name.length + 3) : null);
        const before = (cart.find((c) => c.productId === prod.id && (c.variant || null) === (vName || null)) || {}).qty || 0;
        addToCart(prod.id, vName || undefined);
        const after = (cart.find((c) => c.productId === prod.id && (c.variant || null) === (vName || (typeof productVariants === 'function' && productVariants(prod)[0] || {}).name || null)) || {}).qty || 0;
        if (after > before) added += 1;
      }
    });
    if (added) {
      closeAccount();
      toggleCart(true);
    }
    if (missing.length) {
      showToast(`Não está mais à venda: ${missing.join(', ')}`, 'info');
    } else if (!added) {
      showToast('Produto esgotado no momento.', 'error');
    }
  };
  // Compartilhar produto: link direto que abre o detalhe. O link passa
  // pela rota /api/produto, que serve o Open Graph (nome, preço e foto)
  // para WhatsApp/Instagram e redireciona a pessoa para a loja.
  function productShareUrl(prod) {
    const base = (typeof window !== 'undefined' && window.location && window.location.origin)
      ? window.location.origin : 'https://vitrinegeminee.vercel.app';
    return base + '/api/produto?id=' + encodeURIComponent(prod.id);
  }
  function productShareText(prod) {
    return prod.name + ' por ' + formatBRL(prod.price) + ' na UltraView';
  }
  window.productShareUrl = productShareUrl;
  window.shareProduct = async function (productId) {
    const prod = (typeof products !== 'undefined' ? products : []).find((x) => x.id === productId);
    if (!prod || (typeof isGranorbitProduct === 'function' && isGranorbitProduct(prod))) return;
    const url = productShareUrl(prod);
    const text = productShareText(prod);
    try {
      if (navigator.share) {
        await navigator.share({ title: prod.name, text, url });
        return;
      }
      throw new Error('sem compartilhamento nativo');
    } catch (e) {
      if (e && e.name === 'AbortError') return; // pessoa cancelou
      try {
        await navigator.clipboard.writeText(url);
        showToast('Link do produto copiado! É só colar onde quiser.', 'success');
      } catch (err) {
        showToast('Copie o link do produto: ' + url, 'info');
      }
    }
  };
  function shareButtonHtml(prod) {
    return `<button type="button" onclick="shareProduct('${esc(prod.id)}')" class="mt-3 w-full py-3.5 rounded-2xl bg-white/5 border border-cyan-400/30 text-cyan-200 text-sm font-semibold"><i class="fa-solid fa-share-nodes mr-2"></i>Compartilhar produto</button>`;
  }
  function ensureProductModal() {
    if (document.getElementById('productDetailModal')) return;
    const div = document.createElement('div');
    div.id = 'productDetailModal';
    div.className = 'fixed inset-0 z-[75] hidden items-stretch justify-center p-0 bg-[#13131f]';
    div.innerHTML = `<div class="w-full max-w-5xl mx-auto h-full overflow-y-auto p-5 sm:p-8">
      <div class="flex items-center justify-between mb-5">
        <h3 class="text-2xl font-extrabold text-white">Produto</h3>
        <button onclick="closeProductDetail()" class="w-9 h-9 rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div id="productDetailBody"></div>
    </div>`;
    document.body.appendChild(div);
  }
  window.closeProductDetail = function () {
    const m = document.getElementById('productDetailModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('produto')) {
        url.searchParams.delete('produto');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch (e) {}
  };
  window.openProductDetailById = function (productId) {
    const prod = (typeof products !== 'undefined' ? products : []).find((x) => x.id === productId);
    if (!prod || (typeof isGranorbitProduct === 'function' && isGranorbitProduct(prod))) {
      if (typeof showToast === 'function') showToast('Este plano não está mais à venda. Veja os planos IPTV Warez na loja.', 'info');
      return;
    }
    if (typeof recordRecentlyViewed === 'function') recordRecentlyViewed(prod.id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('produto', prod.id);
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) {}
    renderProductDetail(prod);
  };
  function deliveryLabel(prod) {
    if (prod.deliveryType === 'auto') return 'Entrega automática na plataforma, logo após a confirmação do pagamento.';
    if (prod.deliveryType === 'api') return 'Pedido enviado automaticamente ao provedor após a confirmação do pagamento, usando o link ou usuário informado. O prazo de conclusão pode variar.';
    if (prod.deliveryType === 'iptv') return 'Acesso IPTV criado automaticamente após o pagamento, com usuário, senha e vencimento no seu pedido.';
    return 'Entrega manual pela UltraView aqui na plataforma, após a confirmação do pagamento.';
  }

  function detailVariants(prod) {
    return typeof productVariants === 'function' ? productVariants(prod) : [];
  }
  let detailVariantName = null;
  window.selectDetailVariant = function (productId, name) {
    detailVariantName = name;
    const prod = products.find((x) => x.id === productId);
    if (!prod) return;
    if (typeof selectedVariantByProduct !== 'undefined') selectedVariantByProduct[productId] = name;
    const price = typeof variantPrice === 'function' ? variantPrice(prod, name) : prod.price;
    document.querySelectorAll('[data-detail-price]').forEach((el) => { el.textContent = formatBRL(price); });
    document.querySelectorAll('[data-variant-chip]').forEach((el) => {
      const active = el.getAttribute('data-variant-chip') === name;
      el.className = 'px-4 py-2.5 rounded-xl border text-sm font-bold ' + (active
        ? 'bg-violet-600 border-violet-400 text-white' : 'bg-white/5 border-white/15 text-gray-200 hover:border-violet-400');
      el.setAttribute('aria-pressed', String(active));
    });
  };
  function variantChipsHtml(prod) {
    const list = detailVariants(prod);
    if (!list.length) return '';
    const selected = detailVariantName && list.some((v) => v.name === detailVariantName)
      ? detailVariantName : list[0].name;
    detailVariantName = selected;
    return `<div class="mt-5"><p class="text-sm font-bold text-white mb-2">Escolha a opção</p>
      <div class="flex flex-wrap gap-2">${list.map((v) => `
        <button type="button" data-variant-chip="${esc(v.name)}" aria-pressed="${v.name === selected}"
          ${v.stock === 0 ? 'disabled' : ''} onclick="selectDetailVariant('${prod.id}', this.getAttribute('data-variant-chip'))"
          class="px-4 py-2.5 rounded-xl border text-sm font-bold ${v.name === selected ? 'bg-violet-600 border-violet-400 text-white' : 'bg-white/5 border-white/15 text-gray-200'} ${v.stock === 0 ? 'opacity-40 cursor-not-allowed' : ''}">
          ${esc(v.name)} — ${formatBRL(v.price)}${v.stock === 0 ? ' (esgotado)' : ''}</button>`).join('')}
      </div></div>`;
  }
  window.addDetailToCart = function (productId) {
    addToCart(productId, detailVariantName || undefined);
  };

  // Relacionados: mesma categoria (ou mesma rede/servidor), ativos,
  // com estoque primeiro. Nunca o próprio produto.
  function relatedProducts(prod, max = 8) {
    if (!prod || !Array.isArray(products)) return [];
    const sameGroup = (p) => {
      if (p.id === prod.id || !p.active || (typeof isGranorbitProduct === 'function' && isGranorbitProduct(p))) return false;
      if ((p.category || '') === (prod.category || '')) return true;
      try {
        if (typeof socialNetworkOf === 'function' && socialNetworkOf(prod)
            && socialNetworkOf(p) === socialNetworkOf(prod)) return true;
        if (typeof iptvProviderOf === 'function' && iptvProviderOf(prod)
            && iptvProviderOf(p) === iptvProviderOf(prod)) return true;
      } catch (e) {}
      return false;
    };
    return products.filter(sameGroup)
      .sort((a, b) => {
        const outA = typeof effectiveStock === 'function' && effectiveStock(a) <= 0 ? 1 : 0;
        const outB = typeof effectiveStock === 'function' && effectiveStock(b) <= 0 ? 1 : 0;
        return outA - outB || Number(a.price) - Number(b.price);
      })
      .slice(0, max);
  }
  window.relatedProducts = relatedProducts;
  function relatedHtml(prod) {
    const items = relatedProducts(prod);
    if (!items.length) return '';
    return `<section class="mt-10 pb-24 sm:pb-0" aria-label="Produtos relacionados">
      <h5 class="text-lg font-extrabold text-white mb-3">Você também pode gostar</h5>
      <div class="flex gap-4 overflow-x-auto pb-2">${items.map(sectionCard).join('')}</div>
    </section>`;
  }
  // Coração do detalhe acompanha o toggle sem fechar o modal.
  let detailProductId = null;
  window.refreshProductDetailFavorite = function (productId) {
    if (detailProductId !== productId) return;
    const btn = document.getElementById('detailFavoriteBtn');
    if (!btn || typeof isFavorite !== 'function') return;
    const fav = isFavorite(productId);
    btn.setAttribute('aria-pressed', String(fav));
    btn.innerHTML = `<i class="fa-${fav ? 'solid' : 'regular'} fa-heart mr-2"></i>${fav ? 'Salvo nos favoritos' : 'Salvar nos favoritos'}`;
  };

  function renderProductDetail(prod) {
    detailProductId = prod.id;
    ensureProductModal();
    const modal = document.getElementById('productDetailModal');
    const body = document.getElementById('productDetailBody');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    const out = typeof effectiveStock === 'function' && effectiveStock(prod) <= 0;
    const img = prod.image
      ? `<img src="${esc(prod.image)}" alt="${esc(prod.name)}" width="900" height="600" decoding="async" class="w-full h-72 sm:h-96 object-cover rounded-3xl border border-white/10" onerror="this.style.display='none'" />`
      : `<div class="w-full h-72 sm:h-96 rounded-3xl bg-gradient-to-br from-violet-600/30 to-cyan-600/20 border border-white/10 flex items-center justify-center text-violet-300 text-6xl"><i class="fa-solid fa-bolt"></i></div>`;
    body.innerHTML = `<div class="grid md:grid-cols-2 gap-8 pb-24 sm:pb-0">
      <div>${img}${productVideoHtml(prod)}</div>
      <div>
        <p class="text-sm text-cyan-300 font-semibold">${esc(prod.category || '')}</p>
        <h4 class="text-3xl font-extrabold text-white leading-tight mt-1">${esc(prod.name)}</h4>
        ${typeof automaticDeliveryBadgeHtml === 'function' ? automaticDeliveryBadgeHtml(prod) : ''}
        <p class="text-sm text-gray-500 mt-2">UltraView • entrega na plataforma</p>
        ${typeof ratingHtml === 'function' ? ratingHtml(prod) : ''}
        ${priceWithDiscountHtml(prod, 'text-4xl font-extrabold text-white mt-5')}
        ${variantChipsHtml(prod)}
        <p class="text-base text-gray-300 whitespace-pre-wrap leading-relaxed mt-5">${esc(prod.description || 'Produto digital com entrega aqui na plataforma após a confirmação do pagamento.')}</p>
        <div class="mt-6 space-y-3 text-sm">
          <p class="flex gap-2 text-gray-300"><i class="fa-solid fa-bolt text-emerald-400 mt-0.5"></i><span>${deliveryLabel(prod)}</span></p>
          <p class="flex gap-2 text-gray-300"><i class="fa-solid fa-shield-halved text-violet-400 mt-0.5"></i><span>Garantia UltraView durante o período contratado. Deu problema, chama no chat do pedido.</span></p>
          <p class="flex gap-2 text-gray-300"><i class="fa-solid fa-lock text-cyan-400 mt-0.5"></i><span>Pagamento online protegido pelo Mercado Pago.</span></p>
        </div>
        <button onclick="addDetailToCart('${prod.id}'); closeProductDetail(); toggleCart(true);" ${out ? 'disabled' : ''}
          class="hidden sm:block mt-7 w-full py-4 rounded-2xl text-base font-bold ${out ? 'bg-white/5 text-gray-500' : 'bg-emerald-600 hover:bg-emerald-500 text-white'}">
          ${out ? 'Esgotado no momento' : '<i class="fa-solid fa-cart-shopping"></i> Comprar agora'}</button>
        <button id="detailFavoriteBtn" type="button" onclick="toggleFavorite('${prod.id}')" aria-pressed="${typeof isFavorite === 'function' && isFavorite(prod.id)}" class="mt-3 w-full py-3.5 rounded-2xl bg-white/5 border border-rose-400/30 text-rose-200 text-sm font-semibold"><i class="fa-${typeof isFavorite === 'function' && isFavorite(prod.id) ? 'solid' : 'regular'} fa-heart mr-2"></i>${typeof isFavorite === 'function' && isFavorite(prod.id) ? 'Salvo nos favoritos' : 'Salvar nos favoritos'}</button>
        ${shareButtonHtml(prod)}
        <button onclick="closeProductDetail()" class="mt-3 w-full py-3.5 rounded-2xl bg-white/5 border border-white/10 text-white text-sm font-semibold">Voltar às compras</button>
      </div>
    </div>
    ${relatedHtml(prod)}
    <div class="sm:hidden fixed bottom-0 left-0 right-0 z-[76] bg-[#11111b]/95 backdrop-blur border-t border-white/10 p-4 flex items-center gap-3">
      <span data-detail-price class="text-xl font-extrabold text-white">${formatBRL(typeof variantPrice === 'function' ? variantPrice(prod, detailVariantName) : prod.price)}</span>
      <button onclick="addDetailToCart('${prod.id}'); closeProductDetail(); toggleCart(true);" ${out ? 'disabled' : ''}
        class="flex-1 py-3.5 rounded-2xl text-base font-bold ${out ? 'bg-white/5 text-gray-500' : 'bg-emerald-600 text-white'}">${out ? 'Esgotado' : 'Comprar agora'}</button>
    </div>`;
  }
  window.openOrderProduct = function (orderId) {
    const order = myOrdersCache.find((o) => o.id === orderId);
    const first = order && (order.order_items || [])[0];
    const foundProd = findOrderProduct(first);
    const prod = foundProd && typeof isGranorbitProduct === 'function' && isGranorbitProduct(foundProd) ? null : foundProd;
    ensureProductModal();
    const modal = document.getElementById('productDetailModal');
    const body = document.getElementById('productDetailBody');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    if (!prod) {
      body.innerHTML = `<div class="bg-[#0a0a0f] border border-white/10 rounded-3xl p-8 text-center">
        <p class="text-lg font-bold text-white">${esc(first ? first.name_snapshot : 'Produto')}</p>
        <p class="text-sm text-gray-400 mt-2">Este produto não está mais à venda na loja. Sua entrega continua guardada em Compras.</p>
        <button onclick="closeProductDetail()" class="mt-5 px-6 py-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold">Voltar</button>
      </div>`;
      return;
    }
    const out = typeof effectiveStock === 'function' && effectiveStock(prod) <= 0;
    const img = prod.image
      ? `<img src="${esc(prod.image)}" alt="${esc(prod.name)}" class="w-full h-72 sm:h-96 object-cover rounded-3xl border border-white/10" onerror="this.style.display='none'" />`
      : `<div class="w-full h-72 sm:h-96 rounded-3xl bg-gradient-to-br from-violet-600/30 to-cyan-600/20 border border-white/10 flex items-center justify-center text-violet-300 text-6xl"><i class="fa-solid fa-bolt"></i></div>`;
    body.innerHTML = `<div class="grid md:grid-cols-2 gap-8">
      <div>${img}${productVideoHtml(prod)}</div>
      <div>
        <p class="text-sm text-cyan-300 font-semibold">${esc(prod.category || '')}</p>
        <h4 class="text-3xl font-extrabold text-white leading-tight mt-1">${esc(prod.name)}</h4>
        ${typeof automaticDeliveryBadgeHtml === 'function' ? automaticDeliveryBadgeHtml(prod) : ''}
        <p class="text-sm text-gray-500 mt-2">UltraView • entrega na plataforma</p>
        ${typeof ratingHtml === 'function' ? ratingHtml(prod) : ''}
        ${priceWithDiscountHtml(prod, 'text-4xl font-extrabold text-white mt-5')}
        ${variantChipsHtml(prod)}
        <p class="text-base text-gray-300 whitespace-pre-wrap leading-relaxed mt-5">${esc(prod.description || 'Produto digital com entrega aqui na plataforma após a confirmação do pagamento.')}</p>
        <button onclick="addDetailToCart('${prod.id}'); closeProductDetail(); closeAccount(); toggleCart(true);" ${out ? 'disabled' : ''}
          class="mt-7 w-full py-4 rounded-2xl text-base font-bold ${out ? 'bg-white/5 text-gray-500' : 'bg-emerald-600 hover:bg-emerald-500 text-white'}">
          ${out ? 'Esgotado no momento' : '<i class="fa-solid fa-cart-shopping"></i> Comprar agora'}</button>
        ${shareButtonHtml(prod)}
        <button onclick="closeProductDetail()" class="mt-3 w-full py-3.5 rounded-2xl bg-white/5 border border-white/10 text-white text-sm font-semibold">Voltar às compras</button>
      </div>
    </div>
    ${relatedHtml(prod)}`;
  };

// ---- Vídeo do YouTube no detalhe (além da foto) ----
  // Só o ID validado entra no embed (youtube-nocookie); o player só
  // carrega quando o cliente toca, para a página abrir leve.
  function productYoutubeId(prod) {
    if (!prod || !prod.videoUrl) return null;
    if (typeof youtubeVideoId === 'function') return youtubeVideoId(prod.videoUrl);
    const m = String(prod.videoUrl).match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }
  function productVideoHtml(prod) {
    const id = productYoutubeId(prod);
    if (!id) return '';
    return `<section class="mt-5" aria-label="Vídeo do produto">
      <h5 class="text-base font-extrabold text-white mb-2.5"><i class="fa-brands fa-youtube text-rose-500 mr-1.5"></i>Vídeo do produto</h5>
      <div class="relative w-full aspect-video rounded-3xl overflow-hidden border border-white/10 bg-black">
        <button type="button" onclick="playProductVideo(this,'${id}')" aria-label="Assistir ao vídeo de ${esc(prod.name)}" class="absolute inset-0 w-full h-full group">
          <img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="" loading="lazy" class="w-full h-full object-cover opacity-90 group-hover:opacity-100 transition" onerror="this.style.display='none'" />
          <span class="absolute inset-0 flex items-center justify-center"><span class="w-16 h-16 rounded-full bg-rose-600/95 text-white flex items-center justify-center text-2xl shadow-2xl group-active:scale-95 transition"><i class="fa-solid fa-play ml-1"></i></span></span>
        </button>
      </div>
    </section>`;
  }
  window.productVideoHtml = productVideoHtml;
  window.playProductVideo = function (btn, videoId) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ''))) return;
    const box = btn && btn.parentElement;
    if (!box) return;
    box.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0" title="Vídeo do produto no YouTube" class="absolute inset-0 w-full h-full" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
  };

  // ---- Notificações push com o site fechado (celular e computador) ----
  // Cliente e admin ativam por aparelho. O servidor envia a partir das
  // notificações da conta (pedido, entrega, chat e comunicado); a
  // entrega em si nunca vai no push, só o aviso para abrir a loja.
  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent || '')
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isInstalledApp() {
    return window.matchMedia('(display-mode: standalone)').matches
      || window.navigator.standalone === true;
  }
  function vapidKeyBytes(base64url) {
    const padding = '='.repeat((4 - (base64url.length % 4)) % 4);
    const raw = atob((base64url + padding).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  async function pushApi(action, extra = {}) {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const token = sessionData?.session?.access_token;
    if (!token) return { ok: false, data: { error: 'login_required' } };
    const res = await fetch('/api/order-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...extra }),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  }
  // Dispara o envio das notificações pendentes (efeito colateral: falha
  // aqui nunca desfaz mensagem, entrega ou comunicado já gravados).
  window.dispatchPushNotifications = async function () {
    if (!isCloudMode || !supabaseClient) return;
    try { await pushApi('push_dispatch'); } catch (e) { /* aviso fica na aba */ }
  };
  async function currentPushSubscription() {
    if (!pushSupported()) return null;
    const registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration) return null;
    return registration.pushManager.getSubscription();
  }
  async function paintPushCard(el) {
    if (!el) return;
    const admin = el.dataset.pushAdmin === '1' || isAdminAuthenticated;
    const head = `<p class="text-sm font-bold text-white"><i class="fa-solid fa-bell text-violet-300 mr-1.5"></i>Notificações neste aparelho</p>
      <p class="text-xs text-gray-400 mt-1">Receba aviso de pedido, entrega, mensagem do chat e comunicado mesmo com o site fechado, no celular ou no computador.</p>`;
    const wrap = (inner) => `<div class="rounded-2xl border border-violet-500/30 bg-violet-500/10 p-4 mb-5">${head}${inner}</div>`;
    if (typeof pushConfigured === 'undefined' || !pushConfigured) {
      el.innerHTML = wrap(admin
        ? `<p class="text-xs text-amber-200 mt-3">Falta ativar no servidor: gere o par de chaves abaixo, cole <b>VAPID_PUBLIC_KEY</b> e <b>VAPID_PRIVATE_KEY</b> na Vercel (projeto vitrinegeminee → Settings → Environment Variables), faça redeploy e volte aqui para ativar neste aparelho. A chave privada nunca vai pelo chat.</p>
           <button type="button" onclick="generateVapidKeys(this)" class="mt-3 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Gerar chaves VAPID neste aparelho</button>
           <div data-vapid-output class="mt-3 space-y-2"></div>`
        : '<p class="text-xs text-gray-400 mt-3">Em ativação pela UltraView. Enquanto isso, os avisos ficam nesta aba.</p>');
      return;
    }
    if (!pushSupported()) {
      el.innerHTML = wrap(isIosDevice() && !isInstalledApp()
        ? '<p class="text-xs text-amber-200 mt-3">No iPhone/iPad, primeiro adicione a loja à Tela de Início (Compartilhar → Adicionar à Tela de Início), abra pelo ícone e ative aqui.</p>'
        : '<p class="text-xs text-gray-400 mt-3">Este navegador não suporta notificação push. Tente no Chrome, Edge, Firefox ou Safari atualizado.</p>');
      return;
    }
    if (isIosDevice() && !isInstalledApp()) {
      el.innerHTML = wrap('<p class="text-xs text-amber-200 mt-3">No iPhone/iPad, adicione a loja à Tela de Início (Compartilhar → Adicionar à Tela de Início), abra pelo ícone e ative aqui para receber com o site fechado.</p>');
      return;
    }
    if (Notification.permission === 'denied') {
      el.innerHTML = wrap('<p class="text-xs text-rose-300 mt-3">Notificações bloqueadas neste navegador. Libere nas configurações do site/navegador e volte aqui.</p>');
      return;
    }
    const subscription = await currentPushSubscription().catch(() => null);
    el.innerHTML = wrap(subscription
      ? `<p class="text-xs text-emerald-300 mt-3"><i class="fa-solid fa-circle-check mr-1"></i>Ativadas neste aparelho.</p>
         <div class="flex flex-wrap gap-2 mt-3">
           <button type="button" onclick="sendPushTest(this)" class="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Enviar teste</button>
           <button type="button" onclick="disablePushNotifications(this)" class="px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-gray-200 text-xs font-semibold">Desativar neste aparelho</button>
         </div>`
      : `<button type="button" onclick="enablePushNotifications(this)" class="mt-3 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold"><i class="fa-solid fa-bell mr-1.5"></i>Ativar notificações</button>`);
  }
  window.refreshPushCards = function () {
    document.querySelectorAll('[data-push-card]').forEach((el) => { paintPushCard(el); });
  };
  window.enablePushNotifications = async function (btn) {
    if (btn) btn.disabled = true;
    try {
      const user = await currentUser();
      if (!user) { showToast('Entre na sua conta para ativar as notificações.', 'error'); return; }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('Permissão de notificação não concedida neste aparelho.', 'error');
        return;
      }
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidKeyBytes(vapidPublicKey),
        });
      }
      const { ok, data } = await pushApi('push_subscribe', {
        subscription: subscription.toJSON(),
        userAgent: navigator.userAgent,
      });
      if (!ok) {
        showToast(data.message || 'Não foi possível salvar este aparelho. A migration de push já foi rodada no vitrinegr?', 'error');
        return;
      }
      showToast('Notificações ativadas neste aparelho! 🔔', 'success');
      await window.dispatchPushNotifications();
    } catch (e) {
      showToast('Não foi possível ativar neste aparelho. Confira a permissão do navegador.', 'error');
    } finally {
      if (btn) btn.disabled = false;
      window.refreshPushCards();
    }
  };
  window.disablePushNotifications = async function (btn) {
    if (btn) btn.disabled = true;
    try {
      const subscription = await currentPushSubscription();
      if (subscription) {
        await pushApi('push_unsubscribe', { endpoint: subscription.endpoint }).catch(() => {});
        await subscription.unsubscribe();
      }
      showToast('Notificações desativadas neste aparelho.', 'info');
    } catch (e) {
      showToast('Não foi possível desativar agora.', 'error');
    } finally {
      if (btn) btn.disabled = false;
      window.refreshPushCards();
    }
  };
  window.sendPushTest = async function (btn) {
    if (btn) btn.disabled = true;
    try {
      const { ok, data } = await pushApi('push_test');
      showToast(ok && data.sent > 0
        ? 'Teste enviado! Feche o site e confira a notificação.'
        : (data.message || 'Nenhum aparelho recebeu o teste. Ative neste aparelho primeiro.'),
      ok && data.sent > 0 ? 'success' : 'error');
    } catch (e) {
      showToast('Erro de conexão no teste.', 'error');
    } finally { if (btn) btn.disabled = false; }
  };
  // Gera o par VAPID no navegador do admin: a privada só aparece aqui
  // para colar direto na Vercel; nada é enviado para servidor nenhum.
  window.generateVapidKeys = async function (btn) {
    const box = btn?.closest('[data-push-card]')?.querySelector('[data-vapid-output]');
    if (!box) return;
    btn.disabled = true;
    try {
      const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
      const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
      const toB64url = (bytes) => btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const field = (label, value) => `<label class="block text-[11px] font-semibold text-gray-300">${label}
        <span class="flex gap-2 mt-1"><input readonly value="${value}" onclick="this.select()" class="flex-1 min-w-0 bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-[11px] text-white" />
        <button type="button" onclick="navigator.clipboard.writeText('${value}').then(()=>showToast('Copiado! Cole na Vercel.','success'))" class="px-3 rounded-xl bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold">Copiar</button></span></label>`;
      box.innerHTML = field('VAPID_PUBLIC_KEY (cole na Vercel)', toB64url(publicRaw))
        + field('VAPID_PRIVATE_KEY (cole só na Vercel, nunca no chat)', privateJwk.d)
        + '<p class="text-[11px] text-amber-200">Depois de colar as duas na Vercel, faça redeploy e volte aqui. Se gerar de novo, os aparelhos precisam reativar.</p>';
    } catch (e) {
      box.innerHTML = '<p class="text-xs text-rose-300">Este navegador não conseguiu gerar as chaves. Tente no Chrome atualizado.</p>';
    } finally { btn.disabled = false; }
  };

  // ---------- Modal de conta / Meus pedidos ----------
  function ensureAccountModal() {
    if (document.getElementById('accountModal')) return;
    const div = document.createElement('div');
    div.id = 'accountModal';
    div.className =
      'fixed inset-0 z-[70] hidden items-stretch justify-center p-0 bg-[#13131f]';
    div.innerHTML = `
      <div class="w-full h-full overflow-y-auto bg-[#13131f] p-5 sm:p-8"><div class="w-full max-w-[1440px] mx-auto">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-2xl font-extrabold text-white">Minha conta</h3>
          <button onclick="closeAccount()" class="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
        <div id="accountBody"></div>
      </div></div>`;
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


  // Topo da loja: logado mostra "Área do cliente", deslogado "Entrar".
  window.refreshAccountTopLabel = async function () {
    const label = document.getElementById('accountTopLabel');
    if (!label) return;
    const user = await currentUser();
    label.textContent = user ? 'Área do cliente' : 'Entrar';
    if (typeof refreshNotificationsBadge === 'function') refreshNotificationsBadge();
  };

  // WhatsApp brasileiro: aceita com/sem +55, exige DDD + celular de 9 dígitos.
  function normalizeWhatsappBR(value) {
    let digits = String(value || '').replace(/\D/g, '');
    if (digits.startsWith('55') && digits.length > 11) digits = digits.slice(2);
    if (!/^[1-9][0-9]9[0-9]{8}$/.test(digits)) return null;
    return '55' + digits;
  }
  window.normalizeWhatsappBR = normalizeWhatsappBR;

  async function renderAccount() {
    const body = document.getElementById('accountBody');
    if (!isCloudMode || !supabaseClient) {
      body.innerHTML = `<p class="text-sm text-gray-400">A loja está em configuração. As contas e os pedidos ficam disponíveis assim que o pagamento online for ativado. O suporte é pelo chat do pedido, na sua conta.</p>`;
      return;
    }
    if (passwordRecoveryMode) {
      body.innerHTML = `
        <form onsubmit="handlePasswordReset(event)" class="space-y-3">
          <p class="text-sm text-gray-300">Defina sua nova senha para concluir a recuperação.</p>
          <div class="relative">
            <input id="resetPassword" type="password" required minlength="6" autocomplete="new-password" placeholder="Nova senha"
              class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 pr-11 text-sm text-white focus:outline-none focus:border-violet-500" />
            <button type="button" onclick="togglePasswordVisibility('resetPassword', this)" aria-label="Mostrar senha" title="Mostrar senha"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-gray-400 hover:text-white hover:bg-white/10"><i class="fa-solid fa-eye"></i></button>
          </div>
          <div class="relative">
            <input id="resetPasswordConfirm" type="password" required minlength="6" autocomplete="new-password" placeholder="Repita a nova senha"
              class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 pr-11 text-sm text-white focus:outline-none focus:border-violet-500" />
            <button type="button" onclick="togglePasswordVisibility('resetPasswordConfirm', this)" aria-label="Mostrar senha repetida" title="Mostrar senha repetida"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-gray-400 hover:text-white hover:bg-white/10"><i class="fa-solid fa-eye"></i></button>
          </div>
          <p id="resetError" class="hidden text-xs text-rose-400"></p>
          <button class="w-full py-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold text-sm">Salvar nova senha</button>
        </form>`;
      return;
    }
    const user = await currentUser();
    if (!user) {
      body.innerHTML = `
        <form onsubmit="handleAccountAuth(event)" class="space-y-3">
          <div id="accSignupFields" class="hidden space-y-3">
            <input id="accName" type="text" autocomplete="name" placeholder="Seu nome completo"
              class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
            <input id="accWhatsapp" type="tel" autocomplete="tel" inputmode="tel" placeholder="Seu WhatsApp com DDD (ex.: 21 99999-9999)"
              class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
          </div>
          <input id="accEmail" type="email" required placeholder="Seu e-mail"
            class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
          <div class="relative">
            <input id="accPassword" type="password" required minlength="6" autocomplete="current-password" placeholder="Sua senha"
              class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 pr-11 text-sm text-white focus:outline-none focus:border-violet-500" />
            <button type="button" onclick="togglePasswordVisibility('accPassword', this)" aria-label="Mostrar senha" title="Mostrar senha"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-gray-400 hover:text-white hover:bg-white/10"><i class="fa-solid fa-eye"></i></button>
          </div>
          <div id="accPasswordConfirmWrap" class="hidden relative">
            <input id="accPasswordConfirm" type="password" minlength="6" autocomplete="new-password" placeholder="Repita a senha"
              class="w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 pr-11 text-sm text-white focus:outline-none focus:border-violet-500" />
            <button type="button" onclick="togglePasswordVisibility('accPasswordConfirm', this)" aria-label="Mostrar senha repetida" title="Mostrar senha repetida"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-gray-400 hover:text-white hover:bg-white/10"><i class="fa-solid fa-eye"></i></button>
          </div>
          <button type="button" id="accForgotBtn" onclick="handleForgotPassword(this)" class="text-xs text-violet-300 hover:text-violet-200 underline">Esqueci minha senha</button>
          <p id="accError" class="hidden text-xs text-rose-400"></p>
          <button id="accSubmitBtn" class="w-full py-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold text-sm">Entrar</button>
          <button type="button" id="accToggleBtn" onclick="toggleAccountAuthMode()"
            class="w-full py-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-sm">Criar conta</button>
          <p class="text-[11px] text-gray-500">Sua conta guarda seus pedidos e entregas aqui na plataforma. Ao continuar, você concorda com os <a href="/termos.html" target="_blank" rel="noopener" class="text-cyan-300 underline">Termos de uso</a> e a <a href="/privacidade.html" target="_blank" rel="noopener" class="text-cyan-300 underline">Privacidade (LGPD)</a>.</p>
        </form>`;
      return;
    }
    body.innerHTML = `
      <div class="flex flex-col lg:flex-row gap-6 lg:gap-10">
        <aside class="lg:w-72 shrink-0 lg:border-r lg:border-white/10 lg:pr-8">
          <p class="text-base font-semibold text-white truncate">${esc(user.user_metadata?.full_name || user.user_metadata?.name || user.email)}</p>
          <p class="text-xs text-gray-500 truncate">${esc(user.email)}</p>
          <p class="text-sm text-gray-500 mb-5">Área do cliente UltraView</p>
          <nav class="flex lg:flex-col gap-2 text-base overflow-x-auto pb-1 lg:pb-0">
            <button onclick="setAccountSection('resumo')" class="account-nav text-left whitespace-nowrap px-4 py-3 rounded-xl bg-white/5 text-gray-200 hover:bg-white/10"><i class="fa-solid fa-house w-5"></i> Resumo</button>
            <button onclick="setAccountSection('notificacoes')" class="account-nav text-left whitespace-nowrap px-4 py-3 rounded-xl bg-white/5 text-gray-200 hover:bg-white/10"><i class="fa-solid fa-bell w-5"></i> Notificações <span id="notifBadge" class="hidden ml-1 text-[10px] font-bold bg-rose-600 text-white rounded-full px-1.5 py-0.5"></span></button>
            <button onclick="setAccountSection('conversas')" class="account-nav text-left whitespace-nowrap px-4 py-3 rounded-xl bg-white/5 text-gray-200 hover:bg-white/10"><i class="fa-solid fa-comments w-5"></i> Conversas <span id="chatBadge" class="hidden ml-1 text-[10px] font-bold bg-violet-600 text-white rounded-full px-1.5 py-0.5"></span></button>
            <button onclick="setAccountSection('compras')" class="account-nav text-left whitespace-nowrap px-4 py-3 rounded-xl bg-violet-600 text-white font-semibold"><i class="fa-solid fa-bag-shopping w-5"></i> Compras</button>
            <button onclick="setAccountSection('fidelidade')" class="account-nav text-left whitespace-nowrap px-4 py-3 rounded-xl bg-white/5 text-gray-200 hover:bg-white/10"><i class="fa-solid fa-wallet w-5"></i> Fidelidade</button>
            ${isAdminAuthenticated ? `<button onclick="closeAccount(); openAdminAuth();" class="text-left whitespace-nowrap px-4 py-3 rounded-xl bg-white/5 text-gray-200 hover:bg-white/10"><i class="fa-solid fa-store w-5"></i> Minha loja</button>` : ''}
            <button onclick="handleAccountLogout()" class="text-left whitespace-nowrap px-4 py-3 rounded-xl text-rose-300 hover:bg-rose-500/10"><i class="fa-solid fa-right-from-bracket w-5"></i> Sair</button>
          </nav>
        </aside>
        <section class="flex-1 min-w-0">
          ${(!user.user_metadata?.full_name && !user.user_metadata?.name) || !(user.user_metadata?.whatsapp || user.user_metadata?.phone) ? `
          <div class="mb-5 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
            <p class="text-sm font-bold text-amber-200">Complete seu cadastro</p>
            <p class="text-xs text-gray-400 mt-1">Informe nome e WhatsApp para a UltraView identificar seus pedidos e falar com você.</p>
            <div class="grid sm:grid-cols-2 gap-2.5 mt-3">
              <input id="profileName" type="text" autocomplete="name" placeholder="Seu nome completo" value="${esc(user.user_metadata?.full_name || user.user_metadata?.name || '')}" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
              <input id="profileWhatsapp" type="tel" autocomplete="tel" inputmode="tel" placeholder="WhatsApp com DDD" value="${esc(user.user_metadata?.whatsapp || user.user_metadata?.phone || '')}" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500" />
            </div>
            <button onclick="saveCustomerProfile(this)" class="mt-3 px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Salvar cadastro</button>
          </div>` : ''}
          <div id="accountResumo" class="hidden"></div>
          <div id="accountNotificacoes" class="hidden"></div>
          <div id="accountConversas" class="hidden"></div>
          <div id="accountFidelidade" class="hidden"></div>
          ${abandonedCartHtml()}
          <div id="accountCompras">
            <div class="flex items-center justify-between mb-3">
              <h4 class="text-2xl font-extrabold text-white">Minhas compras</h4>
              <button onclick="syncMyOrders(this)" class="text-sm text-violet-300 hover:text-violet-200 border border-violet-500/40 rounded-xl px-4 py-2">Atualizar pedidos</button>
            </div>
            <div id="myOrders" class="text-sm text-gray-400">Carregando…</div>
          </div>
        </section>
      </div>`;
    await renderMyOrders(user);
    // Confirma pagamentos pendentes direto no Mercado Pago e segue
    // conferindo por ~1 min (entrega aparece sem recarregar).
    window.syncMyOrders(null);
    pollPendingOrders();
    // Atualiza status SMM em andamento (servidor limita a frequência).
    if (smmConfigured) refreshSmmStatus(false);
    refreshChatBadge();
    refreshNotificationsBadge();
    refreshLoyalty();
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
        refreshChatBadge();
      } else if (rerender) {
        showToast('Status já atualizado há pouco ou nada em andamento.', 'info');
      }
    } catch (e) { /* status continua visível do banco */ }
  };


  window.togglePasswordVisibility = function (inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    if (btn) {
      btn.innerHTML = `<i class="fa-solid fa-eye${show ? '-slash' : ''}"></i>`;
      btn.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
      btn.title = show ? 'Ocultar senha' : 'Mostrar senha';
    }
    input.focus();
  };

  let accountAuthSignUp = false;
  window.toggleAccountAuthMode = function () {
    accountAuthSignUp = !accountAuthSignUp;
    document.getElementById('accSignupFields').classList.toggle('hidden', !accountAuthSignUp);
    document.getElementById('accPasswordConfirmWrap')?.classList.toggle('hidden', !accountAuthSignUp);
    const confirm = document.getElementById('accPasswordConfirm');
    if (confirm) confirm.required = accountAuthSignUp;
    const passwordInput = document.getElementById('accPassword');
    if (passwordInput) passwordInput.autocomplete = accountAuthSignUp ? 'new-password' : 'current-password';
    document.getElementById('accSubmitBtn').textContent = accountAuthSignUp ? 'Criar conta' : 'Entrar';
    document.getElementById('accToggleBtn').textContent = accountAuthSignUp ? 'Já tenho conta, entrar' : 'Criar conta';
    document.getElementById('accForgotBtn')?.classList.toggle('hidden', accountAuthSignUp);
  };

  // Link de confirmação volta para a loja pública (nunca localhost),
  // mesmo se o cadastro for testado em ambiente local.
  function emailConfirmationRedirect() {
    const host = window.location.hostname;
    const origin = (host === 'localhost' || host === '127.0.0.1')
      ? 'https://vitrinegeminee.vercel.app'
      : window.location.origin;
    return `${origin}/?email=confirmado`;
  }

  let passwordRecoveryMode = false;
  function passwordResetRedirect() {
    const host = window.location.hostname;
    const origin = (host === 'localhost' || host === '127.0.0.1')
      ? 'https://vitrinegeminee.vercel.app'
      : window.location.origin;
    return `${origin}/?senha=nova`;
  }

  window.handleForgotPassword = async function (btn) {
    const email = (document.getElementById('accEmail')?.value || '').trim();
    const errEl = document.getElementById('accError');
    if (!email || !email.includes('@')) {
      errEl.textContent = 'Informe seu e-mail de cadastro para recuperar a senha.';
      errEl.className = 'text-xs text-rose-400';
      errEl.classList.remove('hidden');
      document.getElementById('accEmail')?.focus();
      return;
    }
    const gate = window.ultraviewAuthGate('forgot', email);
    if (!gate.ok) {
      errEl.textContent = gate.message;
      errEl.className = 'text-xs text-rose-400';
      errEl.classList.remove('hidden');
      return;
    }
    window.ultraviewAuthRecord('forgot', email, false);
    if (btn) btn.disabled = true;
    await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: passwordResetRedirect() });
    if (btn) btn.disabled = false;
    // Mesma mensagem exista ou não a conta, para não revelar cadastro.
    errEl.textContent = 'Se houver uma conta com esse e-mail, enviamos um link para redefinir a senha. Confira sua caixa de entrada e o spam.';
    errEl.className = 'text-xs text-emerald-400';
    errEl.classList.remove('hidden');
  };

  window.handlePasswordReset = async function (e) {
    e.preventDefault();
    const password = document.getElementById('resetPassword')?.value || '';
    const confirm = document.getElementById('resetPasswordConfirm')?.value || '';
    const errEl = document.getElementById('resetError');
    if (password !== confirm) {
      errEl.textContent = 'As senhas não conferem. Digite a mesma senha nos dois campos.';
      errEl.classList.remove('hidden');
      document.getElementById('resetPasswordConfirm')?.focus();
      return;
    }
    const { error } = await supabaseClient.auth.updateUser({ password });
    if (error) {
      errEl.textContent = 'Não foi possível salvar a nova senha. O link pode ter expirado; peça um novo em Esqueci minha senha.';
      errEl.classList.remove('hidden');
      return;
    }
    passwordRecoveryMode = false;
    showToast('Senha redefinida! Você já está na sua conta.', 'success');
    await refreshAdminFlag();
    await window.refreshAccountTopLabel();
    await renderAccount();
  };

  window.handleAccountAuth = async function (e, signUpArg) {
    e.preventDefault();
    const signUp = typeof signUpArg === 'boolean' ? signUpArg : accountAuthSignUp;
    const email = document.getElementById('accEmail').value.trim();
    const password = document.getElementById('accPassword').value;
    const errEl = document.getElementById('accError');
    let metadata = null;
    if (signUp) {
      const name = (document.getElementById('accName')?.value || '').trim();
      const whatsapp = normalizeWhatsappBR(document.getElementById('accWhatsapp')?.value || '');
      if (name.length < 2 || !whatsapp) {
        errEl.textContent = 'Para criar a conta, informe seu nome e um WhatsApp válido com DDD.';
        errEl.className = 'text-xs text-rose-400';
        errEl.classList.remove('hidden');
        return;
      }
      const passwordConfirm = document.getElementById('accPasswordConfirm')?.value || '';
      if (password !== passwordConfirm) {
        errEl.textContent = 'As senhas não conferem. Digite a mesma senha nos dois campos.';
        errEl.className = 'text-xs text-rose-400';
        errEl.classList.remove('hidden');
        document.getElementById('accPasswordConfirm')?.focus();
        return;
      }
      metadata = { full_name: name, name, phone: whatsapp, whatsapp };
    }
    const gate = window.ultraviewAuthGate(signUp ? 'signup' : 'login', email);
    if (!gate.ok) {
      errEl.textContent = gate.message;
      errEl.className = 'text-xs text-rose-400';
      errEl.classList.remove('hidden');
      return;
    }
    if (signUp) window.ultraviewAuthRecord('signup', email, false);
    const { data, error } = signUp
      ? await supabaseClient.auth.signUp({ email, password, options: { data: metadata, emailRedirectTo: emailConfirmationRedirect() } })
      : await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) {
      if (!signUp) window.ultraviewAuthRecord('login', email, false);
      errEl.textContent = signUp ? 'Não foi possível criar a conta. Tente entrar.' : 'E-mail ou senha inválidos.';
      errEl.classList.remove('hidden');
      return;
    }
    if (signUp && !data.session) {
      errEl.textContent = 'Conta criada. Confirme pelo e-mail e depois entre.';
      errEl.className = 'text-xs text-emerald-400';
      return;
    }
    if (!signUp) window.ultraviewAuthRecord('login', email, true);
    showToast(signUp ? 'Conta criada!' : 'Bem-vindo!', 'success');
    linkPendingReferral();
    await refreshAdminFlag();
    await window.refreshAccountTopLabel();
    await renderAccount();
  };

  window.saveCustomerProfile = async function (btn) {
    const name = (document.getElementById('profileName')?.value || '').trim();
    const whatsapp = normalizeWhatsappBR(document.getElementById('profileWhatsapp')?.value || '');
    if (name.length < 2 || !whatsapp) { showToast('Informe seu nome e um WhatsApp válido com DDD.', 'error'); return; }
    if (btn) btn.disabled = true;
    const { error } = await supabaseClient.auth.updateUser({ data: { full_name: name, name, phone: whatsapp, whatsapp } });
    if (btn) btn.disabled = false;
    if (error) { showToast('Não foi possível salvar. Tente de novo.', 'error'); return; }
    showToast('Cadastro atualizado!', 'success');
    await renderAccount();
  };

  window.handleAccountLogout = async function () {
    await supabaseClient.auth.signOut();
    isAdminAuthenticated = false;
    await window.refreshAccountTopLabel();
    await renderAccount();
  };

  async function renderMyOrders(user) {
    const box = document.getElementById('myOrders');
    const { data: orders, error } = await supabaseClient
      .from('orders')
      .select('id,user_id,status,total_cents,created_at,recovery_opt_in,recovery_sent_at,order_items(id,product_id,name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_status,provider_remains,provider_start_count,iptv_provider_id,provider_order_id,deliveries(content,created_at))')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) { box.textContent = 'Não foi possível carregar seus pedidos.'; return; }
    myOrdersCache = orders || [];
    try {
      const { data: reviews } = await supabaseClient.rpc('my_product_reviews');
      myReviewsByItem = {};
      (reviews || []).forEach((r) => { myReviewsByItem[r.order_item_id] = { ...r, saved: true }; });
    } catch (e) { /* migration de avaliações pendente */ }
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

  window.optOutRecovery = async function (orderId, btn) {
    btn.disabled = true;
    try {
      const { ok } = await orderAction({ action: "recovery_opt_out", orderId });
      if (!ok) throw Error("opt_out_failed");
      const order = myOrdersCache.find(o => o.id === orderId);
      if (order) order.recovery_opt_in = false;
      paintMyOrders(); showToast("Lembrete desativado.", "success");
    } catch (e) { btn.disabled = false; showToast("Não foi possível desativar. Tente novamente.", "error"); }
  };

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


  // ---- Conversas / chat por pedido ----
  window.setAccountSection = function (section) {
    ['resumo','notificacoes','conversas','compras','fidelidade'].forEach((id) => {
      const el = document.getElementById('account' + id[0].toUpperCase() + id.slice(1));
      if (el) el.classList.toggle('hidden', id !== section);
    });
    if (section === 'resumo') paintResumo();
    if (section === 'notificacoes') paintNotificacoes();
    if (section === 'conversas') paintConversas();
    if (section === 'fidelidade') paintFidelidade();
  };
  // Cartão do Resumo leva para Compras já filtrado pelo status.
  window.openPurchases = function (status) {
    purchaseFilters = { query: '', periodDays: 0, status: status || 'todos' };
    window.setAccountSection('compras');
    paintMyOrders();
  };
  // Carrinho abandonado: itens esperando no aparelho aparecem na área
  // do cliente com atalho para finalizar (sem e-mail/WhatsApp, só site).
  function abandonedCartHtml() {
    const items = (typeof cart !== 'undefined' ? cart : [])
      .map((i) => ({ item: i, prod: products.find((p) => p.id === i.productId && p.active) }))
      .filter((x) => x.prod);
    if (!items.length) return '';
    const totalQty = items.reduce((sum, x) => sum + x.item.qty, 0);
    const total = items.reduce((sum, x) => sum + Number(x.prod.price) * x.item.qty, 0);
    const names = items.slice(0, 3).map((x) => esc(x.prod.name)).join(', ')
      + (items.length > 3 ? ` e mais ${items.length - 3}` : '');
    return `<div class="mb-5 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4" role="status">
      <p class="text-sm font-bold text-amber-200"><i class="fa-solid fa-cart-shopping mr-1.5"></i>Você deixou ${totalQty} item(ns) no carrinho</p>
      <p class="text-xs text-gray-300 mt-1">${names} — total de <b class="text-white">${formatBRL(total)}</b>. Finalize antes que acabe o estoque.</p>
      <div class="flex flex-wrap gap-2 mt-3">
        <button type="button" onclick="closeAccount(); toggleCart(true);" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Finalizar compra</button>
        <button type="button" onclick="clearCart(); openAccount();" class="px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-gray-200 text-xs font-semibold">Esvaziar carrinho</button>
      </div>
    </div>`;
  }
  window.abandonedCartHtml = abandonedCartHtml;

  function paintResumo() {
    const el = document.getElementById('accountResumo'); if (!el) return;
    const delivered = myOrdersCache.filter((o)=>o.status==='delivered').length;
    const pending = myOrdersCache.filter((o)=>o.status==='awaiting_payment').length;
    const cards = [['Compras',myOrdersCache.length,'todos'],['Entregues',delivered,'delivered'],['Aguardando pagamento',pending,'awaiting_payment']];
    el.innerHTML = `${abandonedCartHtml()}<h4 class="text-2xl font-extrabold text-white mb-5">Resumo</h4><div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
      ${cards.map(([l,v,s])=>`<button type="button" onclick="openPurchases('${s}')" aria-label="Ver ${l.toLowerCase()} em Compras" class="text-left cursor-pointer bg-[#0a0a0f] border border-white/10 hover:border-violet-500/50 hover:bg-violet-500/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded-2xl p-6 transition"><p class="text-4xl font-extrabold text-white">${v}</p><p class="text-sm text-gray-400 mt-1">${l}</p></button>`).join('')}</div>
      <p class="text-base text-gray-400 mt-6">Suas entregas e conversas ficam aqui na plataforma, em Compras e Conversas. Toque num cartão para ver os pedidos.</p>`;
  }

  // Novidades do chat: mensagens de sistema/admin mais novas que a última
  // abertura da conversa (guardada no aparelho) viram selo em Conversas.
  function chatSeenAt(orderId) {
    try { return Number(localStorage.getItem('uv_chat_seen_' + orderId) || 0); } catch (e) { return 0; }
  }
  function markChatSeen(orderId) {
    try { localStorage.setItem('uv_chat_seen_' + orderId, String(Date.now())); } catch (e) {}
    refreshChatBadge();
  }
  function unreadByOrder(messages) {
    const unread = {};
    (messages || []).forEach((m) => {
      if (m.sender_role === 'customer') return;
      if (new Date(m.created_at).getTime() > chatSeenAt(m.order_id)) {
        unread[m.order_id] = (unread[m.order_id] || 0) + 1;
      }
    });
    return unread;
  }
  async function refreshChatBadge() {
    const badge = document.getElementById('chatBadge');
    if (!badge || !supabaseClient) return;
    const { data, error } = await supabaseClient.from('order_messages')
      .select('order_id,sender_role,created_at').order('created_at', { ascending: false }).limit(100);
    if (error) { badge.classList.add('hidden'); return; }
    const total = Object.values(unreadByOrder(data)).reduce((a, b) => a + b, 0);
    badge.textContent = total ? String(total) : '';
    badge.classList.toggle('hidden', !total);
  }
  async function paintConversas() {
    const el = document.getElementById('accountConversas'); if (!el) return;
    el.innerHTML = '<h4 class="text-2xl font-extrabold text-white mb-5">Conversas</h4><p class="text-sm text-gray-400">Carregando…</p>';
    const { data, error } = await supabaseClient.from('order_messages').select('order_id,content,sender_role,created_at').order('created_at',{ascending:false}).limit(100);
    const last = {};
    (data||[]).forEach((m)=>{ if(!last[m.order_id]) last[m.order_id]=m; });
    const unread = unreadByOrder(data);
    el.innerHTML = `<h4 class="text-2xl font-extrabold text-white mb-5">Conversas</h4>` + (error
      ? '<p class="text-sm text-amber-300">Chat em ativação: rode o SQL do chat no Supabase para liberar as conversas.</p>'
      : myOrdersCache.length ? myOrdersCache.map((o)=>{ const m=last[o.id]; const first=(o.order_items||[])[0]||{};
          return `<button onclick="openOrderChat('${o.id}')" class="w-full text-left bg-[#0a0a0f] border border-white/10 hover:border-violet-500/40 rounded-2xl p-5 mb-3">
            <span class="flex justify-between gap-2"><b class="text-base text-white">${esc(first.name_snapshot||'Pedido')}${unread[o.id] ? ` <span class="ml-1 text-[10px] font-bold bg-violet-600 text-white rounded-full px-1.5 py-0.5">${unread[o.id]} nova(s)</span>` : ''}</b><span class="text-sm text-gray-500">Pedido ${esc(String(o.id).slice(0,8))}</span></span>
            <span class="block text-sm text-gray-400 mt-2 truncate">${m ? esc(m.content) : 'Nenhuma mensagem ainda. Toque para falar com a UltraView.'}</span></button>`;}).join('')
      : '<p class="text-sm text-gray-400">Nenhuma compra ainda. Suas conversas aparecem aqui.</p>');
  }

  // ---- Notificações: mensagens, avisos de sistema, entregas, comunicados ----
  async function refreshNotificationsBadge() {
    if (!supabaseClient) return;
    const user = await currentUser();
    const badges = [document.getElementById('notifBadge'), document.getElementById('notifTopBadge'), document.getElementById('notifBottomBadge')];
    if (!user) { badges.forEach((b) => b && b.classList.add('hidden')); return; }
    const { count, error } = await supabaseClient.from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).is('read_at', null);
    badges.forEach((b) => {
      if (!b) return;
      b.textContent = !error && count ? String(count) : '';
      b.classList.toggle('hidden', error || !count);
    });
  }
  window.refreshNotificationsBadge = refreshNotificationsBadge;
  async function paintNotificacoes() {
    const el = document.getElementById('accountNotificacoes'); if (!el) return;
    el.innerHTML = '<h4 class="text-2xl font-extrabold text-white mb-5">Notificações</h4><div data-push-card></div><p class="text-sm text-gray-400">Carregando…</p>';
    window.refreshPushCards();
    const user = await currentUser(); if (!user) return;
    const { data, error } = await supabaseClient.from('notifications')
      .select('id,order_id,type,title,body,read_at,created_at')
      .eq('user_id', user.id).order('created_at', { ascending: false }).limit(100);
    if (error) {
      el.innerHTML = '<h4 class="text-2xl font-extrabold text-white mb-5">Notificações</h4><div data-push-card></div><p class="text-sm text-amber-300">Notificações em ativação: rode o SQL de notificações no Supabase para liberar a aba.</p>';
      window.refreshPushCards();
      return;
    }
    const icon = { message: 'fa-comments', system: 'fa-circle-info', delivery: 'fa-box-open', broadcast: 'fa-bullhorn' };
    el.innerHTML = `<h4 class="text-2xl font-extrabold text-white mb-5">Notificações</h4><div data-push-card></div>` + ((data || []).length
      ? data.map((n) => `<button onclick="openNotification('${n.id}','${n.order_id || ''}')" class="w-full text-left bg-[#0a0a0f] border ${n.read_at ? 'border-white/10' : 'border-rose-500/40'} hover:border-violet-500/40 rounded-2xl p-5 mb-3">
          <span class="flex justify-between gap-2"><b class="text-base text-white"><i class="fa-solid ${icon[n.type] || 'fa-bell'} text-violet-400 w-5"></i> ${esc(n.title)}${n.read_at ? '' : ' <span class="ml-1 text-[10px] font-bold bg-rose-600 text-white rounded-full px-1.5 py-0.5">nova</span>'}</b><span class="text-sm text-gray-500">${new Date(n.created_at).toLocaleString('pt-BR')}</span></span>
          <span class="block text-sm text-gray-300 mt-2 whitespace-pre-wrap break-words">${esc(n.body)}</span>
          ${n.order_id ? '<span class="block text-sm text-violet-300 mt-2">Toque para abrir a conversa do pedido</span>' : ''}</button>`).join('')
      : '<p class="text-sm text-gray-400">Nenhuma notificação ainda. Mensagens e avisos dos seus pedidos aparecem aqui.</p>');
    // Abrir a aba marca como lidas (o selo "nova" desta pintura permanece).
    const unreadIds = (data || []).filter((n) => !n.read_at).map((n) => n.id);
    if (unreadIds.length) {
      await supabaseClient.from('notifications')
        .update({ read_at: new Date().toISOString() }).in('id', unreadIds);
      refreshNotificationsBadge();
    }
    window.refreshPushCards();
  }
  window.openNotification = async function (id, orderId) {
    await supabaseClient.from('notifications')
      .update({ read_at: new Date().toISOString() }).eq('id', id);
    refreshNotificationsBadge();
    if (orderId) window.openOrderChat(orderId);
  };

  let chatOrderId = null, chatTimer = null;
  function ensureChatModal() {
    if (document.getElementById('chatModal')) return;
    const div=document.createElement('div'); div.id='chatModal';
    div.className='fixed inset-0 z-[80] hidden items-stretch justify-center p-0 bg-[#13131f]';
    div.innerHTML=`<div class="w-full max-w-4xl mx-auto h-full bg-[#13131f] p-5 sm:p-8 flex flex-col">
      <div class="flex items-center justify-between mb-3"><h3 class="text-2xl font-extrabold text-white">Conversa do pedido</h3>
      <button onclick="closeOrderChat()" class="w-8 h-8 rounded-lg bg-white/5 text-gray-400"><i class="fa-solid fa-xmark"></i></button></div>
      <div id="chatMessages" class="flex-1 overflow-y-auto space-y-3 pr-2 text-base bg-[#0a0a0f]/60 border border-white/5 rounded-2xl p-4 sm:p-6">Carregando…</div>
      <div id="iptvActivateBox"></div>
      <form onsubmit="sendOrderChat(event)" class="flex gap-3 mt-4">
        <input id="chatInput" maxlength="2000" placeholder="Escreva sua mensagem…" class="flex-1 bg-[#0a0a0f] border border-white/10 rounded-2xl px-5 py-4 text-base text-white focus:outline-none focus:border-violet-500" />
        <button class="px-7 rounded-2xl bg-violet-600 hover:bg-violet-500 text-white text-base font-semibold">Enviar</button>
      </form></div>`;
    document.body.appendChild(div);
  }
  window.openOrderChat = async function (orderId) {
    ensureChatModal(); chatOrderId = orderId; markChatSeen(orderId); renderIptvActivateBox(orderId);
    const m=document.getElementById('chatModal'); m.classList.remove('hidden'); m.classList.add('flex');
    await loadChat(); clearInterval(chatTimer); chatTimer=setInterval(loadChat, 8000);
  };
  window.closeOrderChat = function () { clearInterval(chatTimer); const m=document.getElementById('chatModal'); if(m){m.classList.add('hidden');m.classList.remove('flex');} };
  async function loadChat() {
    const box=document.getElementById('chatMessages'); if(!box||!chatOrderId) return;
    const order = myOrdersCache.find((o)=>o.id===chatOrderId);
    const system = [];
    if (order) (order.order_items||[]).forEach((it)=>(it.deliveries||[]).forEach((d)=>system.push({sender_role:'system',content:`Entrega liberada: ${d.content}`,created_at:d.created_at})));
    const { data, error } = await supabaseClient.from('order_messages').select('sender_role,content,created_at').eq('order_id',chatOrderId).order('created_at',{ascending:true}).limit(200);
    if (error) { box.innerHTML='<p class="text-amber-300 text-xs">Chat em ativação: rode o SQL do chat no Supabase (arquivo da migration) para liberar.</p>' + system.map(chatBubble).join(''); return; }
    const msgs=data||[];
    const freshSystem=system.filter((d)=>!msgs.some((m)=>m.sender_role==='system' && (m.content===d.content || d.content.endsWith(m.content) || m.content.endsWith(d.content.replace(/^Entrega liberada: /,'')))));
    const all=[...msgs,...freshSystem].sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));
    box.innerHTML = all.length ? all.map(chatBubble).join('') : '<p class="text-gray-400 text-xs">Nenhuma mensagem ainda. Fale com a UltraView por aqui.</p>';
    box.scrollTop = box.scrollHeight;
  }
  function chatBubble(m) {
    const mine = m.sender_role === (isAdminAuthenticated ? 'admin' : 'customer');
    const label = m.sender_role==='system' ? 'UltraView • entrega' : m.sender_role==='admin' ? (isAdminAuthenticated ? 'Você • UltraView' : 'UltraView') : (isAdminAuthenticated ? 'Cliente' : 'Você');
    return `<div class="${mine?'text-right':''}"><div class="chat-bubble inline-block text-left rounded-2xl px-5 py-3.5 leading-relaxed ${m.sender_role==='system'?'chat-bubble-system bg-emerald-500/10 border border-emerald-500/30 text-emerald-100':mine?'bg-violet-600 text-white':'chat-bubble-other bg-white/5 border border-white/10 text-gray-100'}">
      <p class="text-[10px] opacity-70 font-semibold">${label} • ${new Date(m.created_at).toLocaleString('pt-BR')}</p>
      <p class="text-xs whitespace-pre-wrap chat-text">${esc(m.content)}</p></div></div>`;
  }
  function renderIptvActivateBox(orderId) {
    const box=document.getElementById('iptvActivateBox'); if(!box) return;
    const order=myOrdersCache.find((o)=>o.id===orderId);
    const warez=order && (order.order_items||[]).some((it)=>it.delivery_type==='iptv' && it.delivery_status==='delivered' && (!it.iptv_provider_id || it.iptv_provider_id==='wmanage'));
    if(!warez){ box.innerHTML=''; return; }
    const apps=['Max Player','BrasilIPTV','HDPlayer','SeePlayer','Flex Player'];
    box.innerHTML=`<form onsubmit="activateIptvApp(event)" class="iptv-activate-box mt-4 rounded-2xl border p-4 space-y-2">
      <p class="iptv-activate-title text-sm font-bold">Ativar aplicativo na TV</p>
      <p class="text-xs text-gray-300">Abra o app na TV, escolha ele abaixo e informe o MAC/código do dispositivo (e a device key, se o app mostrar).</p>
      <div class="grid sm:grid-cols-2 gap-2">
        <select id="iptvApp" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white">${apps.map((a)=>`<option>${a}</option>`).join('')}</select>
        <input id="iptvMac" required maxlength="80" placeholder="MAC / código do dispositivo" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white" />
        <input id="iptvDeviceKey" maxlength="64" placeholder="Device key (se o app mostrar)" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white" />
        <input id="iptvTvModel" maxlength="80" placeholder="Modelo da TV (opcional)" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white" />
      </div>
      <button class="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-bold">Ativar aplicativo</button>
    </form>`;
  }
  window.activateIptvApp = async function (e) {
    e.preventDefault();
    const user=await currentUser(); if(!user){ showToast('Entre na sua conta para ativar.','error'); return; }
    const session=await supabaseClient.auth.getSession();
    const token=session && session.data && session.data.session && session.data.session.access_token;
    try {
      const res=await fetch('/api/order-action',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:'iptv_activate_app',orderId:chatOrderId,app:document.getElementById('iptvApp').value,mac:document.getElementById('iptvMac').value.trim(),deviceKey:document.getElementById('iptvDeviceKey').value.trim(),tvModel:document.getElementById('iptvTvModel').value.trim()})});
      const data=await res.json().catch(()=>({}));
      if(!res.ok){ showToast(data.detail||'Não foi possível solicitar a ativação. Confira MAC/device key ou avise no chat.','error'); return; }
      showToast('Ativação solicitada! Deixe o app aberto e aguarde alguns minutos.','success');
      await loadChat();
    } catch(err){ showToast('Falha ao solicitar ativação. Tente de novo.','error'); }
  };
  window.sendOrderChat = async function (e) {
    e.preventDefault();
    const input=document.getElementById('chatInput'); const content=input.value.trim(); if(!content) return;
    const user=await currentUser(); if(!user) return;
    const { error } = await supabaseClient.from('order_messages').insert({ order_id: chatOrderId, sender_id: user.id, sender_role: isAdminAuthenticated ? 'admin' : 'customer', content });
    if (error) {
      const limited = String(error.message || '').includes('rate_limit_chat');
      showToast(limited ? 'Muitas mensagens em pouco tempo. Aguarde um minuto e envie de novo.'
        : 'Não foi possível enviar. O chat já foi ativado no banco?', 'error');
      return;
    }
    input.value=''; window.dispatchPushNotifications(); await loadChat();
  };


  // Preço com riscado + selo de desconto, só quando o preço base é maior.
  function priceWithDiscountHtml(p, priceClass) {
    const variants = typeof productVariants === 'function' ? productVariants(p) : [];
    if (variants.length) {
      const v = variants[0];
      const pctV = v.basePrice && typeof discountPercent === 'function' ? discountPercent(v.basePrice, v.price) : 0;
      return `${pctV ? `<p class="text-[11px] text-gray-500 mt-3">De <s>${formatBRL(v.basePrice)}</s> por</p>` : ''}<p class="${priceClass}"><span data-detail-price>${formatBRL(v.price)}</span>${pctV ? ` <span class="align-middle text-[11px] font-extrabold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 rounded-full">-${pctV}%</span>` : ''}</p>`;
    }
    const pct = typeof discountPercent === 'function' ? discountPercent(p.basePrice, p.price) : 0;
    if (!pct) return `<p class="${priceClass}">${formatBRL(p.price)}</p>`;
    return `<p class="text-[11px] text-gray-500 mt-3">De <s>${formatBRL(p.basePrice)}</s> por</p>
      <p class="${priceClass.replace(/\bmt-\S+/g, '').trim()} mt-0.5">${formatBRL(p.price)} <span class="align-middle text-[11px] font-extrabold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 rounded-full">-${pct}%</span></p>`;
  }

  // ---- Home estilo marketplace: categorias, destaques, mais procurados ----
  function sectionCard(p) {
    const out = typeof effectiveStock === 'function' && effectiveStock(p) <= 0;
    const img = p.image ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" class="w-full h-32 object-cover" onerror="this.style.display='none'" />`
      : `<div class="w-full h-32 bg-gradient-to-br from-violet-600/30 to-cyan-600/20 flex items-center justify-center text-violet-300 text-3xl"><i class="fa-solid fa-bolt"></i></div>`;
    return `<article class="product-card card-glow relative min-w-[220px] max-w-[220px] bg-[#13131f] border border-white/10 rounded-2xl overflow-hidden hover:border-violet-500/40">
      <div class="cursor-pointer" onclick="openProductDetailById('${p.id}')" title="Ver produto" role="button" tabindex="0" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openProductDetailById('${p.id}')}">${img}</div>
      <div class="absolute top-2 right-2">${typeof favoriteButtonHtml === 'function' ? favoriteButtonHtml(p) : ''}</div>${productYoutubeId(p) ? '<span class="absolute bottom-2 left-2 backdrop-blur-md rounded-full bg-black/60 border border-white/20 text-[10px] font-bold text-white px-2 py-0.5"><i class="fa-brands fa-youtube text-rose-500 mr-1"></i>Vídeo</span>' : ''}<div class="p-3.5">
      <p class="text-[10px] text-cyan-300 font-semibold">${esc(p.category || '')}</p>
      <h3 class="text-sm font-bold text-white leading-snug line-clamp-2 min-h-[2.5rem] cursor-pointer hover:text-violet-300" onclick="openProductDetailById('${p.id}')" title="Ver produto">${esc(p.name)}</h3>
      <p class="text-[11px] text-gray-500 mt-1">UltraView • entrega na plataforma</p>
      ${typeof automaticDeliveryBadgeHtml === 'function' ? automaticDeliveryBadgeHtml(p) : ''}
      ${typeof ratingHtml === 'function' ? ratingHtml(p) : ''}
      ${priceWithDiscountHtml(p, 'text-lg font-extrabold text-white mt-2')}
      <button onclick="${detailVariants(p).length ? `openProductDetailById('${p.id}')` : `addToCart('${p.id}')`}" ${out?'disabled':''} class="mt-2 w-full py-2 rounded-xl text-xs font-bold ${out?'bg-white/5 text-gray-500':'bg-emerald-600 hover:bg-emerald-500 text-white'}">${out?'Esgotado':detailVariants(p).length?'Escolher opção':'Adicionar ao carrinho'}</button>
      </div></article>`;
  }
  // Histórico fica recolhido e não ocupa espaço até ser aberto.
  window.renderMarketplaceSections = function () {
    const box=document.getElementById('marketplaceSections'); if(!box || !Array.isArray(products)) return;
    const active=products.filter((p)=>typeof isStoreVisibleProduct==='function'?isStoreVisibleProduct(p):p.active);
    const recentIds=typeof recentlyViewedIds==='function'?recentlyViewedIds():[];
    const recent=recentIds.map((id)=>active.find((p)=>p.id===id)).filter(Boolean).slice(0,10);
    if (!recent.length) { box.innerHTML=''; box._recentMarkup=''; return; }
    const markup = `<details id="recentProductsDisclosure" class="mb-3 rounded-xl border border-white/10 bg-[#13131f]">
      <summary class="px-3 py-2.5 text-xs font-semibold text-gray-300 cursor-pointer"><i class="fa-solid fa-clock-rotate-left mx-1" aria-hidden="true"></i> Vistos recentemente</summary>
      <div class="px-3 pb-3"><div class="flex justify-end mb-2"><button type="button" onclick="clearRecentlyViewed()" class="text-xs font-semibold text-gray-400 hover:text-white">Limpar</button></div><div data-recent-row class="flex gap-3 overflow-x-auto pb-2">${recent.map(sectionCard).join('')}</div></div>
    </details>`;
    if (box._recentMarkup === markup && box.firstElementChild) return;
    const open = Boolean(box.querySelector('details')?.open);
    const scrollLeft = box.querySelector('[data-recent-row]')?.scrollLeft || 0;
    box.innerHTML = markup;
    box._recentMarkup = markup;
    box.querySelector('details').open = open;
    box.querySelector('[data-recent-row]').scrollLeft = scrollLeft;
  };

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

  // ---------- Cupom no carrinho (validado no servidor) ----------
  function couponMsg(text, ok) {
    const el = document.getElementById('couponMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = text ? `text-xs ${ok ? 'text-emerald-300' : 'text-rose-300'}` : 'hidden text-xs';
  }
  function saveAppliedCoupon(value) {
    appliedCoupon = value;
    try {
      if (value) localStorage.setItem('ultraview_coupon_v1', JSON.stringify(value));
      else localStorage.removeItem('ultraview_coupon_v1');
    } catch (e) {}
  }
  async function validateCouponCode(code) {
    const res = await fetch('/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'validate_coupon',
        couponCode: code,
        items: cart.map((i) => ({ id: i.productId, quantity: i.qty, variant: i.variant || null, renewOfItemId: i.renewOfItemId || null })),
      }),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  }
  window.applyCoupon = async function () {
    const input = document.getElementById('couponInput');
    const code = String(input?.value || '').trim().toUpperCase();
    if (!code) { couponMsg('Digite o código do cupom.', false); return; }
    if (!cart.length) { couponMsg('Adicione um produto ao carrinho primeiro.', false); return; }
    const btn = document.getElementById('couponApplyBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Validando…'; }
    try {
      const { ok, data } = await validateCouponCode(code);
      if (!ok || !data.ok) {
        saveAppliedCoupon(null);
        couponMsg(data.message || 'Cupom inválido para este carrinho.', false);
        renderCart();
        return;
      }
      saveAppliedCoupon({
        code: data.code, discountCents: data.discountCents,
        subtotalCents: data.subtotalCents, totalCents: data.totalCents,
      });
      couponMsg(`Cupom ${data.code} aplicado: − ${formatBRL(data.discountCents / 100)} 🎉`, true);
      renderCart();
    } catch (e) {
      couponMsg('Erro de conexão ao validar o cupom. Tente de novo.', false);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Aplicar'; }
    }
  };
  window.removeCoupon = function () {
    saveAppliedCoupon(null);
    const input = document.getElementById('couponInput');
    if (input) input.value = '';
    couponMsg('Cupom removido.', true);
    renderCart();
  };
  // Carrinho mudou com cupom aplicado: revalida (debounce) para o total
  // exibido continuar batendo com o que o servidor vai cobrar.
  let couponRevalidateTimer = null;
  window.scheduleCouponRevalidate = function () {
    if (!appliedCoupon) return;
    clearTimeout(couponRevalidateTimer);
    couponRevalidateTimer = setTimeout(async () => {
      if (!appliedCoupon) return;
      if (!cart.length) { saveAppliedCoupon(null); renderCart(); return; }
      try {
        const { ok, data } = await validateCouponCode(appliedCoupon.code);
        if (!ok && data.error === 'rate_limited') {
          // Limite de tentativas: mantém a exibição; o checkout
          // recalcula o desconto no servidor ao pagar.
          couponMsg(data.message || 'Muitas tentativas de cupom. Aguarde alguns minutos.', false);
        } else if (!ok || !data.ok) {
          saveAppliedCoupon(null);
          couponMsg(data.message || 'O cupom não vale mais para este carrinho e foi removido.', false);
        } else {
          saveAppliedCoupon({
            code: data.code, discountCents: data.discountCents,
            subtotalCents: data.subtotalCents, totalCents: data.totalCents,
          });
          couponMsg(`Cupom ${data.code} aplicado: − ${formatBRL(data.discountCents / 100)} 🎉`, true);
        }
      } catch (e) { /* mantém exibição; checkout recalcula no servidor */ }
      renderCart();
    }, 500);
  };

  // ---------- Fidelidade: carteira, pontos e indicação ----------
  const LOYALTY_KIND_LABEL = {
    admin_credit: 'Crédito da UltraView',
    wallet_reserve: 'Saldo reservado no pedido',
    wallet_release: 'Saldo devolvido',
    wallet_spend: 'Saldo usado na compra',
    points_earn: 'Pontos da compra',
    points_convert: 'Pontos convertidos em saldo',
    referral_reward: 'Recompensa por indicação',
    referral_bonus: 'Bônus de boas-vindas da indicação',
  };
  async function refreshLoyalty() {
    if (!isCloudMode || !supabaseClient) return;
    const user = await currentUser();
    if (!user) { loyaltyState = null; return; }
    try {
      // Garante conta + código de indicação, depois lê saldo/extrato.
      await orderAction({ action: 'loyalty_ensure' });
      const { data, error } = await supabaseClient.rpc('my_loyalty');
      if (error || !data) { loyaltyState = null; return; }
      loyaltyState = {
        balanceCents: Number(data.balance_cents || 0),
        pointsBalance: Number(data.points_balance || 0),
        referralCode: data.referral_code || null,
        ledger: Array.isArray(data.ledger) ? data.ledger : [],
        referrals: data.referrals || { total: 0, rewarded: 0 },
      };
      if (typeof renderCart === 'function') renderCart();
    } catch (e) { /* migration pendente: loja segue sem fidelidade */ }
  }
  window.refreshLoyalty = refreshLoyalty;
  window.toggleWalletUse = function (checked) {
    useWalletInCart = Boolean(checked);
    try { localStorage.setItem('ultraview_use_wallet_v1', useWalletInCart ? '1' : '0'); } catch (e) {}
    if (typeof renderCart === 'function') renderCart();
  };
  function referralLink() {
    if (!loyaltyState || !loyaltyState.referralCode) return '';
    return `${window.location.origin}/?ref=${loyaltyState.referralCode}`;
  }
  window.copyReferralLink = async function () {
    const link = referralLink();
    if (!link) return;
    try { await navigator.clipboard.writeText(link); showToast('Link de indicação copiado!', 'success'); }
    catch (e) { showToast(link, 'info'); }
  };
  let convertKey = null;
  window.convertMyPoints = async function (btn) {
    if (!convertKey) convertKey = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
    if (btn) btn.disabled = true;
    try {
      const { ok, data } = await orderAction({ action: 'loyalty_convert', idempotencyKey: convertKey });
      if (ok) {
        convertKey = null;
        showToast(`${data.pointsUsed} pontos viraram ${formatBRL(data.creditCents / 100)} de saldo!`, 'success');
        await refreshLoyalty();
        paintFidelidade();
      } else {
        showToast(data.message || 'Não foi possível converter os pontos.', 'error');
      }
    } catch (e) { showToast('Erro de conexão.', 'error'); }
    if (btn) btn.disabled = false;
  };
  async function paintFidelidade() {
    const el = document.getElementById('accountFidelidade');
    if (!el) return;
    el.innerHTML = '<h4 class="text-2xl font-extrabold text-white mb-5">Fidelidade</h4><p class="text-sm text-gray-400">Carregando…</p>';
    await refreshLoyalty();
    if (!loyaltyState) {
      el.innerHTML = '<h4 class="text-2xl font-extrabold text-white mb-5">Fidelidade</h4><p class="text-sm text-amber-300">Fidelidade em ativação: rode o SQL de fidelidade no Supabase para liberar carteira, pontos e indicação.</p>';
      return;
    }
    const st = loyaltyState;
    const convertible = Math.floor(st.pointsBalance / 100);
    const ledgerRows = st.ledger.map((row) => {
      const amount = Number(row.amount_cents || 0);
      const points = Number(row.points_delta || 0);
      const value = amount !== 0
        ? `<span class="${amount > 0 ? 'text-emerald-300' : 'text-rose-300'} font-bold">${amount > 0 ? '+' : '−'} ${formatBRL(Math.abs(amount) / 100)}</span>`
        : points !== 0
          ? `<span class="${points > 0 ? 'text-emerald-300' : 'text-rose-300'} font-bold">${points > 0 ? '+' : '−'} ${Math.abs(points)} pts</span>`
          : '<span class="text-gray-500">—</span>';
      return `<div class="flex items-center justify-between gap-3 py-2.5 border-b border-white/5">
        <div class="min-w-0"><p class="text-sm text-gray-200">${esc(LOYALTY_KIND_LABEL[row.kind] || row.kind)}</p>
        <p class="text-[11px] text-gray-500">${new Date(row.created_at).toLocaleString('pt-BR')}${row.note ? ' • ' + esc(row.note) : ''}</p></div>
        <div class="text-sm whitespace-nowrap">${value}</div></div>`;
    }).join('');
    el.innerHTML = `<h4 class="text-2xl font-extrabold text-white mb-5">Fidelidade</h4>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div class="bg-[#0a0a0f] border border-emerald-500/30 rounded-2xl p-6">
          <p class="text-sm text-gray-400"><i class="fa-solid fa-wallet text-emerald-300 mr-1.5"></i>Saldo na carteira</p>
          <p class="text-4xl font-extrabold text-emerald-300 mt-2">${formatBRL(st.balanceCents / 100)}</p>
          <p class="text-xs text-gray-500 mt-2">Use no carrinho marcando "Usar saldo da carteira".</p>
        </div>
        <div class="bg-[#0a0a0f] border border-white/10 rounded-2xl p-6">
          <p class="text-sm text-gray-400"><i class="fa-solid fa-star text-amber-300 mr-1.5"></i>Seus pontos</p>
          <p class="text-4xl font-extrabold text-white mt-2">${st.pointsBalance}</p>
          <p class="text-xs text-gray-500 mt-2">1 ponto por R$ 1,00 pago. 100 pontos = R$ 1,00 de saldo.</p>
          <button type="button" onclick="convertMyPoints(this)" ${convertible ? '' : 'disabled'} class="mt-3 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-black text-xs font-bold">Converter ${convertible * 100} pontos em ${formatBRL(convertible)}</button>
        </div>
        <div class="bg-[#0a0a0f] border border-white/10 rounded-2xl p-6">
          <p class="text-sm text-gray-400"><i class="fa-solid fa-user-group text-violet-300 mr-1.5"></i>Indique e ganhe</p>
          <p class="text-sm text-gray-300 mt-2">Você e seu amigo ganham <b class="text-emerald-300">R$ 5,00</b> de saldo depois da primeira compra dele.</p>
          <p class="text-xs text-gray-500 mt-2">${Number(st.referrals.total || 0)} indicação(ões), ${Number(st.referrals.rewarded || 0)} já recompensada(s).</p>
          <div class="flex gap-2 mt-3">
            <input readonly value="${esc(referralLink())}" class="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-xl px-3 py-2.5 text-xs text-gray-300" />
            <button type="button" onclick="copyReferralLink()" class="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Copiar</button>
          </div>
        </div>
      </div>
      <h5 class="text-lg font-extrabold text-white mt-8 mb-2">Extrato</h5>
      ${ledgerRows || '<p class="text-sm text-gray-500">Nenhum movimento ainda. Compre e ganhe pontos, ou indique um amigo.</p>'}`;
  }
  window.paintFidelidade = paintFidelidade;

  // Link de indicação (?ref=CODIGO): guarda o código e vincula quando
  // a pessoa entra/cria a conta. Recompensa só após a 1ª compra paga.
  function captureReferralFromUrl() {
    try {
      const ref = new URLSearchParams(window.location.search).get('ref');
      if (ref && /^[A-Za-z0-9]{6,12}$/.test(ref)) {
        localStorage.setItem('ultraview_ref_v1', ref.toUpperCase());
        showToast('Indicação registrada! Crie sua conta e faça a primeira compra para ganhar R$ 5,00 de saldo.', 'info');
      }
    } catch (e) {}
  }
  async function linkPendingReferral() {
    let code = null;
    try { code = localStorage.getItem('ultraview_ref_v1'); } catch (e) {}
    if (!code) return;
    const user = await currentUser();
    if (!user) return;
    try {
      const { ok, data } = await orderAction({ action: 'loyalty_link_referral', code });
      // Vinculou ou já não vale (próprio link, já ligado, já comprou):
      // não tenta de novo a cada abertura.
      if (ok || ['referral_self', 'referral_already_linked', 'referral_already_bought', 'referral_invalid'].includes(data.error)) {
        try { localStorage.removeItem('ultraview_ref_v1'); } catch (e) {}
        if (ok) showToast('Indicação vinculada! Na sua primeira compra, você e quem indicou ganham R$ 5,00 de saldo.', 'success');
      }
    } catch (e) { /* tenta na próxima abertura */ }
  }
  window.linkPendingReferral = linkPendingReferral;

  // ---------- Checkout online ----------
  window.checkoutOnline = async function () {
    if (!cart.length) return;
    if (!storeConfigured) {
      showToast('Pagamento online em configuração. O suporte é pelo chat do pedido.', 'info');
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
          items: cart.map((i) => ({ id: i.productId, quantity: i.qty, variant: i.variant || null, target: i.target || null, renewOfItemId: i.renewOfItemId || null })),
          traffic: typeof window.storeTrafficContext === "function" ? window.storeTrafficContext() : null,
          recoveryOptIn: document.getElementById("recoveryOptIn")?.checked === true,
          couponCode: appliedCoupon ? appliedCoupon.code : null,
          useWallet: Boolean(useWalletInCart && loyaltyState && loyaltyState.balanceCents > 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkoutUrl) {
        const msg = (String(data.error || '').startsWith('wallet_') || String(data.error || '').startsWith('iptv_renew') || data.error === 'loyalty_migration_pending')
          ? (data.message || 'Não foi possível usar o saldo agora. Tente de novo.')
          : String(data.error || '').startsWith('coupon_')
          ? (data.message || 'Cupom inválido para este carrinho. Confira e tente de novo.')
          : data.error === 'variant_unavailable'
          ? (data.message || 'Esta opção não está mais disponível. Escolha outra no produto.')
          : data.error === 'out_of_stock'
          ? `Sem estoque para: ${data.product || 'um item do carrinho'}`
          : data.error === 'delivery_message_missing'
            ? `Produto automático indisponível no momento: ${data.product || ''}`
          : data.error === 'missing_target'
            ? `Informe o link ou usuário (sem @) para: ${data.product || 'o produto via API'}`
            : data.error === 'smm_not_configured' || data.error === 'smm_product_unconfigured'
              ? `Produto de entrega via API indisponível no momento: ${data.product || ''}`
            : data.error === 'iptv_not_configured' || data.error === 'iptv_product_unconfigured'
              ? `Produto IPTV indisponível no momento: ${data.product || ''}`
            : data.error === 'login_required' || data.error === 'auth_error'
              ? 'Sua sessão expirou. Saia, entre de novo na sua conta e tente outra vez.'
            : data.error === 'database_error'
              ? 'Falha temporária ao registrar o pedido. Tente de novo em instantes; se continuar, fale pelo chat do pedido na sua conta.'
            : data.error === 'payment_provider_error'
              ? 'O provedor de pagamento recusou gerar a cobrança agora. Tente de novo em instantes; se continuar, fale pelo chat do pedido na sua conta.'
            : data.error === 'store_not_configured'
              ? 'Pagamento online em configuração. O suporte é pelo chat do pedido.'
              : 'Não foi possível gerar o pagamento. Tente de novo; se continuar, fale pelo chat do pedido na sua conta.';
        if (String(data.error || '').startsWith('coupon_')) {
          saveAppliedCoupon(null);
          couponMsg(msg, false);
          renderCart();
        }
        showToast(msg, 'error');
        return;
      }
      cart = [];
      const recoveryOpt = document.getElementById("recoveryOptIn");
      if (recoveryOpt) recoveryOpt.checked = false;
      saveAppliedCoupon(null);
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
      <section id="adminOverviewSection" aria-label="Pedidos e entregas" class="rounded-3xl border border-white/10 bg-gradient-to-br from-[#151527] to-[#0d1420] p-5 sm:p-6">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="text-lg font-extrabold text-white">Pedidos &amp; Entregas</h3>
            <p class="text-xs text-gray-400 mt-0.5">Acompanhe vendas, entregas e conversas dos clientes em um só lugar.</p>
          </div>
          <button onclick="renderAdminOrders()" class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"><i class="fa-solid fa-rotate-right mr-1.5"></i>Atualizar</button>
        </div>
      </section>

      <nav id="adminOrdersSubnav" aria-label="Seções de pedidos e entregas" class="sticky top-[68px] z-30 flex gap-2 overflow-x-auto rounded-2xl border border-white/10 bg-[#10101c]/95 backdrop-blur p-2 shadow-lg shadow-black/40">
        ${[['visao','Visão geral','fa-chart-simple'],['conversas','Conversas','fa-comments'],['pedidos','Pedidos','fa-receipt'],['entregas','Entregas','fa-box-open'],['automacoes','Automações','fa-bolt'],['cupons','Cupons','fa-ticket'],['fidelidade','Fidelidade','fa-wallet'],['comunicado','Comunicado','fa-bullhorn'],['relatorios','Relatórios','fa-chart-line'],['registro','Registro de ações','fa-shield-halved']].map(([key,label,icon])=>`
        <button type="button" data-admin-subtab="${key}" aria-pressed="${key==='visao'}" onclick="setAdminOrdersSection('${key}')" class="admin-subtab-btn shrink-0 px-4 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap transition ${key==='visao' ? 'bg-violet-600 text-white shadow-lg shadow-violet-600/25' : 'bg-white/5 text-gray-300 hover:bg-white/10'}"><i class="fa-solid ${icon} mr-1.5"></i>${label}${key==='conversas' ? ' <span id="adminSubtabUnreadBadge" class="hidden ml-1 text-[10px] font-bold bg-rose-500 text-white rounded-full px-1.5 py-0.5"></span>' : ''}${key==='entregas' ? ' <span id="adminSubtabPendingBadge" class="hidden ml-1 text-[10px] font-bold bg-amber-500 text-black rounded-full px-1.5 py-0.5"></span>' : ''}</button>`).join('')}
      </nav>

      <section data-admin-subpanel="visao" aria-label="Visão geral de pedidos" class="rounded-3xl border border-white/10 bg-[#10101c] p-5 sm:p-6">
        <p class="text-xs text-gray-500">Toque num cartão para ir direto à seção certa, sem rolar a tela toda.</p>
        <div class="grid grid-cols-2 xl:grid-cols-4 gap-3 mt-4">
          ${[['adminStatPending','Entregas aguardando você','fa-box-open','text-amber-300','pending'],['adminStatAwaiting','Aguardando pagamento','fa-clock','text-cyan-300','awaiting'],['adminStatDelivered','Entregues recentes','fa-circle-check','text-emerald-300','delivered'],['adminStatUnread','Mensagens não lidas','fa-comments','text-violet-300','unread']].map(([id,label,icon,color,go])=>`
          <button type="button" onclick="adminStatGo('${go}')" aria-label="Ver ${label}" class="text-left rounded-2xl bg-black/25 border border-white/10 p-4 cursor-pointer hover:border-violet-500/50 hover:bg-black/40 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500">
            <span class="flex items-center justify-between text-[11px] font-semibold text-gray-400"><span>${label}</span><i class="fa-solid ${icon} ${color}"></i></span>
            <span id="${id}" class="block text-3xl font-extrabold text-white mt-2">–</span>
          </button>`).join('')}
        </div>
        <div data-push-card data-push-admin="1" class="mt-4"></div>
      </section>

      <div data-admin-subpanel="conversas" class="hidden">
        <section id="adminConversationsSection" aria-label="Conversas dos pedidos" class="rounded-3xl border border-white/10 bg-[#10101c] p-5">
          <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div><h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-comments text-violet-400 mr-2"></i>Conversas</h3>
            <p class="text-xs text-gray-500 mt-0.5">Mensagens dos clientes, mais recentes primeiro. Não lidas em destaque.</p></div>
            <input id="adminConvSearch" oninput="paintAdminConversations()" placeholder="Buscar conversa…" class="w-full sm:w-56 bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-violet-500" />
          </div>
          <div class="grid md:grid-cols-[300px_minmax(0,1fr)] gap-4">
            <div id="adminConversations" class="space-y-2 text-sm text-gray-400 max-h-[560px] overflow-y-auto pr-1">Carregando…</div>
            <div id="adminChatPane" class="rounded-2xl border border-white/10 bg-[#0a0a0f] min-h-[420px] flex flex-col overflow-hidden">
              <div class="flex-1 flex flex-col items-center justify-center text-center p-8 text-gray-500">
                <i class="fa-solid fa-comments text-4xl text-violet-500/50 mb-3"></i>
                <p class="text-sm font-semibold text-gray-300">Selecione uma conversa</p>
                <p class="text-xs mt-1">A conversa do pedido abre aqui, sem sair do Admin.</p>
              </div>
            </div>
          </div>
        </section>

      </div>

      <div data-admin-subpanel="comunicado" class="hidden">
        <section aria-label="Enviar comunicado" class="rounded-3xl border border-white/10 bg-[#10101c] p-5 max-w-2xl">
          <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-bullhorn text-cyan-300 mr-2"></i>Enviar comunicado</h3>
          <p class="text-xs text-gray-500 mt-1 mb-4">Chega na aba Notificações do cliente, com selo de novidade.</p>
          <div class="space-y-3">
            <label class="block text-xs font-semibold text-gray-300">Destinatário
              <select id="broadcastTarget" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-violet-500"><option value="">Todos os clientes</option></select></label>
            <label class="block text-xs font-semibold text-gray-300">Título
              <input id="broadcastTitle" maxlength="160" placeholder="Ex.: Novidade na UltraView" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-violet-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Mensagem
              <textarea id="broadcastBody" rows="5" maxlength="2000" placeholder="Mensagem que o cliente recebe na aba Notificações" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-violet-500"></textarea></label>
            <button onclick="adminSendBroadcast(this)" class="w-full px-4 py-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold transition"><i class="fa-solid fa-paper-plane mr-2"></i>Enviar comunicado</button>
          </div>
        </section>
      </div>


      <div data-admin-subpanel="cupons" class="hidden">
        <section aria-label="Cupons de desconto" class="rounded-3xl border border-white/10 bg-[#10101c] p-5 max-w-3xl">
          <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-ticket text-emerald-300 mr-2"></i>Cupons de desconto</h3>
          <p class="text-xs text-gray-500 mt-1 mb-4">O cliente digita o código no carrinho. O desconto é calculado no servidor e o total nunca fica abaixo de R$ 1,00. Cada uso conta ao gerar o pedido; se o cliente cancelar antes de pagar, o uso volta.</p>
          <div class="grid sm:grid-cols-2 gap-3">
            <label class="block text-xs font-semibold text-gray-300">Código *
              <input id="couponCode" maxlength="32" placeholder="Ex.: NATAL10" autocapitalize="characters" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white uppercase focus:outline-none focus:border-emerald-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Tipo de desconto *
              <select id="couponType" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500">
                <option value="percent">Percentual (%)</option>
                <option value="fixed">Valor fixo (R$)</option>
              </select></label>
            <label class="block text-xs font-semibold text-gray-300">Desconto * <span class="text-gray-500 font-normal">(ex.: 10 = 10% ou R$ 10)</span>
              <input id="couponValue" type="number" min="0" step="0.01" placeholder="10" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Compra mínima (R$, opcional)
              <input id="couponMin" type="number" min="0" step="0.01" placeholder="Ex.: 50" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Teto do desconto (R$, opcional)
              <input id="couponCap" type="number" min="0" step="0.01" placeholder="Ex.: 30" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Limite de usos (opcional)
              <input id="couponMaxUses" type="number" min="1" step="1" placeholder="Ex.: 100" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Vale a partir de (opcional)
              <input id="couponStarts" type="datetime-local" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500" /></label>
            <label class="block text-xs font-semibold text-gray-300">Vale até (opcional)
              <input id="couponEnds" type="datetime-local" class="mt-1.5 w-full bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500" /></label>
          </div>
          <button onclick="adminSaveCoupon(this)" class="mt-4 w-full px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition"><i class="fa-solid fa-ticket mr-2"></i>Salvar cupom</button>
          <p id="adminCouponMsg" class="hidden text-xs mt-3"></p>
          <div class="flex items-center justify-between mt-6 mb-3">
            <h4 class="text-sm font-extrabold text-white">Cupons criados</h4>
            <button onclick="loadAdminCoupons()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Atualizar</button>
          </div>
          <div id="adminCouponsList" class="space-y-2 text-sm text-gray-400">Toque em Atualizar para listar.</div>
        </section>
      </div>

      <section id="adminOrdersSection" data-admin-subpanel="pedidos" aria-label="Pedidos recentes" class="hidden rounded-3xl border border-white/10 bg-[#10101c] p-5">
        <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div><h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-receipt text-emerald-300 mr-2"></i>Pedidos recentes</h3>
          <p class="text-xs text-gray-500 mt-0.5">Filtre por status ou busque pelo produto e código do pedido.</p></div>
        </div>
        <div class="flex flex-col sm:flex-row gap-2.5 mb-4">
          <input id="adminOrderSearch" oninput="paintAdminOrdersList(true)" placeholder="Buscar produto, cliente ou código do pedido…" class="flex-1 bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-violet-500" />
          <select id="adminOrderStatus" onchange="paintAdminOrdersList(true)" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white">
            <option value="">Todos os status</option>
            ${Object.entries(ORDER_STATUS).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}
          </select>
          <select id="adminOrderDelivery" onchange="paintAdminOrdersList(true)" class="bg-[#0a0a0f] border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white">
            <option value="">Toda entrega</option><option value="auto">Automática (mensagem)</option><option value="manual">Manual</option><option value="api">API Ggram</option><option value="iptv">API IPTV</option>
          </select>
        </div>
        <div id="adminOrdersList" class="divide-y divide-white/5 rounded-2xl border border-white/10 bg-[#0a0a0f] overflow-hidden text-sm text-gray-400">Carregando…</div>
        <div id="adminOrdersPager" class="flex flex-wrap items-center justify-between gap-3 mt-4"></div>
      </section>

      <section id="adminPendingSection" data-admin-subpanel="entregas" aria-label="Entregas pendentes" class="hidden rounded-3xl border border-amber-500/25 bg-[#12101a] p-5">
        <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-box-open text-amber-300 mr-2"></i>Entregas aguardando você</h3>
        <p class="text-xs text-gray-500 mt-1 mb-4">Pedidos pagos esperando envio manual ou reenvio ao provedor.</p>
        <div id="adminPendingDeliveries" class="grid lg:grid-cols-2 gap-3 text-sm text-gray-400">Carregando…</div>
      </section>


      <div data-admin-subpanel="fidelidade" class="hidden">
        <section aria-label="Fidelidade: carteira, pontos e indicação" class="rounded-3xl border border-white/10 bg-[#10101c] p-5">
          <div class="flex items-center justify-between gap-3">
            <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-wallet text-emerald-300 mr-2"></i>Fidelidade: carteira, pontos e indicação</h3>
            <button onclick="loadAdminLoyalty()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Atualizar</button>
          </div>
          <p class="text-xs text-gray-500 mt-1 mb-4">Credite saldo na carteira do cliente (ele usa no carrinho). Pontos: 1 por R$ 1,00 pago, 100 pontos = R$ 1,00. Indicação: R$ 5,00 para cada lado após a primeira compra do indicado. Tudo registrado no extrato, sem duplicar.</p>
          <div id="adminLoyalty" class="space-y-3 text-sm text-gray-400">Toque em Atualizar para listar os clientes.</div>
        </section>
      </div>
      <div data-admin-subpanel="relatorios" class="hidden">
        <section aria-label="Relatórios de vendas e gestão" class="rounded-3xl border border-white/10 bg-[#10101c] p-5">
          <div class="flex items-center justify-between gap-3">
            <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-chart-line text-emerald-300 mr-2"></i>Relatórios de vendas e gestão</h3>
            <button onclick="loadAdminReports()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Atualizar</button>
          </div>
          <p class="text-xs text-gray-500 mt-1 mb-4">Só pedidos pagos (pago, aguardando entrega ou entregue), pela data do pagamento. Receita é o total cobrado, já com desconto de cupom.</p>
          <div id="adminReports" class="space-y-4 text-sm text-gray-400">Toque em Atualizar para gerar.</div>
        </section>
      </div>
      <div data-admin-subpanel="registro" class="hidden">
        <section aria-label="Registro de ações do admin" class="rounded-3xl border border-white/10 bg-[#10101c] p-5 max-w-3xl">
          <div class="flex items-center justify-between gap-3">
            <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-shield-halved text-emerald-300 mr-2"></i>Registro de ações do admin</h3>
            <button onclick="loadAdminAuditLog()" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Atualizar</button>
          </div>
          <p class="text-xs text-gray-500 mt-1 mb-4">Produto, configurações, cupom e backup: quem fez, o quê e quando. Sem senha, sem chave e sem mensagem de entrega.</p>
          <div id="adminAuditList" class="space-y-2 text-sm text-gray-400">Toque em Atualizar para listar.</div>
        </section>
      </div>

      <div data-admin-subpanel="automacoes" class="hidden">
       <div class="grid lg:grid-cols-2 gap-5 items-start">
        <section aria-label="Entrega automática por mensagem" class="rounded-3xl border border-white/10 bg-[#10101c] p-5">
          <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-bolt text-emerald-300 mr-2"></i>Entrega automática por mensagem</h3>
          <p class="text-xs text-gray-400 mt-2 leading-relaxed">Produto automático entrega a <b class="text-gray-200">mensagem de resgate</b> escrita no cadastro do produto, e cada venda consome 1 unidade do estoque dele. Para configurar, edite o produto e preencha <b class="text-gray-200">Mensagem de entrega automática (como resgatar)</b>.</p>
          <div id="autoMessageInfo" class="text-xs text-gray-400 mt-3 rounded-xl bg-black/25 border border-white/10 p-3.5"></div>
        </section>
        <section aria-label="Entrega manual Ggram" class="rounded-3xl border border-white/10 bg-[#10101c] p-5"><h3 class="text-base font-extrabold text-white">Ggram: integração desativada</h3><p class="text-xs text-gray-400 mt-2">Novos pedidos são tratados manualmente após a confirmação do pagamento.</p></section>
        <section hidden aria-label="Entrega API Ggram" class="hidden rounded-3xl border border-white/10 bg-[#10101c] p-5">
          <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-users text-cyan-300 mr-2"></i>Entrega API Ggram</h3>
          <p class="text-xs text-gray-400 mt-2 leading-relaxed">Casa automaticamente os produtos de seguidores, curtidas e visualizações com os serviços da Ggram. Primeiro mostra o relatório; só aplica os casamentos confiantes depois da sua confirmação, e dá para desfazer.</p>
          <div class="flex flex-wrap gap-2 mt-4">
            <button onclick="syncGgramServices('preview')" class="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Sincronizar serviços Ggram</button>
            <button id="ggramApplyBtn" onclick="syncGgramServices('apply')" class="hidden px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Aplicar casamentos confiantes</button>
            <button onclick="importGgramAll('preview')" class="px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold">Importar todos os serviços (+200%)</button>
            <button id="ggramImportApplyBtn" onclick="importGgramAll('apply')" class="hidden px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar importação</button>
            <button onclick="applyGgramImages('images_preview')" class="px-4 py-2.5 rounded-xl bg-pink-600 hover:bg-pink-500 text-white text-xs font-bold">Aplicar imagens aos importados</button>
            <button id="ggramImagesApplyBtn" onclick="applyGgramImages('images_apply')" class="hidden px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar imagens</button>
            <button onclick="applyGgramImages('fix_images_preview')" class="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold">Corrigir imagens trocadas</button>
            <button id="ggramFixImagesApplyBtn" onclick="applyGgramImages('fix_images_apply')" class="hidden px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar correção</button>
            <button onclick="repriceGgramImported('reprice_preview')" class="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold">Reajustar importados (tabela antiga)</button>
            <button id="ggramRepriceApplyBtn" onclick="repriceGgramImported('reprice_apply')" class="hidden px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar reajuste</button>
            <button id="ggramRepriceUndoBtn" onclick="undoGgramReprice()" class="hidden px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Desfazer reajuste</button>
            <button onclick="cleanupGgramImported('cleanup_preview')" class="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold">Limpar importados estranhos</button>
            <button id="ggramCleanupApplyBtn" onclick="cleanupGgramImported('cleanup_apply')" class="hidden px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar limpeza (ocultar)</button>
            <button id="ggramCleanupUndoBtn" onclick="undoGgramCleanup()" class="hidden px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Desfazer limpeza</button>
            <button id="ggramImportUndoBtn" onclick="undoGgramImport()" class="hidden px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Desfazer importação</button>
            <button id="ggramUndoBtn" onclick="undoGgramSync()" class="hidden px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Desfazer última sincronização</button>
          </div>
          <div id="ggramSyncReport" class="text-xs text-gray-400 space-y-1.5 mt-3"></div>
        </section>
        <section aria-label="Entrega IPTV automática" class="rounded-3xl border border-white/10 bg-[#10101c] p-5">
          <h3 class="text-base font-extrabold text-white"><i class="fa-solid fa-tv text-violet-300 mr-2"></i>Entrega IPTV automática</h3>
          <p class="text-xs text-gray-400 mt-2 leading-relaxed">Cada produto IPTV escolhe um <b class="text-gray-200">servidor</b>. Cadastre servidores aqui (nome, URL e nome da variável da chave); a chave em si vai <b class="text-gray-200">só na Vercel</b>, nunca aqui. Ex.: servidor 2 usa <b class="text-gray-200">IPTV_SERVIDOR2_API_KEY</b>.</p>
          <div class="flex flex-wrap gap-2 mt-3">
            <button onclick="testIptvConnection('wmanage')" class="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Testar conexão Warez</button>
            <button onclick="testIptvConnection('granorbit')" class="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold">Testar conexão Granorbit</button>
          </div>
          <div id="iptvProvidersList" class="text-xs text-gray-400 space-y-2 mt-3">Carregando servidores…</div>
          <div class="grid sm:grid-cols-2 gap-2 mt-4">
            <input id="iptvProvId" placeholder="Código: servidor2" class="bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-white" />
            <input id="iptvProvName" placeholder="Nome: Servidor 2" class="bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-white" />
            <input id="iptvProvUrl" placeholder="URL base https://…" class="bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-white" />
            <input id="iptvProvEnv" placeholder="Variável da chave: IPTV_SERVIDOR2_API_KEY" class="bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-white" />
            <select id="iptvProvAdapter" class="bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"><option value="wmanage">Adaptador: wmanage</option></select>
            <select id="iptvProvAuth" class="bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"><option value="authorization">Chave: Authorization Bearer</option><option value="x-api-key">Chave: x-api-key</option></select>
          </div>
          <div class="flex flex-wrap gap-2 mt-3">
            <button onclick="saveIptvProvider()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Salvar servidor IPTV</button>
            <button onclick="loadIptvProviders()" class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Atualizar lista</button>
            <button onclick="previewIptvServerProducts()" class="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Criar produtos IPTV do servidor</button>
            <button onclick="previewGranorbitProducts()" class="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold">Criar produtos Granorbit (promoção)</button>
            <button onclick="previewHideManualIptv()" class="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold">Ocultar IPTV manual</button>
          </div>
          <div id="iptvProductsReport" class="text-xs text-gray-400 space-y-1.5 mt-3"></div>
          <div id="iptvTestReport" class="text-xs text-gray-400 space-y-1.5 mt-3"></div>
        </section>
       </div>
      </div>`;
    productsTab.parentElement.appendChild(panel);
    if (window.loadIptvProviders) loadIptvProviders();
  }


  let adminOrdersSection = 'visao';
  window.setAdminOrdersSection = function (section) {
    adminOrdersSection = section;
    document.querySelectorAll('[data-admin-subpanel]').forEach((el) => {
      el.classList.toggle('hidden', el.dataset.adminSubpanel !== section);
    });
    document.querySelectorAll('[data-admin-subtab]').forEach((btn) => {
      const active = btn.dataset.adminSubtab === section;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('bg-violet-600', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('shadow-lg', active);
      btn.classList.toggle('shadow-violet-600/25', active);
      btn.classList.toggle('bg-white/5', !active);
      btn.classList.toggle('text-gray-300', !active);
    });
    document.getElementById('adminOrdersSubnav')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (section === 'cupons' && typeof loadAdminCoupons === 'function') loadAdminCoupons();
    if (section === 'registro' && typeof loadAdminAuditLog === 'function') loadAdminAuditLog();
    if (section === 'relatorios' && typeof loadAdminReports === 'function') loadAdminReports();
    if (section === 'fidelidade' && typeof loadAdminLoyalty === 'function') loadAdminLoyalty();
  };

  window.adminStatGo = function (go) {
    if (go === 'pending') { setAdminOrdersSection('entregas'); return; }
    if (go === 'unread') { setAdminOrdersSection('conversas'); return; }
    const statusEl = document.getElementById('adminOrderStatus');
    if (statusEl) {
      statusEl.value = go === 'awaiting' ? 'awaiting_payment' : go === 'delivered' ? 'delivered' : '';
      if (typeof paintAdminOrdersList === 'function') paintAdminOrdersList(true);
    }
    setAdminOrdersSection('pedidos');
  };


  // ---- Admin: fidelidade (creditar carteira) ----
  let adminLoyaltyCache = [];
  const creditKeys = {};
  async function adminLoyaltyFetch(payload) {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    if (!sessionData?.session) return { ok: false, data: { error: 'login_required' } };
    const res = await fetch('/api/admin?action=loyalty', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData.session.access_token}` },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  }
  window.loadAdminLoyalty = async function () {
    const box = document.getElementById('adminLoyalty');
    if (!box) return;
    box.textContent = 'Carregando clientes…';
    try {
      const { ok, data } = await adminLoyaltyFetch({ action: 'list' });
      if (!ok) {
        box.innerHTML = `<p class="text-amber-300">${esc(data.message || 'Não foi possível listar. A migration de fidelidade já rodou no vitrinegr?')}</p>`;
        return;
      }
      adminLoyaltyCache = data.customers || [];
      await loadAdminCustomers(adminLoyaltyCache.map((c) => c.user_id));
      paintAdminLoyalty();
    } catch (e) { box.textContent = 'Erro de conexão ao listar clientes.'; }
  };
  function paintAdminLoyalty() {
    const box = document.getElementById('adminLoyalty');
    if (!box) return;
    if (!adminLoyaltyCache.length) {
      box.innerHTML = '<p>Nenhum cliente com compra ou saldo ainda.</p>';
      return;
    }
    box.innerHTML = adminLoyaltyCache.map((c) => {
      const label = adminCustomerLabel(c.user_id);
      const email = adminCustomersCache[c.user_id]?.email || '';
      return `<div class="rounded-2xl bg-black/25 border border-white/10 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="text-sm font-bold text-white truncate">${esc(label)}${email && label !== email ? ` <span class="text-gray-500 font-normal">• ${esc(email)}</span>` : ''}</p>
            <p class="text-[11px] text-gray-500">${Number(c.orders || 0)} compra(s) paga(s)${c.referral_code ? ` • código ${esc(c.referral_code)}` : ''}</p>
          </div>
          <div class="text-right">
            <p class="text-base font-extrabold text-emerald-300">${formatBRL(Number(c.balance_cents || 0) / 100)}</p>
            <p class="text-[11px] text-gray-500">${Number(c.points_balance || 0)} pontos</p>
          </div>
        </div>
        <div class="flex flex-wrap gap-2 mt-3">
          <input id="creditAmount-${esc(c.user_id)}" type="number" min="0.01" step="0.01" placeholder="Valor R$ (ex.: 10)" class="w-36 bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white" />
          <input id="creditNote-${esc(c.user_id)}" maxlength="200" placeholder="Motivo (opcional)" class="flex-1 min-w-[160px] bg-[#0a0a0f] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white" />
          <button type="button" onclick="creditCustomerWallet('${esc(c.user_id)}', this)" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Creditar saldo</button>
        </div>
      </div>`;
    }).join('');
  }
  window.creditCustomerWallet = async function (userId, btn) {
    const amount = Number(document.getElementById('creditAmount-' + userId)?.value || 0);
    const note = (document.getElementById('creditNote-' + userId)?.value || '').trim();
    if (!(amount > 0)) { showToast('Informe o valor do crédito em reais.', 'error'); return; }
    const label = adminCustomerLabel(userId);
    if (!confirm(`Creditar ${formatBRL(amount)} na carteira de ${label}?`)) return;
    // Chave por crédito confirmado: clique duplo/retry não duplica.
    if (!creditKeys[userId]) creditKeys[userId] = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
    if (btn) btn.disabled = true;
    try {
      const { ok, data } = await adminLoyaltyFetch({
        action: 'credit', userId,
        amountCents: Math.round(amount * 100), note,
        idempotencyKey: creditKeys[userId],
      });
      if (ok) {
        delete creditKeys[userId];
        showToast(data.duplicate ? 'Este crédito já tinha sido aplicado.' : `Saldo creditado para ${label}!`, 'success');
        await loadAdminLoyalty();
      } else {
        showToast(data.message || 'Não foi possível creditar agora.', 'error');
      }
    } catch (e) { showToast('Erro de conexão ao creditar.', 'error'); }
    if (btn) btn.disabled = false;
  };

  window.loadAdminReports = async function () {
    const box = document.getElementById('adminReports');
    if (!box) return;
    box.textContent = 'Gerando relatório…';
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      const res = await fetch('/api/admin?action=reports', { headers: { Authorization: 'Bearer ' + (sessionData?.session?.access_token || '') } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { box.innerHTML = '<p class="text-amber-300 text-xs">' + esc(data.message || 'Não foi possível gerar o relatório.') + '</p>'; return; }
      const label = { today: 'Hoje', last7: 'Últimos 7 dias', last30: 'Últimos 30 dias' };
      const cards = Object.entries(data.periods || {}).map(([key, r]) => `
        <div class="rounded-2xl bg-black/25 border border-white/10 p-4">
          <p class="text-xs font-bold text-gray-400 uppercase">${label[key] || key}</p>
          <p class="text-2xl font-extrabold text-white mt-1">${formatBRL(r.revenueCents / 100)}</p>
          <p class="text-xs text-gray-400 mt-1">${r.orders} pedido(s) pago(s) • ticket médio ${formatBRL(r.averageTicketCents / 100)}${r.discountCents ? ' • desconto em cupons ' + formatBRL(r.discountCents / 100) : ''}</p>
        </div>`).join('');
      const top = (data.periods?.last30?.topProducts || []);
      const coupons = (data.periods?.last30?.coupons || []);
      const stock = data.stockAlerts || [];
      const balances = data.balances || [];
      box.innerHTML = `
        <div class="grid sm:grid-cols-3 gap-3">${cards}</div>
        <div class="grid lg:grid-cols-2 gap-4">
          <div class="rounded-2xl bg-black/25 border border-white/10 p-4">
            <h4 class="text-sm font-extrabold text-white mb-2">Produtos mais vendidos (30 dias)</h4>
            ${top.length ? top.map((p,i)=>`<p class="text-xs text-gray-300 py-1 border-b border-white/5">${i+1}. <b class="text-white">${esc(p.name)}</b> — ${p.quantity} un. • ${formatBRL(p.revenueCents/100)} <span class="text-gray-500">(antes do cupom)</span></p>`).join('') : '<p class="text-xs text-gray-500">Nenhuma venda paga nos últimos 30 dias.</p>'}
            <h4 class="text-sm font-extrabold text-white mt-4 mb-2">Cupons usados (30 dias)</h4>
            ${coupons.length ? coupons.map((c)=>`<p class="text-xs text-gray-300 py-1 border-b border-white/5"><b class="text-white">${esc(c.code)}</b> — ${c.orders} pedido(s) • desconto ${formatBRL(c.discountCents/100)} • receita ${formatBRL(c.revenueCents/100)}</p>`).join('') : '<p class="text-xs text-gray-500">Nenhum cupom usado em pedido pago.</p>'}
          </div>
          <div class="space-y-4">
            <div class="rounded-2xl bg-black/25 border ${stock.length?'border-rose-500/40':'border-white/10'} p-4">
              <h4 class="text-sm font-extrabold text-white mb-2">Estoque baixo ou esgotado</h4>
              ${stock.length ? stock.map((p)=>`<p class="text-xs py-1 border-b border-white/5 ${p.stock<=0?'text-rose-300':'text-amber-300'}"><b>${esc(p.name)}</b> — ${p.stock<=0?'esgotado':p.stock+' unidade(s)'}</p>`).join('') : '<p class="text-xs text-emerald-300">Nenhum produto manual/automático com 3 ou menos unidades.</p>'}
              <p class="text-[11px] text-gray-500 mt-2">Produtos Ggram/IPTV não usam estoque manual e ficam fora desta lista.</p>
            </div>
            <div class="rounded-2xl bg-black/25 border border-white/10 p-4">
              <h4 class="text-sm font-extrabold text-white mb-2">Saldos dos provedores</h4>
              ${balances.map((b)=> b.ok
                ? `<p class="text-xs text-gray-300 py-1 border-b border-white/5"><b class="text-white">${esc(b.provider)}</b> — ${b.credits !== undefined ? esc(b.credits) + ' crédito(s)' : formatBRL(b.balance)}</p>`
                : `<p class="text-xs text-amber-300 py-1 border-b border-white/5"><b>${esc(b.provider)}</b> — ${esc(b.message || 'Saldo indisponível.')}</p>`).join('') || '<p class="text-xs text-gray-500">Nenhum provedor consultado.</p>'}
            </div>
          </div>
        </div>`;
    } catch (err) {
      box.innerHTML = '<p class="text-amber-300 text-xs">Erro de conexão ao gerar o relatório.</p>';
    }
  };

  window.loadAdminAuditLog = async function () {
    const box = document.getElementById('adminAuditList');
    if (!box) return;
    box.textContent = 'Carregando…';
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      const token = sessionData?.session?.access_token;
      const res = await fetch('/api/admin?action=security', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') },
        body: JSON.stringify({ action: 'audit_list' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        box.innerHTML = '<p class="text-amber-300 text-xs">' + esc(data.message || 'Não foi possível carregar o registro.') + '</p>';
        return;
      }
      const entries = data.entries || [];
      box.innerHTML = entries.length ? entries.map((e) => `
        <div class="rounded-xl bg-black/25 border border-white/10 px-3.5 py-2.5">
          <p class="text-sm text-gray-100 font-semibold">${esc(e.summary || e.action)}</p>
          <p class="text-[11px] text-gray-500">${esc(e.actor_email || 'admin')} • ${new Date(e.created_at).toLocaleString('pt-BR')}${e.metadata?.changed_fields?.length ? ' • campos: ' + esc(e.metadata.changed_fields.join(', ')) : ''}</p>
        </div>`).join('')
        : '<p class="text-sm text-gray-500">Nenhuma ação registrada ainda. Edite um produto ou um cupom e volte aqui.</p>';
    } catch (err) {
      box.innerHTML = '<p class="text-amber-300 text-xs">Erro de conexão ao carregar o registro.</p>';
    }
  };

  window.exportOrdersCsv = async function () {
    if (!isCloudMode || !supabaseClient) { showToast('Conecte o Supabase para exportar pedidos.', 'info'); return; }
    const { data: orders, error } = await supabaseClient.from('orders')
      .select('id,status,total_cents,created_at,order_items(name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_order_id)')
      .order('created_at', { ascending: false }).limit(500);
    if (error) { showToast('Não foi possível exportar os pedidos.', 'error'); return; }
    const cell = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const rows = [['pedido','data','status','total','produto','quantidade','entrega','status_entrega','alvo','pedido_ggram']];
    (orders || []).forEach((o) => (o.order_items || [{}]).forEach((it) => rows.push([
      o.id, new Date(o.created_at).toLocaleString('pt-BR'), o.status,
      (o.total_cents / 100).toFixed(2).replace('.', ','), it.name_snapshot || '', it.quantity || '',
      it.delivery_type || '', it.delivery_status || '', it.delivery_target || '', it.provider_order_id || ''])));
    const blob = new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'pedidos-ultraview.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    showToast((orders || []).length + ' pedido(s) exportado(s) em CSV.', 'success');
  };

  let ggramBalanceCache = undefined;
  async function renderAdminAlerts(pendingCount) {
    const box = document.getElementById('adminAlerts');
    if (!box) return;
    const semMensagem = products.filter((p) => p.deliveryType === 'auto' && !p.hasDeliveryMessage);
    if (smmConfigured && ggramBalanceCache === undefined && isCloudMode && supabaseClient) {
      ggramBalanceCache = null;
      try {
        const { data: sessionData } = await supabaseClient.auth.getSession();
        const res = await fetch('/api/admin?action=balance', { headers: { Authorization: `Bearer ${sessionData?.session?.access_token || ''}` } });
        const data = await res.json().catch(() => ({}));
        if (res.ok && typeof data.balance === 'number') ggramBalanceCache = data.balance;
      } catch { /* alerta de saldo é opcional */ }
    }
    const alerts = [];
    if (pendingCount > 0) alerts.push(`<button onclick="switchAdminTab('orders');setAdminOrdersSection('entregas')" class="w-full text-left p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs sm:text-sm">⚠️ <b>${pendingCount}</b> entrega(s) aguardando você em Pedidos & Entregas. Toque para abrir.</button>`);
    if (semMensagem.length) alerts.push(`<div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs sm:text-sm">⚠️ <b>${semMensagem.length}</b> produto(s) automático(s) sem mensagem de entrega (indisponíveis): ${semMensagem.slice(0, 5).map((p) => esc(p.name)).join(', ')}${semMensagem.length > 5 ? '…' : ''}</div>`);
    const estoqueCritico = products.filter((p) => p.active && ['manual','auto'].includes(p.deliveryType) && Number(p.stock || 0) <= 3);
    if (estoqueCritico.length) alerts.push(`<div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs sm:text-sm">⚠️ <b>${estoqueCritico.length}</b> produto(s) com estoque baixo ou esgotado: ${estoqueCritico.slice(0, 5).map((p) => esc(p.name) + ' (' + Number(p.stock || 0) + ')').join(', ')}${estoqueCritico.length > 5 ? '…' : ''}</div>`);
    if (typeof ggramBalanceCache === 'number') {
      const low = ggramBalanceCache < 10;
      alerts.push(`<div class="p-3 rounded-xl ${low ? 'bg-rose-500/10 border-rose-500/30 text-rose-200' : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'} border text-xs sm:text-sm">${low ? '⚠️ Saldo Ggram baixo:' : 'Saldo Ggram:'} <b>${formatBRL(ggramBalanceCache)}</b>${low ? ' — recarregue para não travar entregas de seguidores.' : ''}</div>`);
    }
    box.innerHTML = alerts.join('');
  }


  // ---- Admin: cupons ----
  async function adminCouponsFetch(payload) {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const token = sessionData?.session?.access_token || '';
    const res = await fetch('/api/admin?action=coupons', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  }
  function adminCouponMsg(text, ok) {
    const el = document.getElementById('adminCouponMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = text ? `text-xs mt-3 ${ok ? 'text-emerald-300' : 'text-rose-300'}` : 'hidden text-xs mt-3';
  }
  function couponSummary(c) {
    const discount = c.discount_type === 'percent'
      ? `${Number(c.discount_value)}% OFF`
      : `${formatBRL(Number(c.discount_value) / 100)} OFF`;
    const parts = [discount];
    if (c.min_subtotal_cents) parts.push(`mín. ${formatBRL(c.min_subtotal_cents / 100)}`);
    if (c.max_discount_cents) parts.push(`teto ${formatBRL(c.max_discount_cents / 100)}`);
    parts.push(c.max_uses ? `usos ${c.used_count || 0}/${c.max_uses}` : `usos ${c.used_count || 0}`);
    if (c.ends_at) parts.push(`até ${new Date(c.ends_at).toLocaleString('pt-BR')}`);
    return parts.join(' • ');
  }
  window.loadAdminCoupons = async function () {
    const box = document.getElementById('adminCouponsList');
    if (!box) return;
    box.textContent = 'Carregando cupons…';
    try {
      const { ok, data } = await adminCouponsFetch({ action: 'list' });
      if (!ok) {
        box.innerHTML = `<span class="text-rose-300">${esc(data.message || 'Não foi possível listar os cupons. Rode a migration de cupons no Supabase vitrinegr.')}</span>`;
        return;
      }
      const coupons = data.coupons || [];
      box.innerHTML = coupons.length ? coupons.map((c) => `
        <div class="rounded-xl bg-black/25 border border-white/10 p-3 flex flex-wrap items-center gap-2 justify-between">
          <span><b class="text-white">${esc(c.code)}</b> ${c.active ? '<span class="text-emerald-300 text-xs font-bold">ativo</span>' : '<span class="text-gray-500 text-xs font-bold">pausado</span>'}<br/><span class="text-xs text-gray-400">${esc(couponSummary(c))}</span></span>
          <span class="flex gap-2">
            <button onclick="adminToggleCoupon('${esc(c.code)}', ${c.active ? 'false' : 'true'})" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">${c.active ? 'Pausar' : 'Ativar'}</button>
            <button onclick="adminDeleteCoupon('${esc(c.code)}')" class="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 text-xs font-bold">Excluir</button>
          </span>
        </div>`).join('')
        : 'Nenhum cupom criado ainda. Crie o primeiro acima, ex.: NATAL10 com 10%.';
    } catch (e) {
      box.innerHTML = '<span class="text-rose-300">Erro de conexão ao listar cupons.</span>';
    }
  };
  window.adminSaveCoupon = async function (btn) {
    const value = (id) => document.getElementById(id)?.value.trim() || '';
    const type = value('couponType') || 'percent';
    const rawValue = Number(value('couponValue').replace(',', '.'));
    const toCents = (v) => (v === '' ? null : Math.round(Number(v.replace(',', '.')) * 100));
    const coupon = {
      code: value('couponCode').toUpperCase(),
      discountType: type,
      discountValue: type === 'fixed' ? Math.round(rawValue * 100) : rawValue,
      minSubtotalCents: toCents(value('couponMin')),
      maxDiscountCents: toCents(value('couponCap')),
      maxUses: value('couponMaxUses') === '' ? null : Number(value('couponMaxUses')),
      startsAt: value('couponStarts') ? new Date(value('couponStarts')).toISOString() : null,
      endsAt: value('couponEnds') ? new Date(value('couponEnds')).toISOString() : null,
      active: true,
    };
    btn.disabled = true;
    try {
      const { ok, data } = await adminCouponsFetch({ action: 'save', coupon });
      if (!ok) {
        adminCouponMsg(data.message || 'Não foi possível salvar. Confira os campos e a migration de cupons no vitrinegr.', false);
        return;
      }
      adminCouponMsg(`Cupom ${coupon.code} salvo ✅ Divulgue o código para os clientes digitarem no carrinho.`, true);
      loadAdminCoupons();
    } catch (e) {
      adminCouponMsg('Erro de conexão ao salvar o cupom.', false);
    } finally { btn.disabled = false; }
  };
  window.adminToggleCoupon = async function (code, active) {
    const { ok, data } = await adminCouponsFetch({ action: 'toggle', code, active });
    adminCouponMsg(ok ? `Cupom ${code} ${active ? 'ativado' : 'pausado'}.` : (data.message || 'Não foi possível alterar o cupom.'), ok);
    if (ok) loadAdminCoupons();
  };
  window.adminDeleteCoupon = async function (code) {
    if (!confirm(`Excluir o cupom ${code}? Quem tiver o código não consegue mais usar.`)) return;
    const { ok, data } = await adminCouponsFetch({ action: 'delete', code });
    adminCouponMsg(ok ? `Cupom ${code} excluído.` : (data.message || 'Não foi possível excluir o cupom.'), ok);
    if (ok) loadAdminCoupons();
  };

  window.adminSendBroadcast = async function (btn) {
    const target = document.getElementById('broadcastTarget')?.value || '';
    const title = document.getElementById('broadcastTitle')?.value.trim() || '';
    const body = document.getElementById('broadcastBody')?.value.trim() || '';
    if (!title || !body) { showToast('Preencha título e mensagem do comunicado.', 'error'); return; }
    if (!confirm(target ? 'Enviar este comunicado para o cliente selecionado?' : 'Enviar este comunicado para TODOS os clientes?')) return;
    btn.disabled = true;
    const { data, error } = await supabaseClient.rpc('admin_send_notification', {
      p_title: title, p_body: body, p_user_id: target || null,
    });
    btn.disabled = false;
    if (error) { showToast('Não foi possível enviar. O SQL de notificações já foi rodado?', 'error'); return; }
    document.getElementById('broadcastTitle').value = '';
    document.getElementById('broadcastBody').value = '';
    window.dispatchPushNotifications();
    showToast(`Comunicado enviado para ${data} cliente(s).`, 'success');
  };


  // ---- Admin profissional: conversas, filtros e visão geral ----
  let adminOrdersCache = [];
  let adminCustomersCache = {};
  function adminCustomerLabel(userId) {
    const c = adminCustomersCache[userId] || {};
    return c.name || c.email || 'Cliente';
  }
  function adminCustomerLine(userId) {
    const c = adminCustomersCache[userId] || {};
    const parts = [c.name, c.email, c.phone].filter(Boolean);
    return parts.length ? parts.join(' • ') : 'Cliente sem nome/e-mail no cadastro';
  }
  async function loadAdminCustomers(userIds) {
    const missing = [...new Set(userIds.filter(Boolean))].filter((id) => !(id in adminCustomersCache));
    if (!missing.length || !supabaseClient) return;
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      const res = await fetch('/api/admin?action=customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` },
        body: JSON.stringify({ userIds: missing }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.customers) Object.assign(adminCustomersCache, data.customers);
    } catch { /* dados do cliente são complemento; Admin segue sem eles */ }
  }
  let adminConvCache = [];
  let adminSelectedChat = null;
  const ADMIN_STATUS_BADGE = {
    awaiting_payment: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    paid: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    manual_pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    delivered: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    cancelled: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    expired: 'bg-white/5 text-gray-400 border-white/10',
  };
  function adminChatSeenAt(orderId) {
    try { return Number(localStorage.getItem('uv_admin_chat_seen_' + orderId) || 0); } catch (e) { return 0; }
  }
  function markAdminChatSeen(orderId) {
    try { localStorage.setItem('uv_admin_chat_seen_' + orderId, String(Date.now())); } catch (e) {}
  }
  window.paintAdminConversations = function () {
    const box = document.getElementById('adminConversations');
    if (!box) return;
    const q = (document.getElementById('adminConvSearch')?.value || '').trim().toLowerCase();
    const list = adminConvCache.filter((c) => !q
      || c.product.toLowerCase().includes(q) || c.orderId.toLowerCase().includes(q)
      || c.last.content.toLowerCase().includes(q)
      || adminCustomerLine(c.userId).toLowerCase().includes(q));
    box.innerHTML = list.length ? list.map((c) => `
      <button onclick="selectAdminConversation('${c.orderId}')" aria-current="${adminSelectedChat === c.orderId}"
        class="w-full text-left rounded-2xl border p-3.5 transition ${adminSelectedChat === c.orderId ? 'border-violet-500/60 bg-violet-500/10' : c.unread ? 'border-violet-500/40 bg-[#141424]' : 'border-white/10 bg-[#0a0a0f] hover:border-violet-500/40'}">
        <span class="flex items-start justify-between gap-2">
          <b class="text-sm ${c.unread ? 'text-white' : 'text-gray-200'} leading-snug">${esc(c.product)}</b>
          ${c.unread ? `<span class="shrink-0 text-[10px] font-bold bg-violet-600 text-white rounded-full px-2 py-0.5">${c.unread} nova(s)</span>` : ''}
        </span>
        <span class="block text-xs text-violet-300 mt-1 truncate"><i class="fa-solid fa-user mr-1"></i>${esc(adminCustomerLine(c.userId))}</span>
        <span class="block text-[11px] text-gray-500 mt-0.5">Pedido ${esc(c.orderId.slice(0, 8))} • ${new Date(c.last.created_at).toLocaleString('pt-BR')}</span>
        <span class="block text-xs ${c.unread ? 'text-gray-100 font-semibold' : 'text-gray-400'} truncate mt-1.5">${c.last.sender_role === 'admin' ? 'Você: ' : c.last.sender_role === 'system' ? 'Sistema: ' : 'Cliente: '}${esc(c.last.content)}</span>
      </button>`).join('')
      : '<p class="text-sm text-gray-500 rounded-2xl border border-white/10 bg-[#0a0a0f] p-4">Nenhuma conversa encontrada.</p>';
  };
  window.selectAdminConversation = async function (orderId) {
    adminSelectedChat = orderId;
    markAdminChatSeen(orderId);
    const conv = adminConvCache.find((c) => c.orderId === orderId);
    if (conv) conv.unread = 0;
    paintAdminConversations();
    updateAdminOverview();
    const pane = document.getElementById('adminChatPane');
    if (!pane) return;
    pane.innerHTML = `
      <div class="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3">
        <div class="min-w-0"><p class="text-sm font-extrabold text-white truncate">${esc(conv?.product || 'Conversa do pedido')}</p>
        <p class="text-[11px] text-violet-300 truncate">${esc(adminCustomerLine(conv?.userId))}</p>
        <p class="text-[11px] text-gray-500">Pedido ${esc(orderId.slice(0, 8))}</p></div>
        <button onclick="openOrderChat('${orderId}')" class="shrink-0 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold">Abrir grande</button>
      </div>
      <div id="adminChatMessages" class="flex-1 overflow-y-auto space-y-3 p-4 sm:p-5 max-h-[460px]">Carregando…</div>
      <form onsubmit="sendAdminChat(event)" class="flex gap-2.5 p-4 border-t border-white/10">
        <input id="adminChatInput" maxlength="2000" placeholder="Responder ao cliente…" class="flex-1 min-w-0 bg-[#13131f] border border-white/10 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-violet-500" />
        <button class="px-5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold">Enviar</button>
      </form>`;
    const { data, error } = await supabaseClient.from('order_messages')
      .select('sender_role,content,created_at').eq('order_id', orderId)
      .order('created_at', { ascending: true }).limit(200);
    const box = document.getElementById('adminChatMessages');
    if (!box || adminSelectedChat !== orderId) return;
    box.innerHTML = error
      ? '<p class="text-amber-300 text-xs">Chat em ativação: rode o SQL do chat no Supabase.</p>'
      : (data || []).length ? data.map(chatBubble).join('')
      : '<p class="text-gray-500 text-sm">Nenhuma mensagem ainda. Envie a primeira para o cliente.</p>';
    box.scrollTop = box.scrollHeight;
  };
  window.sendAdminChat = async function (e) {
    e.preventDefault();
    const input = document.getElementById('adminChatInput');
    const content = input?.value.trim();
    if (!content || !adminSelectedChat) return;
    const user = await currentUser();
    if (!user) return;
    const { error } = await supabaseClient.from('order_messages')
      .insert({ order_id: adminSelectedChat, sender_id: user.id, sender_role: 'admin', content });
    if (error) {
      const limited = String(error.message || '').includes('rate_limit_chat');
      showToast(limited ? 'Muitas mensagens em pouco tempo. Aguarde um minuto.'
        : 'Não foi possível enviar a mensagem.', 'error');
      return;
    }
    input.value = '';
    window.dispatchPushNotifications();
    await window.selectAdminConversation(adminSelectedChat);
    renderAdminOrders();
  };
  function updateAdminOverview(pendingCount) {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    if (typeof pendingCount === 'number') { set('adminStatPending', pendingCount); set('dashPending', pendingCount >= 50 ? '50+' : pendingCount); }
    set('adminStatAwaiting', adminOrdersCache.filter((o) => o.status === 'awaiting_payment').length);
    set('adminStatDelivered', adminOrdersCache.filter((o) => o.status === 'delivered').length);
    const unreadTotal = adminConvCache.reduce((a, c) => a + (c.unread || 0), 0);
    set('adminStatUnread', unreadTotal); set('dashUnread', unreadTotal);
    const unreadBadge = document.getElementById('adminSubtabUnreadBadge');
    if (unreadBadge) { unreadBadge.textContent = unreadTotal; unreadBadge.classList.toggle('hidden', !unreadTotal); }
    if (typeof pendingCount === 'number') {
      const pendingBadge = document.getElementById('adminSubtabPendingBadge');
      if (pendingBadge) { pendingBadge.textContent = pendingCount; pendingBadge.classList.toggle('hidden', !pendingCount); }
    }
  }
  const ADMIN_ORDERS_PAGE_SIZE = 20;
  let adminOrdersPage = 1;
  let adminExpandedOrder = null;
  window.adminOrdersPageGo = function (delta) {
    adminOrdersPage = Math.max(1, adminOrdersPage + delta);
    paintAdminOrdersList();
    document.getElementById('adminOrdersSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  window.toggleAdminOrderDetails = function (orderId) {
    adminExpandedOrder = adminExpandedOrder === orderId ? null : orderId;
    paintAdminOrdersList();
  };
  window.paintAdminOrdersList = function (resetPage) {
    const box = document.getElementById('adminOrdersList');
    if (!box) return;
    if (resetPage) { adminOrdersPage = 1; adminExpandedOrder = null; }
    const q = (document.getElementById('adminOrderSearch')?.value || '').trim().toLowerCase();
    const status = document.getElementById('adminOrderStatus')?.value || '';
    const delivery = document.getElementById('adminOrderDelivery')?.value || '';
    const list = adminOrdersCache.filter((o) => {
      if (status && o.status !== status) return false;
      if (delivery && !(o.order_items || []).some((it) => it.delivery_type === delivery)) return false;
      if (q && !o.id.toLowerCase().includes(q)
        && !adminCustomerLine(o.user_id).toLowerCase().includes(q)
        && !(o.order_items || []).some((it) => (it.name_snapshot || '').toLowerCase().includes(q))) return false;
      return true;
    });
    const totalPages = Math.max(1, Math.ceil(list.length / ADMIN_ORDERS_PAGE_SIZE));
    if (adminOrdersPage > totalPages) adminOrdersPage = totalPages;
    const pageItems = list.slice((adminOrdersPage - 1) * ADMIN_ORDERS_PAGE_SIZE, adminOrdersPage * ADMIN_ORDERS_PAGE_SIZE);
    box.innerHTML = pageItems.length ? pageItems.map((o) => {
      const items = o.order_items || [];
      const first = items[0];
      const expanded = adminExpandedOrder === o.id;
      return `
      <article class="${expanded ? 'bg-violet-500/5' : ''}">
        <button type="button" onclick="toggleAdminOrderDetails('${o.id}')" aria-expanded="${expanded}"
          class="w-full text-left px-4 py-3 grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[110px_minmax(0,1fr)_170px_130px_24px] items-center gap-x-3 gap-y-1 hover:bg-white/5 transition">
          <span class="order-2 sm:order-1 text-right sm:text-left text-sm font-extrabold text-white">${formatBRL(o.total_cents / 100)}</span>
          <span class="order-1 sm:order-2 min-w-0">
            <span class="block truncate text-sm font-semibold text-gray-100">${first ? `${first.quantity}x ${esc(first.name_snapshot)}` : 'Pedido'}${items.length > 1 ? ` <span class="text-gray-500">+${items.length - 1} item(ns)</span>` : ''}</span>
            <span class="block truncate text-[11px] text-violet-300">${esc(adminCustomerLabel(o.user_id))} • ${esc(o.id.slice(0, 8))}</span>
          </span>
          <span class="hidden sm:block order-3 text-[11px] text-gray-500">${new Date(o.created_at).toLocaleString('pt-BR')}</span>
          <span class="order-3 sm:order-4 justify-self-end sm:justify-self-start"><span class="text-[11px] font-bold px-2.5 py-1 rounded-full border ${ADMIN_STATUS_BADGE[o.status] || ADMIN_STATUS_BADGE.expired}">${esc(ORDER_STATUS[o.status] || o.status)}</span></span>
          <i class="hidden sm:block order-5 fa-solid fa-chevron-${expanded ? 'up' : 'down'} text-gray-500 text-xs justify-self-end"></i>
        </button>
        ${expanded ? `
        <div class="px-4 pb-4 pt-1 border-t border-white/5">
          <p class="text-xs text-violet-300"><i class="fa-solid fa-user mr-1.5"></i><b>${esc(adminCustomerLabel(o.user_id))}</b>${adminCustomersCache[o.user_id]?.email && adminCustomersCache[o.user_id]?.name ? ` • ${esc(adminCustomersCache[o.user_id].email)}` : ''}${adminCustomersCache[o.user_id]?.phone ? ` • ${esc(adminCustomersCache[o.user_id].phone)}` : ''}</p>
          <p class="text-[11px] text-gray-500 mt-1">Pedido ${esc(o.id.slice(0, 8))} • ${new Date(o.created_at).toLocaleString('pt-BR')}</p>
          <div class="mt-2.5 space-y-1.5">
            ${items.map((it) => `<p class="text-xs text-gray-300"><b class="text-white">${it.quantity}x</b> ${esc(it.name_snapshot)}<span class="block text-[11px] text-gray-500 mt-0.5">${esc(ITEM_STATUS[it.delivery_status] || it.delivery_status)}${it.delivery_type === 'api' ? ` • ${esc(it.delivery_target || '')}${it.provider_order_id ? ` • provedor #${esc(it.provider_order_id)} (${esc(it.provider_status || '')}${it.provider_remains !== null && it.provider_remains !== undefined ? `, faltam ${esc(it.provider_remains)}` : ''})` : ''}` : ''}</span></p>`).join('')}
          </div>
          <div class="flex flex-wrap gap-2 mt-3.5">
            <button onclick="setAdminOrdersSection('conversas');selectAdminConversation('${o.id}')" class="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold"><i class="fa-solid fa-comments mr-1.5"></i>Conversar com o cliente</button>
            ${o.status === 'awaiting_payment' ? `
            <button onclick="payOrderAgain('${o.id}', this)" class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold">Pagar agora / trocar forma</button>
            <button onclick="cancelMyOrder('${o.id}', this)" class="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-rose-500/20 border border-white/10 text-rose-300 text-xs font-semibold">Cancelar</button>` : ''}
          </div>
        </div>` : ''}
      </article>`;
    }).join('')
      : '<p class="text-sm text-gray-500 p-5">Nenhum pedido neste filtro.</p>';
    const pager = document.getElementById('adminOrdersPager');
    if (pager) {
      pager.innerHTML = list.length ? `
        <p class="text-xs text-gray-500">Mostrando ${pageItems.length} de ${list.length} pedido(s) • página ${adminOrdersPage} de ${totalPages}</p>
        <div class="flex gap-2">
          <button onclick="adminOrdersPageGo(-1)" ${adminOrdersPage <= 1 ? 'disabled' : ''} class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-40 text-white text-xs font-semibold">Anterior</button>
          <button onclick="adminOrdersPageGo(1)" ${adminOrdersPage >= totalPages ? 'disabled' : ''} class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-40 text-white text-xs font-semibold">Próxima</button>
        </div>` : '';
    }
  };

  window.renderAdminOrders = async function () {
    ensureAdminOrdersTab();
    window.refreshPushCards();
    const pendingBox = document.getElementById('adminPendingDeliveries');
    const ordersBox = document.getElementById('adminOrdersList');
    if (!pendingBox) return;
    if (!isCloudMode || !supabaseClient) {
      pendingBox.textContent = 'Conecte o Supabase para ver pedidos e entregas.';
      ordersBox.textContent = '';
      return;
    }
    const targetSel = document.getElementById('broadcastTarget');
    if (targetSel && targetSel.options.length <= 1) {
      const { data: customers } = await supabaseClient.from('profiles')
        .select('id,email').eq('is_admin', false).order('email').limit(500);
      (customers || []).forEach((c) => {
        const opt = document.createElement('option');
        opt.value = c.id; opt.textContent = c.email || c.id;
        targetSel.appendChild(opt);
      });
    }
    const { data: orders, error: ordErr } = await supabaseClient
      .from('orders')
      .select('id,status,total_cents,created_at,order_items(name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_order_id,provider_status,provider_charge,provider_remains)')
      .order('created_at', { ascending: false })
      .limit(30);
    adminOrdersCache = ordErr ? [] : (orders || []);
    await loadAdminCustomers(adminOrdersCache.map((o) => o.user_id));
    const convBox = document.getElementById('adminConversations');
    if (convBox) {
      const { data: msgs, error: msgErr } = await supabaseClient.from('order_messages').select('order_id,content,sender_role,created_at').order('created_at',{ascending:false}).limit(200);
      if (msgErr) convBox.innerHTML = '<p class="text-amber-300 text-xs rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">Chat em ativação: rode o SQL do chat no Supabase.</p>';
      else {
        const byOrder = {};
        (msgs || []).forEach((m) => {
          if (!byOrder[m.order_id]) byOrder[m.order_id] = { orderId: m.order_id, last: m, unread: 0 };
          if (m.sender_role === 'customer' && new Date(m.created_at).getTime() > adminChatSeenAt(m.order_id)) byOrder[m.order_id].unread += 1;
        });
        const productByOrder = {};
        const userByOrder = {};
        adminOrdersCache.forEach((o) => { productByOrder[o.id] = (o.order_items || [])[0]?.name_snapshot || 'Pedido'; userByOrder[o.id] = o.user_id; });
        adminConvCache = Object.values(byOrder)
          .map((c) => ({ ...c, userId: userByOrder[c.orderId], product: productByOrder[c.orderId] || 'Pedido ' + c.orderId.slice(0, 8) }))
          .sort((a, b) => (b.unread - a.unread) || (new Date(b.last.created_at) - new Date(a.last.created_at)));
        paintAdminConversations();
      }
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
      .select('id,name_snapshot,quantity,delivery_type,delivery_status,delivery_target,provider_service_id,provider_quantity,provider_error,iptv_plan_id,iptv_duration_days,orders(id,status,created_at,user_id)')
      .in('delivery_status', ['manual_pending', 'out_of_stock', 'provider_pending', 'provider_error', 'provider_uncertain'])
      .order('created_at', { ascending: true })
      .limit(50);
    if (!error && items?.length) await loadAdminCustomers(items.map((it) => it.orders?.user_id));
    if (error) {
      pendingBox.textContent = 'Não foi possível carregar as entregas pendentes.';
    } else if (!items.length) {
      pendingBox.innerHTML = '<p class="text-emerald-300 text-sm rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-4 lg:col-span-2">Nenhuma entrega aguardando você. 🎉</p>';
    } else {
      pendingBox.innerHTML = items.map((it) => `
        <div class="bg-[#0a0a0f] border border-amber-500/30 rounded-2xl p-4">
          <p class="text-sm font-bold text-white">${it.quantity}x ${esc(it.name_snapshot)}</p>
          <p class="text-xs text-violet-300 mt-0.5 truncate"><i class="fa-solid fa-user mr-1"></i>${esc(adminCustomerLine(it.orders.user_id))}</p>
          <p class="text-[11px] text-gray-500">${new Date(it.orders.created_at).toLocaleString('pt-BR')} • ${esc(ORDER_STATUS[it.orders.status] || it.orders.status)}</p>
          ${it.delivery_type === 'api' ? `<p class="text-[11px] text-cyan-300 mt-1">API SMM • serviço ${esc(it.provider_service_id)} • qtd ${esc(it.provider_quantity)} • para: ${esc(it.delivery_target || '')}</p>
          <p class="text-[11px] text-rose-300 mt-0.5">${it.delivery_status === 'provider_uncertain' ? '⚠️ Envio incerto (timeout): confira no painel do provedor se o pedido existe antes de reenviar. ' : ''}${esc(it.provider_error || '')}</p>
          <button hidden onclick="adminRetrySmm('${it.id}', ${it.delivery_status === 'provider_uncertain'})" class="hidden mt-2 mr-2 px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold">Reenviar para o provedor</button>` : ''}
          ${it.delivery_type === 'iptv' ? `<p class="text-[11px] text-violet-300 mt-1">API IPTV • plano ${esc(it.iptv_plan_id || '-')} • ${esc(it.iptv_duration_days || '-')} dias</p>
          <p class="text-[11px] text-rose-300 mt-0.5">${it.delivery_status === 'provider_uncertain' ? '⚠️ Envio incerto (timeout): confira no painel IPTV se o acesso já foi criado antes de reenviar. ' : ''}${esc(it.provider_error || '')}</p>
          <button onclick="adminRetryIptv('${it.id}', ${it.delivery_status === 'provider_uncertain'})" class="mt-2 mr-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold">Reenviar para o painel IPTV</button>` : ''}
          <textarea id="manualContent-${it.id}" rows="2" placeholder="Cole aqui o acesso/código para o cliente"
            class="w-full mt-2 bg-[#13131f] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-violet-500"></textarea>
          <button onclick="adminSendManual('${it.id}')" class="mt-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Enviar entrega</button>
        </div>`).join('');
    }

    renderAdminAlerts(error ? 0 : (items || []).length);
    if (ordErr) { ordersBox.innerHTML = '<p class="text-rose-300 text-sm">Não foi possível carregar os pedidos.</p>'; }
    else paintAdminOrdersList();
    updateAdminOverview(error ? undefined : (items || []).length);
    if (error) { const pending = document.getElementById('dashPending'); if (pending) pending.textContent = '—'; }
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

  window.adminRetryIptv = async function (orderItemId, uncertain) {
    if (uncertain && !confirm('O envio anterior foi incerto (timeout). Você conferiu no painel IPTV que o acesso NÃO foi criado? Reenviar sem conferir pode criar dois acessos.')) return;
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/iptv-retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData.session.access_token}` },
      body: JSON.stringify({ itemId: orderItemId, confirmNotSent: Boolean(uncertain) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error === 'payment_not_verified' ? 'Entrega bloqueada: pagamento não confirmado ou consulta indisponível. Confira o Mercado Pago antes de tentar novamente.' : 'Não foi possível reenviar. Confira a chave IPTV na Vercel.', 'error'); return; }
    showToast(data.ok ? 'Acesso IPTV criado e entregue!' : 'Painel recusou de novo; veja o motivo na fila.', data.ok ? 'success' : 'error');
    renderAdminOrders();
  };

  async function iptvAdminFetch(path, payload) {
    // Nunca lança: sessão ausente, rede ou timeout viram erro com
    // stage/status na tela (antes a lista ficava em "Carregando…").
    let token = '';
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      token = sessionData && sessionData.session ? sessionData.session.access_token : '';
    } catch (err) {
      return { ok: false, status: 0, data: { error: 'session_error', stage: 'session', message: 'Não foi possível ler a sessão. Saia e entre de novo como admin.' } };
    }
    if (!token) {
      return { ok: false, status: 401, data: { error: 'login_required', stage: 'session', message: 'Sessão expirada. Saia e entre de novo como admin.' } };
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
    try {
      const res = await fetch(path, {
        method: payload ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: controller ? controller.signal : undefined,
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      const timeout = err && err.name === 'AbortError';
      return { ok: false, status: 0, data: { error: timeout ? 'timeout' : 'network_error', stage: 'network', message: timeout ? 'O servidor demorou demais para responder. Tente de novo.' : 'Falha de rede ao falar com a loja. Confira a conexão e tente de novo.' } };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function iptvAdminErrorText(status, data, fallback) {
    const d = data || {};
    const parts = [d.error || fallback || 'erro'];
    if (d.stage) parts.push('stage=' + d.stage);
    if (status) parts.push('HTTP ' + status);
    else if (d.status) parts.push('HTTP ' + d.status);
    return parts.join(' • ') + (d.message ? ' — ' + d.message : '');
  }

  window.loadIptvProviders = async function () {
    const box = document.getElementById('iptvProvidersList');
    if (!box) return;
    box.textContent = 'Carregando servidores…';
    let ok = false; let status = 0; let data = {};
    try {
      ({ ok, status, data } = await iptvAdminFetch('/api/admin?action=iptv-providers'));
    } catch (err) {
      data = { error: 'load_failed', stage: 'load_providers', message: 'Erro inesperado ao listar. Toque em Atualizar lista.' };
    }
    if (!ok) { box.innerHTML = `<span class="text-red-300">Não foi possível listar os servidores (${esc(iptvAdminErrorText(status, data, 'iptv_providers_failed'))}). Os botões Testar conexão Warez/Granorbit acima continuam funcionando.</span>`; return; }
    if (!(data.providers || []).length) { box.innerHTML = '<span class="text-amber-300">Nenhum servidor retornado. Use os botões Testar conexão Warez/Granorbit acima ou toque em Atualizar lista.</span>'; return; }
    box.innerHTML = (data.migrationPending ? '<p class="text-amber-300">Migration de provedores pendente: mostrando só o padrão.</p>' : '') +
      (data.providers || []).map((pr) => `<div class="rounded-xl bg-black/25 border border-white/10 p-3 flex flex-wrap items-center gap-2 justify-between">
        <span><b class="text-white">${esc(pr.name)}</b> (${esc(pr.id)}) • ${esc(pr.adapter)} • ${esc(pr.baseUrl)}<br/>Variável: <b class="text-gray-200">${esc(pr.apiKeyEnv)}</b> • chave ${pr.keyConfigured ? '<span class="text-emerald-300">configurada ✅</span>' : '<span class="text-red-300">faltando na Vercel</span>'}${pr.active ? '' : ' • inativo'}</span>
        <button onclick="testIptvConnection('${esc(pr.id)}')" class="px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">Testar conexão</button>
      </div>`).join('');
  };

  window.saveIptvProvider = async function () {
    const payload = {
      id: document.getElementById('iptvProvId').value.trim().toLowerCase(),
      name: document.getElementById('iptvProvName').value.trim(),
      baseUrl: document.getElementById('iptvProvUrl').value.trim(),
      apiKeyEnv: document.getElementById('iptvProvEnv').value.trim().toUpperCase(),
      adapter: document.getElementById('iptvProvAdapter').value,
      authHeader: document.getElementById('iptvProvAuth').value,
    };
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-providers', payload);
    const box = document.getElementById('iptvTestReport');
    if (!ok) { if (box) box.innerHTML = `<span class="text-red-300">${esc(data.message || 'Não foi possível salvar o servidor.')}</span>`; return; }
    if (box) box.innerHTML = `<span class="text-emerald-300">Servidor salvo ✅ Agora cadastre a variável <b>${esc(payload.apiKeyEnv)}</b> na Vercel (Production), redeploy e teste a conexão.</span>`;
    loadIptvProviders();
  };

  window.testIptvConnection = async function (providerId) {
    const box = document.getElementById('iptvTestReport');
    if (box) box.textContent = 'Testando conexão com o servidor IPTV…';
    const { ok, status, data } = await iptvAdminFetch('/api/admin?action=iptv-test', { providerId: providerId || 'wmanage' });
    if (!ok || !data.ok) {
      if (box) box.innerHTML = `<span class="text-red-300">Não conectou (${esc(iptvAdminErrorText(status, data, 'iptv_test_failed'))}). ${data.message ? '' : 'Confira a variável da chave na Vercel.'}</span>`;
      return;
    }
    if (box) {
      box.innerHTML = `<span class="text-emerald-300">✅ Conectado em ${esc(data.providerName || data.provider || '')}. Planos:</span>` +
        (data.plans || []).map((p) => `<p>• ID <b class="text-white">${esc(p.id || '-')}</b> — ${esc(p.name || '')}${p.durationDays ? ' • ' + esc(p.durationDays) + ' dias' : ''}</p>`).join('');
    }
  };

  window.previewIptvServerProducts = async function () {
    const box = document.getElementById('iptvProductsReport');
    if (box) box.textContent = 'Montando prévia dos planos do servidor…';
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'preview' });
    if (!ok) { if (box) box.innerHTML = '<span class="text-red-300">Não foi possível montar a prévia.</span>'; return; }
    if (box) {
      box.innerHTML = '<p class="text-gray-200 font-bold">Planos IPTV Warez (entrega automática): 1 tela e 3 telas (2 TVs + 1 Android). Ajuste os preços e confirme:</p>' +
        (data.preview || []).map((p) => `<div class="flex flex-wrap items-center gap-2">
          <span class="min-w-52">${esc(p.name)} • ${esc(p.days)} dias ${p.exists ? '<span class="text-amber-300">(já existe, não duplica)</span>' : ''}</span>
          <label>R$ <input id="iptvPrice_${esc(p.id)}" type="number" min="1" step="0.01" value="${esc(p.price)}" ${p.exists ? 'disabled' : ''} class="w-24 bg-black/30 border border-white/10 rounded-xl px-2 py-1.5 text-xs text-white" /></label>
        </div>`).join('') +
        ((data.legacyToDisable || []).length ? `<p class="text-amber-300">${data.legacyToDisable.length} produto(s) IPTV Warez antigo(s), com preço errado, serão desativados (sem apagar).</p>` : '') +
        ((data.toCreate || (data.legacyToDisable || []).length) ? '<button onclick="createIptvServerProducts()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar e criar na grade</button>'
          : '<p class="text-emerald-300">Todos já estão na grade ✅</p>');
    }
  };

  window.createIptvServerProducts = async function () {
    const box = document.getElementById('iptvProductsReport');
    const prices = {};
    document.querySelectorAll('[id^="iptvPrice_"]').forEach((el) => { prices[el.id.replace('iptvPrice_', '')] = Number(el.value); });
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'create', prices });
    if (!ok) { if (box) box.innerHTML = '<span class="text-red-300">Não foi possível criar. Tente de novo.</span>'; return; }
    if (box) box.innerHTML = `<span class="text-emerald-300">${(data.created || []).length} produto(s) IPTV Warez criado(s) na grade${(data.disabled || []).length ? ` e ${data.disabled.length} antigo(s) desativado(s)` : ''} ✅ Use Ocultar IPTV manual para deixar só o Warez.</span>`;
    if (typeof loadState === 'function') loadState();
  };

  window.previewGranorbitProducts = async function () {
    const box = document.getElementById('iptvProductsReport');
    if (box) box.textContent = 'Montando prévia Granorbit…';
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'granorbit_preview' });
    if (!ok) { if (box) box.innerHTML = '<span class="text-red-300">Não foi possível montar a prévia.</span>'; return; }
    if (box) box.innerHTML = '<p class="text-gray-200 font-bold">IPTV Granorbit 1 tela em promoção (sem apps parceiros, app ativo ou grátis como XCIPTV). Ajuste e confirme:</p>' +
      (data.preview || []).map((p) => `<div class="flex flex-wrap items-center gap-2"><span class="min-w-52">${esc(p.name)} • ${esc(p.days)} dias • de R$ ${Number(p.oldPrice).toFixed(2)} ${p.exists ? '<span class="text-amber-300">(já existe)</span>' : ''}</span><label>por R$ <input id="granorbitPrice_${esc(p.id)}" type="number" min="1" step="0.01" value="${esc(p.price)}" ${p.exists ? 'disabled' : ''} class="w-24 bg-black/30 border border-white/10 rounded-xl px-2 py-1.5 text-xs text-white" /></label></div>`).join('') +
      (data.toCreate ? '<button onclick="createGranorbitProducts()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar e criar Granorbit na grade</button>' : '<p class="text-emerald-300">Todos já estão na grade ✅</p>');
  };
  window.createGranorbitProducts = async function () {
    const box = document.getElementById('iptvProductsReport');
    const prices = {};
    document.querySelectorAll('[id^="granorbitPrice_"]').forEach((el) => { prices[el.id.replace('granorbitPrice_', '')] = Number(el.value); });
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'granorbit_create', prices });
    if (box) box.innerHTML = ok ? `<span class="text-emerald-300">${(data.created || []).length} produto(s) Granorbit criado(s) na grade ✅</span>` : '<span class="text-red-300">Não foi possível criar. Tente de novo.</span>';
    if (ok && typeof loadState === 'function') loadState();
  };

  let hiddenManualIptvIds = [];
  window.previewHideManualIptv = async function () {
    const box = document.getElementById('iptvProductsReport');
    if (box) box.textContent = 'Conferindo IPTV manuais…';
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'hide_preview' });
    if (!ok) { if (box) box.innerHTML = '<span class="text-red-300">Não foi possível conferir.</span>'; return; }
    if (box) box.innerHTML = data.toHide
      ? '<p class="text-gray-200 font-bold">' + data.toHide + ' IPTV manual(is) serão ocultados, deixando só os automáticos Warez/Granorbit (sem apagar):</p>' +
        (data.preview || []).map((p) => `<p>• ${esc(p.name)} • R$ ${Number(p.price || 0).toFixed(2)}</p>`).join('') +
        '<button onclick="applyHideManualIptv()" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Confirmar ocultar IPTV manual</button>'
      : '<p class="text-emerald-300">Nenhum IPTV manual ativo. Só automáticos na grade ✅</p>';
  };
  window.applyHideManualIptv = async function () {
    const box = document.getElementById('iptvProductsReport');
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'hide_apply' });
    if (!ok) { if (box) box.innerHTML = '<span class="text-red-300">Não foi possível ocultar.</span>'; return; }
    hiddenManualIptvIds = data.hiddenIds || [];
    if (box) box.innerHTML = `<span class="text-emerald-300">${data.hidden || 0} IPTV manual(is) ocultado(s). Só Warez na grade ✅</span>` +
      (hiddenManualIptvIds.length ? ' <button onclick="undoHideManualIptv()" class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold">Desfazer</button>' : '');
    if (typeof loadState === 'function') loadState();
  };
  window.undoHideManualIptv = async function () {
    const box = document.getElementById('iptvProductsReport');
    const { ok, data } = await iptvAdminFetch('/api/admin?action=iptv-products', { action: 'hide_undo', ids: hiddenManualIptvIds });
    if (ok && box) box.innerHTML = `<span class="text-emerald-300">${(data.restored || []).length} IPTV manual(is) restaurado(s).</span>`;
    hiddenManualIptvIds = [];
    if (typeof loadState === 'function') loadState();
  };

  let ggramPrevious = null;
  async function ggramSyncCall(payload) {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionData?.session?.access_token || ''}`,
      },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  }

  window.syncGgramServices = async function (mode) {
    const box = document.getElementById('ggramSyncReport');
    if (box) box.textContent = mode === 'apply' ? 'Aplicando…' : 'Buscando serviços na Ggram e casando produtos…';
    const { ok, data } = await ggramSyncCall({ mode });
    if (!ok) {
      if (box) box.innerHTML = `<span class="text-red-300">Não foi possível sincronizar (${esc(data.error || 'erro')}). Confira a chave SMM na Vercel.</span>`;
      return;
    }
    if (mode === 'apply') {
      ggramPrevious = data.previous || [];
      document.getElementById('ggramUndoBtn')?.classList.toggle('hidden', !ggramPrevious.length);
      document.getElementById('ggramApplyBtn')?.classList.add('hidden');
      showToast(`${data.applied} produto(s) agora com entrega API Ggram!`, 'success');
    }
    const labels = { matched: '✅ Casado', ambiguous: '⚠️ Ambíguo', unmatched: '❌ Sem correspondência' };
    const matched = (data.report || []).filter((r) => r.status === 'matched').length;
    document.getElementById('ggramApplyBtn')?.classList.toggle('hidden', mode !== 'preview' || !matched);
    if (box) {
      box.innerHTML = (data.report || []).length
        ? data.report.map((r) => `<p>${labels[r.status] || r.status} <b class="text-gray-200">${esc(r.productName)}</b>${r.service ? ` → serviço #${esc(r.service.id)} ${esc(r.service.name)} • pacote ${esc(r.quantity)}` : ''}${r.reason ? ` • ${esc(r.reason)}` : ''}${r.estimatedCost !== null && r.estimatedCost !== undefined ? ` • custo estimado R$ ${Number(r.estimatedCost).toFixed(2)}` : ''}${r.costAbovePrice ? ' <span class="text-amber-300">⚠️ custo acima do preço de venda</span>' : ''}</p>`).join('')
        : 'Nenhum produto de redes sociais encontrado no catálogo.';
    }
  };

  window.undoGgramSync = async function () {
    if (!ggramPrevious?.length) return;
    const { ok } = await ggramSyncCall({ mode: 'undo', previous: ggramPrevious });
    if (!ok) { showToast('Não foi possível desfazer.', 'error'); return; }
    ggramPrevious = null;
    document.getElementById('ggramUndoBtn')?.classList.add('hidden');
    showToast('Sincronização desfeita, produtos voltaram ao estado anterior.', 'success');
    renderAdminOrders();
  };

  let ggramCreatedIds = null;
  window.importGgramAll = async function (mode) {
    const box = document.getElementById('ggramSyncReport');
    if (box) box.textContent = mode === 'apply' ? 'Importando todos os serviços…' : 'Buscando todos os serviços da Ggram…';
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { if (box) box.innerHTML = `<span class="text-red-300">Não foi possível importar (${esc(data.error || 'erro')}${data.stage ? ' • ' + esc(data.stage) : ''}${data.code ? ' • ' + esc(data.code) : ''}).</span>`; return; }
    if (mode === 'apply') {
      ggramCreatedIds = data.createdIds || [];
      document.getElementById('ggramImportUndoBtn')?.classList.toggle('hidden', !ggramCreatedIds.length);
      document.getElementById('ggramImportApplyBtn')?.classList.add('hidden');
      showToast(`${data.created} produto(s) importados da Ggram!`, 'success');
      if (box) box.textContent = `${data.created} produtos criados com entrega API e preço custo + 200%.`;
      return;
    }
    document.getElementById('ggramImportApplyBtn')?.classList.toggle('hidden', !data.total);
    const cats = Object.entries(data.byCategory || {}).map(([c, n]) => `${esc(c)}: ${n}`).join(' • ');
    if (box) box.innerHTML = `<p><b class="text-gray-200">${data.total} produtos</b> serão criados (preço = custo + 200%, mínimo R$ 4,90). ${cats}</p>` +
      (data.examples || []).map((e) => `<p>${esc(e.name)} — custo R$ ${Number(e.cost).toFixed(2)} → venda R$ ${Number(e.price).toFixed(2)}</p>`).join('') +
      `<p>Ignorados: ${data.skippedExcluded || 0} internos/excluídos, ${data.skippedDuplicate || 0} já existentes, ${data.skippedWeird || 0} estranhos (nome sem rede/tipo ou preço absurdo).</p>`;
  };
  window.undoGgramImport = async function () {
    if (!ggramCreatedIds?.length) return;
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode: 'undo', createdIds: ggramCreatedIds }) });
    if (!res.ok) { showToast('Não foi possível desfazer a importação.', 'error'); return; }
    ggramCreatedIds = null;
    document.getElementById('ggramImportUndoBtn')?.classList.add('hidden');
    showToast('Importação desfeita, produtos criados removidos.', 'success');
  };

  window.applyGgramImages = async function (mode) {
    const box = document.getElementById('ggramSyncReport');
    if (box) box.textContent = mode.endsWith('_apply') ? 'Aplicando imagens…' : 'Conferindo imagens dos produtos…';
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { if (box) box.innerHTML = `<span class="text-red-300">Não foi possível aplicar imagens (${esc(data.error || 'erro')}${data.stage ? ' • ' + esc(data.stage) : ''}).</span>`; return; }
    if (mode === 'images_apply' || mode === 'fix_images_apply') {
      document.getElementById('ggramImagesApplyBtn')?.classList.add('hidden');
      document.getElementById('ggramFixImagesApplyBtn')?.classList.add('hidden');
      showToast(`${data.updated} produto(s) com imagem!`, 'success');
      if (box) box.textContent = `${data.updated} produtos receberam arte própria. ${data.kept || 0} imagens personalizadas foram mantidas.`;
      return;
    }
    document.getElementById(mode === 'fix_images_preview' ? 'ggramFixImagesApplyBtn' : 'ggramImagesApplyBtn')?.classList.toggle('hidden', !data.total);
    if (box) box.innerHTML = `<p><b class="text-gray-200">${data.total} produtos</b> receberão arte própria por produto/categoria. ${data.kept || data.withImage || 0} imagens personalizadas serão mantidas.</p>` +
      (data.examples || []).map((e) => `<p>${esc(e.name)} → ${esc(e.image)}</p>`).join('');
  };

  let ggramRepricePrevious = null;
  window.repriceGgramImported = async function (mode) {
    const box = document.getElementById('ggramSyncReport');
    if (box) box.textContent = mode === 'reprice_apply' ? 'Reajustando preços…' : 'Calculando reajuste pela tabela antiga…';
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { if (box) box.innerHTML = `<span class="text-red-300">Não foi possível reajustar (${esc(data.error || 'erro')}${data.stage ? ' • ' + esc(data.stage) : ''}).</span>`; return; }
    if (mode === 'reprice_apply') {
      ggramRepricePrevious = data.previous || [];
      document.getElementById('ggramRepriceUndoBtn')?.classList.toggle('hidden', !ggramRepricePrevious.length);
      document.getElementById('ggramRepriceApplyBtn')?.classList.add('hidden');
      showToast(`${data.updated} produto(s) reajustados!`, 'success');
      if (box) box.textContent = `${data.updated} produtos importados reajustados para a tabela antiga (nunca abaixo de custo + 200%).`;
      return;
    }
    document.getElementById('ggramRepriceApplyBtn')?.classList.toggle('hidden', !data.total);
    if (box) box.innerHTML = `<p><b class="text-gray-200">${data.total} produtos</b> serão reajustados (100 → R$ 10, 250 → R$ 20, 500 → R$ 35, 1000 → R$ 60, nunca abaixo de custo + 200%). ${data.unchanged || 0} já estão no preço.</p>` +
      (data.examples || []).map((e) => `<p>${esc(e.name)} — R$ ${Number(e.from).toFixed(2)} → R$ ${Number(e.to).toFixed(2)}</p>`).join('');
  };
  window.undoGgramReprice = async function () {
    if (!ggramRepricePrevious?.length) return;
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode: 'reprice_undo', previous: ggramRepricePrevious }) });
    if (!res.ok) { showToast('Não foi possível desfazer o reajuste.', 'error'); return; }
    ggramRepricePrevious = null;
    document.getElementById('ggramRepriceUndoBtn')?.classList.add('hidden');
    showToast('Reajuste desfeito, preços anteriores restaurados.', 'success');
  };

  let ggramHiddenIds = null;
  window.cleanupGgramImported = async function (mode) {
    const box = document.getElementById('ggramSyncReport');
    if (box) box.textContent = mode === 'cleanup_apply' ? 'Ocultando importados estranhos…' : 'Conferindo importados estranhos…';
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { if (box) box.innerHTML = `<span class="text-red-300">Não foi possível limpar (${esc(data.error || 'erro')}${data.stage ? ' • ' + esc(data.stage) : ''}).</span>`; return; }
    if (mode === 'cleanup_apply') {
      ggramHiddenIds = data.hiddenIds || [];
      document.getElementById('ggramCleanupUndoBtn')?.classList.toggle('hidden', !ggramHiddenIds.length);
      document.getElementById('ggramCleanupApplyBtn')?.classList.add('hidden');
      showToast(`${data.hidden} importado(s) estranhos ocultados!`, 'success');
      if (box) box.textContent = `${data.hidden} produtos estranhos ocultados da loja (não apagados). ${data.kept || 0} importados normais mantidos.`;
      return;
    }
    document.getElementById('ggramCleanupApplyBtn')?.classList.toggle('hidden', !data.total);
    if (box) box.innerHTML = `<p><b class="text-gray-200">${data.total} importados estranhos</b> serão ocultados (sem apagar): nome sem rede/tipo, preço acima de R$ 200 ou custo unitário absurdo. ${data.kept || 0} normais ficam.</p>` +
      (data.examples || []).map((e) => `<p>${esc(e.name)} — R$ ${Number(e.price).toFixed(2)} (${esc((e.reasons || []).join(', '))})</p>`).join('');
  };
  window.undoGgramCleanup = async function () {
    if (!ggramHiddenIds?.length) return;
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const res = await fetch('/api/smm-import', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData?.session?.access_token || ''}` }, body: JSON.stringify({ mode: 'cleanup_undo', hiddenIds: ggramHiddenIds }) });
    if (!res.ok) { showToast('Não foi possível desfazer a limpeza.', 'error'); return; }
    ggramHiddenIds = null;
    document.getElementById('ggramCleanupUndoBtn')?.classList.add('hidden');
    showToast('Limpeza desfeita, produtos voltaram a aparecer.', 'success');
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
    window.dispatchPushNotifications();
    showToast('Entrega enviada para o cliente na plataforma!', 'success');
    renderAdminOrders();
  };

  // Retorno do Mercado Pago: abre Meus pedidos para o cliente ver a entrega.
  document.addEventListener('DOMContentLoaded', () => {
    ensureAdminOrdersTab();
    captureReferralFromUrl();
    setTimeout(() => { linkPendingReferral(); refreshLoyalty(); }, 1200);
    window.refreshAccountTopLabel();
    if (isCloudMode && supabaseClient) supabaseClient.auth.onAuthStateChange(() => window.refreshAccountTopLabel());
    // renderStoreProducts já renderiza as seções; sem render duplicado aqui.
    // Push pendente de evento gravado sem despacho (ex.: aba fechada no
    // meio) sai na próxima abertura de qualquer conta logada.
    setTimeout(() => window.dispatchPushNotifications(), 2500);
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (hashParams.get('error') || params.get('error')) {
      // Link de confirmação expirado/inválido: abre o login com aviso.
      history.replaceState(null, '', window.location.pathname);
      showToast('O link expirou ou já foi usado. Entre com seu e-mail e senha ou peça um novo link.', 'error');
      setTimeout(() => openAccount(), 600);
    } else if (params.get('senha') === 'nova' || hashParams.get('type') === 'recovery') {
      passwordRecoveryMode = true;
      history.replaceState(null, '', window.location.pathname);
      showToast('Defina sua nova senha para concluir.', 'info');
      setTimeout(() => openAccount(), 600);
    } else if (params.get('email') === 'confirmado' || hashParams.get('type') === 'signup') {
      // Voltou do link do e-mail: sessão é criada pelo Supabase e a
      // Área do cliente abre direto com o aviso de confirmação.
      history.replaceState(null, '', window.location.pathname);
      showToast('E-mail confirmado! Bem-vindo à UltraView.', 'success');
      setTimeout(() => openAccount(), 600);
    } else if (params.get('pedido') || params.get('notificacoes')) {
      const orderId = params.get('pedido');
      history.replaceState(null, '', window.location.pathname);
      setTimeout(async () => {
        await openAccount();
        if (orderId && /^[0-9a-f-]{36}$/i.test(orderId)) window.openOrderChat(orderId);
        else window.setAccountSection('notificacoes');
      }, 600);
    } else if (params.get('checkout') === 'success') {
      showToast('Pagamento recebido! Sua entrega aparece em Minha conta.', 'success');
      setTimeout(() => openAccount(), 600);
    } else if (params.get('checkout') === 'pending') {
      showToast('Pagamento pendente. Assim que aprovar, a entrega aparece em Minha conta.', 'info');
    } else if (params.get('checkout') === 'failure') {
      showToast('Pagamento não concluído. Você pode tentar de novo.', 'error');
    }
  });
})();

  // Teste grátis IPTV só no Warez: o banner cria o teste pela API
  // (cliente logado, 1 por cliente) em qualquer aba de servidor.
  // Granorbit é só venda paga/renovação, sem teste.
  function updateIptvTrialBanner() {
    const banner = document.getElementById('iptvTestBanner');
    if (!banner) return;
    const strong = banner.querySelector('strong');
    const span = banner.querySelector('a span');
    if (strong) strong.textContent = 'Teste Grátis Warez';
    const sub = banner.querySelector('p');
    if (sub) sub.innerHTML = 'Gere seu acesso na hora pelo <strong class="text-cyan-300">Teste Grátis Warez</strong>, direto na plataforma.';
    if (span) span.textContent = 'Teste Grátis Warez (Gerar Agora)';
  }
  document.addEventListener('click', async (event) => {
    const tab = event.target.closest && event.target.closest('#iptvServerTabs button');
    if (tab) setTimeout(updateIptvTrialBanner, 0);
    const link = event.target.closest && event.target.closest('#iptvTestBanner a');
    if (!link) return;
    event.preventDefault();
    const { data } = supabaseClient ? await supabaseClient.auth.getSession() : { data: {} };
    if (!data || !data.session) { openAccount(); showToast('Entre na sua conta para gerar o teste grátis Warez.', 'info'); return; }
    showToast('Gerando seu teste grátis Warez...', 'info');
    try {
      const res = await fetch('/api/order-action', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token }, body: JSON.stringify({ action: 'iptv_trial', provider: 'wmanage' }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.content) { showToast('Teste criado! Acesso salvo em Compras.', 'success'); openAccount(); }
      else if (out.error === 'trial_already_used') { showToast('Você já usou o teste grátis Warez. Veja em Compras.', 'info'); openAccount(); }
      else showToast('Não foi possível gerar o teste: ' + (out.detail || out.error || 'erro') + (out.stage ? ' (' + out.stage + (out.status ? ' HTTP ' + out.status : '') + ')' : ''), 'error');
    } catch { showToast('Não foi possível gerar o teste agora.', 'error'); }
  });
