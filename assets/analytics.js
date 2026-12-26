// Análise de tráfego própria da UltraView (gratuita, sem função nova).
// Registra só evento anônimo: tipo, categoria/produto, origem (domínio ou
// utm_source) e um código aleatório do navegador. Sem nome, e-mail, IP,
// WhatsApp ou dado de cadastro. Se a tabela ainda não existir no Supabase
// (SQL não rodado), falha em silêncio e a loja segue normal.
(function () {
  'use strict';
  var TABLE = 'store_analytics_events';
  var disabled = false;
  var pageViewSent = false;

  function randomId() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return 'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }
  function storedId(storage, key) {
    try {
      var value = storage.getItem(key);
      if (!value) { value = randomId(); storage.setItem(key, value); }
      return value;
    } catch (e) { return randomId(); }
  }
  function clean(value, max) {
    return String(value == null ? '' : value).trim().slice(0, max || 120) || null;
  }
  function origin() {
    try {
      var utm = new URLSearchParams(location.search).get('utm_source');
      if (utm) return clean(utm.toLowerCase(), 60);
      if (!document.referrer) return 'direto';
      var host = new URL(document.referrer).hostname.replace(/^www\./, '');
      return host === location.hostname.replace(/^www\./, '') ? 'direto' : clean(host, 80);
    } catch (e) { return 'direto'; }
  }
  function client() {
    return (typeof supabaseClient !== 'undefined' && supabaseClient) ? supabaseClient : null;
  }
  function track(eventType, data) {
    if (disabled || typeof document === 'undefined') return;
    // Não contar o próprio Admin navegando na loja.
    try { if (typeof isAdminAuthenticated !== 'undefined' && isAdminAuthenticated) return; } catch (e) {}
    var sb = client();
    if (!sb) return;
    var row = {
      event_type: eventType,
      visitor_id: storedId(localStorage, 'ultraview_visitor_v1'),
      session_id: storedId(sessionStorage, 'ultraview_session_v1'),
      path: clean(location.pathname, 120),
      category: clean(data && data.category, 80),
      product_id: clean(data && data.productId, 80),
      product_name: clean(data && data.productName, 160),
      referrer: origin(),
    };
    try {
      sb.from(TABLE).insert(row).then(function (result) {
        if (result && result.error) disabled = true; // SQL ainda não rodado
      }).catch(function () { disabled = true; });
    } catch (e) { disabled = true; }
  }
  function productById(id) {
    try {
      return (typeof products !== 'undefined' ? products : []).find(function (p) { return p.id === id; }) || {};
    } catch (e) { return {}; }
  }
  function wrap(name, handler) {
    var original = window[name];
    if (typeof original !== 'function' || original.__analyticsWrapped) return false;
    var wrapped = function () {
      try { handler.apply(null, arguments); } catch (e) {}
      return original.apply(this, arguments);
    };
    wrapped.__analyticsWrapped = true;
    window[name] = wrapped;
    return true;
  }
  function install() {
    if (!client()) return false;
    if (!pageViewSent) { pageViewSent = true; track('page_view'); }
    wrap('selectCategory', function (category) {
      if (category && category !== 'Todos') track('category_view', { category: category });
    });
    wrap('openProductDetailById', function (id) {
      var p = productById(id);
      track('product_view', { productId: id, productName: p.name, category: p.category });
    });
    wrap('addToCart', function (id) {
      var p = productById(id);
      track('add_to_cart', { productId: id, productName: p.name, category: p.category });
    });
    return true;
  }

  // ---- Agregação pura (testável) ----
  function aggregateTraffic(events) {
    var visitors = {}, sessions = {}, categories = {}, productsMap = {}, origins = {};
    var views = 0, productViews = 0, carts = 0;
    function bump(map, key) { if (key) map[key] = (map[key] || 0) + 1; }
    (events || []).forEach(function (e) {
      if (e.visitor_id) visitors[e.visitor_id] = 1;
      if (e.session_id) sessions[e.session_id] = 1;
      if (e.event_type === 'page_view') { views++; bump(origins, e.referrer || 'direto'); }
      if (e.event_type === 'category_view') bump(categories, e.category);
      if (e.event_type === 'product_view') {
        productViews++;
        bump(productsMap, e.product_name || e.product_id);
        bump(categories, e.category);
      }
      if (e.event_type === 'add_to_cart') carts++;
    });
    function top(map, max) {
      return Object.keys(map).map(function (name) { return { name: name, count: map[name] }; })
        .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'); })
        .slice(0, max || 10);
    }
    return {
      views: views,
      visitors: Object.keys(visitors).length,
      sessions: Object.keys(sessions).length,
      productViews: productViews,
      carts: carts,
      topCategories: top(categories),
      topProducts: top(productsMap),
      topOrigins: top(origins),
    };
  }

  // ---- Painel Admin > Pedidos & Entregas > Tráfego ----
  var currentPeriod = 7;
  function escHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function listHtml(title, items, empty) {
    return '<div class="rounded-2xl bg-black/25 border border-white/10 p-4">' +
      '<h4 class="text-sm font-extrabold text-white mb-2">' + title + '</h4>' +
      (items.length
        ? items.map(function (item, i) {
            return '<p class="text-xs text-gray-300 py-1 border-b border-white/5">' + (i + 1) +
              '. <b class="text-white">' + escHtml(item.name) + '</b> — ' + item.count + '</p>';
          }).join('')
        : '<p class="text-xs text-gray-500">' + empty + '</p>') + '</div>';
  }
  function startOfPeriod(days) {
    var now = new Date();
    var start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    start.setDate(start.getDate() - (days - 1));
    return start.toISOString();
  }
  if (typeof window !== 'undefined') window.loadAdminTraffic = async function (days) {
    if (days) currentPeriod = days;
    var box = document.getElementById('adminTraffic');
    if (!box) return;
    document.querySelectorAll('[data-traffic-days]').forEach(function (btn) {
      var active = Number(btn.getAttribute('data-traffic-days')) === currentPeriod;
      btn.className = 'px-3.5 py-2 rounded-xl text-xs font-bold ' +
        (active ? 'bg-violet-600 text-white' : 'bg-white/10 hover:bg-white/20 text-white');
      btn.setAttribute('aria-pressed', String(active));
    });
    var sb = client();
    if (!sb) { box.innerHTML = '<p class="text-amber-300 text-xs">Supabase não conectado.</p>'; return; }
    box.textContent = 'Carregando tráfego…';
    var result = await sb.from(TABLE)
      .select('event_type,visitor_id,session_id,category,product_id,product_name,referrer,created_at')
      .gte('created_at', startOfPeriod(currentPeriod))
      .order('created_at', { ascending: false })
      .limit(10000);
    if (result.error) {
      box.innerHTML = '<p class="text-amber-300 text-xs">Análise ainda não ativada: rode o SQL da tabela ' +
        '<b>store_analytics_events</b> no Supabase <b>vitrinegr</b> (arquivo da migration no repositório) e toque em Atualizar. ' +
        'A loja continua normal sem ele.</p>';
      return;
    }
    var stats = aggregateTraffic(result.data || []);
    var label = currentPeriod === 1 ? 'Hoje' : 'Últimos ' + currentPeriod + ' dias';
    var cards = [
      ['Visitas à loja', stats.views], ['Visitantes', stats.visitors],
      ['Produtos vistos', stats.productViews], ['Adicionados ao carrinho', stats.carts],
    ].map(function (card) {
      return '<div class="rounded-2xl bg-black/25 border border-white/10 p-4">' +
        '<p class="text-xs font-bold text-gray-400 uppercase">' + card[0] + '</p>' +
        '<p class="text-2xl font-extrabold text-white mt-1">' + card[1] + '</p></div>';
    }).join('');
    box.innerHTML =
      '<p class="text-xs text-gray-500">' + label + ' • ' + stats.sessions + ' sessão(ões) • contagem anônima, sem nome/e-mail/IP. ' +
      'Começa a contar depois que o SQL for rodado; visita do Admin logado não entra.</p>' +
      '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">' + cards + '</div>' +
      '<div class="grid lg:grid-cols-3 gap-4">' +
      listHtml('Categorias mais vistas', stats.topCategories, 'Nenhuma categoria vista no período.') +
      listHtml('Produtos mais vistos', stats.topProducts, 'Nenhum produto aberto no período.') +
      listHtml('Origem das visitas', stats.topOrigins, 'Nenhuma visita no período.') +
      '</div>';
  };

  if (typeof document !== 'undefined') {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (install() || tries > 40) clearInterval(timer);
    }, 500);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { aggregateTraffic: aggregateTraffic, startOfPeriod: startOfPeriod };
  }
})();
