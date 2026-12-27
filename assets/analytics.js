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
  var memoryIds = {};
  function storedId(storage, key) {
    try {
      var value = window[storage].getItem(key);
      if (!value) { value = randomId(); window[storage].setItem(key, value); }
      return value;
    } catch (e) { return memoryIds[key] || (memoryIds[key] = randomId()); }
  }
  function clean(value, max) {
    return String(value == null ? '' : value).trim().slice(0, max || 120) || null;
  }
  function campaignSlug(value) {
    var s = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/\s+/g,'-');
    return /^[a-z0-9_-]{1,60}$/.test(s) ? s : null;
  }
  var attribution;
  function trafficContext() {
    if (!attribution) {
      var saved = {};
      try { saved = JSON.parse(sessionStorage.getItem('ultraview_traffic_v2') || '{}') || {}; } catch(e) {}
      var params = new URLSearchParams(location.search);
      var src = String(params.get('utm_source') || '').toLowerCase();
      if (!/^[a-z0-9._-]{1,80}$/.test(src)) src = '';
      var campaign = campaignSlug(params.get('utm_campaign'));
      var host = '';
      try { host = new URL(document.referrer).hostname.replace(/^www\./,''); } catch(e) {}
      if (!/^[a-z0-9._-]{1,80}$/.test(host) || host === location.hostname.replace(/^www\./,'')) host = '';
      attribution = {
        source: src || (/^[a-z0-9._-]{1,80}$/.test(saved.source || '') ? saved.source : '') || host || 'direto',
        campaign: src || campaign ? campaign : campaignSlug(saved.campaign)
      };
      try { sessionStorage.setItem('ultraview_traffic_v2', JSON.stringify(attribution)); } catch(e) {}
    }
    return { sessionId: storedId('sessionStorage','ultraview_session_v1'), source: attribution.source, campaign: attribution.campaign };
  }
  if (typeof window !== 'undefined') window.storeTrafficContext = trafficContext;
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
      visitor_id: storedId('localStorage', 'ultraview_visitor_v1'),
      session_id: storedId('sessionStorage', 'ultraview_session_v1'),
      path: clean(location.pathname, 120),
      category: clean(data && data.category, 80),
      product_id: clean(data && data.productId, 80),
      product_name: clean(data && data.productName, 160),
      referrer: trafficContext().source,
      campaign: trafficContext().campaign,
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
    window.trackStoreCart = function (id) {
      var p = productById(id);
      track('add_to_cart', { productId: id, productName: p.name, category: p.category });
    };
    try {
      if (typeof cart !== 'undefined' && cart.length && !sessionStorage.getItem('ultraview_cart_recovery_dismissed') &&
          !(typeof isAdminAuthenticated !== 'undefined' && isAdminAuthenticated)) {
        document.getElementById('cartRecoveryBanner')?.classList.remove('hidden');
      }
    } catch(e) {}
    window.dismissCartRecovery = function () {
      document.getElementById('cartRecoveryBanner')?.classList.add('hidden');
      try { sessionStorage.setItem('ultraview_cart_recovery_dismissed','1'); } catch(e) {}
    };
    return true;
  }

  // ---- Agregação pura (testável) ----
  function aggregateTraffic(events) {
    var visitors = Object.create(null), sessions = Object.create(null), categories = Object.create(null), productsMap = Object.create(null), origins = Object.create(null);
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
  function aggregateFunnel(events, orders, now) {
    var sessions = new Map(), groups = new Map(), paidOrders = 0, unattributed = 0;
    function get(id) {
      if (!sessions.has(id)) sessions.set(id, { visit:false, product:false, cart:false, checkout:false, paid:false, last:0, source:'direto', campaign:null, attributed:false });
      return sessions.get(id);
    }
    (events || []).forEach(function(e) {
      if (!e.session_id) return;
      var s = get(e.session_id);
      var dt = Date.parse(e.created_at) || 0;
      if (!s.attributed || e.event_type === 'page_view' && dt >= (s.attributionDate || 0)) {
        s.source = e.referrer || 'direto'; s.campaign = e.campaign || null; s.attributed = true;
        if(e.event_type === 'page_view') s.attributionDate = dt;
      }
      s.last = Math.max(s.last,dt);
      if(e.event_type === 'page_view') s.visit = true;
      if(e.event_type === 'product_view') s.product = true;
      if(e.event_type === 'add_to_cart') s.cart = true;
    });
    (orders || []).forEach(function(o) {
      var paid = Boolean(o.paid_at && ['paid','manual_pending','delivered'].includes(o.status));
      if (paid) { paidOrders++; if (!o.analytics_session_id) unattributed++; }
      if(!o.analytics_session_id) return;
      var s = get(o.analytics_session_id);
      if(!s.attributed) { s.source = o.traffic_source || 'direto'; s.campaign = o.traffic_campaign || null; s.attributed = true; }
      s.cart = true; s.checkout = s.checkout || Boolean(o.mp_preference_id || paid); s.paid = s.paid || paid;
      s.last = Math.max(s.last, Date.parse(o.created_at) || 0);
    });
    var out = {visits:0, products:0, carts:0, checkouts:0, paid:0, paidOrders:paidOrders, unattributed:unattributed, abandoned:0, campaigns:[]};
    sessions.forEach(function(s) {
      // Sessões sem page_view registrada ainda entram nas etapas observadas,
      // mas não no denominador de conversão da visita.
      if(s.cart && !s.checkout && s.last && s.last <= now - 1800000) out.abandoned++;
      if(!s.visit) return;
      out.visits++; if(s.product) out.products++; if(s.cart) out.carts++;
      if(s.checkout) out.checkouts++; if(s.paid) out.paid++;
      var key = JSON.stringify([s.source,s.campaign]);
      if(!groups.has(key)) groups.set(key, {source:s.source,campaign:s.campaign,visits:0,paid:0});
      var g = groups.get(key); g.visits++; if(s.paid) g.paid++;
    });
    out.campaigns = Array.from(groups.values()).sort(function(a,b){return b.visits-a.visits || b.paid-a.paid;});
    return out;
  }
  var loadVersion = 0;
  async function fetchPages(sb, table, fields, start) {
    var rows = [];
    for (var page = 0; page < 10; page++) {
      var r = await sb.from(table).select(fields).gte('created_at',start).order('created_at',{ascending:false}).order('id',{ascending:false}).range(page*1000,page*1000+999);
      if(r.error) throw r.error;
      rows.push.apply(rows,r.data || []);
      if((r.data || []).length < 1000) return {rows:rows,capped:false};
    }
    return {rows:rows,capped:true};
  }
  function pct(n,d) { return d ? (100*n/d).toFixed(1).replace('.',',')+'%' : '—'; }
  function metric(label,n) {
    return '<div class="rounded-xl bg-black/25 border border-white/10 p-3"><p class="text-xs text-gray-400">'+label+'</p><p class="text-2xl font-bold text-white">'+n+'</p></div>';
  }
  if (typeof window !== 'undefined') {
    window.makeTrafficCampaignLink = function () {
      var src = document.getElementById('trafficSource').value;
      var name = campaignSlug(document.getElementById('trafficCampaign').value);
      var status = document.getElementById('trafficCampaignStatus');
      var field = document.getElementById('trafficCampaignLink');
      if(!name) { field.value = ''; status.textContent='Digite até 60 letras, números, hífens ou sublinhados.'; return; }
      var url = new URL('/',location.origin);
      url.searchParams.set('utm_source',src); url.searchParams.set('utm_medium','social'); url.searchParams.set('utm_campaign',name);
      field.value=url.href; status.textContent='Link pronto para divulgar.';
    };
    window.copyTrafficCampaignLink = async function () {
      var field = document.getElementById('trafficCampaignLink'), status = document.getElementById('trafficCampaignStatus');
      if(!field.value) { status.textContent='Gere um link primeiro.'; return; }
      try { await navigator.clipboard.writeText(field.value); status.textContent='Link copiado.'; }
      catch(e) { field.select(); status.textContent='Selecione e copie manualmente.'; }
    };
    window.sendTrafficRecovery = async function(id, btn) {
      if(!/^[0-9a-f-]{36}$/i.test(id) || !confirm('Enviar um único lembrete pelo chat deste pedido?')) return;
      btn.disabled = true;
      try {
        var r = await client().rpc('send_recovery_reminder',{p_order_id:id});
        if(r.error) throw r.error;
        showToast(r.data === true ? 'Lembrete registrado no chat.' : 'Pedido não elegível ou lembrete já enviado.', r.data === true ? 'success' : 'info');
        await window.loadAdminTraffic();
      } catch(e) { showToast('Não foi possível enviar o lembrete.', 'error'); btn.disabled=false; }
    };
    window.loadAdminTraffic = async function (days) {
      if ([1,7,30,90].includes(Number(days))) currentPeriod = Number(days);
      var box = document.getElementById('adminTraffic');
      if(!box) return;
      var version = ++loadVersion;
      document.querySelectorAll('[data-traffic-days]').forEach(function(btn) {
        var active = Number(btn.getAttribute('data-traffic-days')) === currentPeriod;
        btn.className = 'px-3.5 py-2 rounded-xl text-xs font-bold '+(active?'bg-violet-600 text-white':'bg-white/10 hover:bg-white/20 text-white');
        btn.setAttribute('aria-pressed',String(active));
      });
      var sb = client();
      if(!sb) { box.textContent='Supabase não conectado.'; return; }
      box.textContent='Carregando tráfego…';
      try {
        var start = startOfPeriod(currentPeriod), now = Date.now();
        var result = await Promise.all([
          fetchPages(sb,TABLE,'event_type,visitor_id,session_id,category,product_id,product_name,referrer,campaign,created_at',start),
          fetchPages(sb,'orders','id,analytics_session_id,traffic_source,traffic_campaign,status,paid_at,mp_preference_id,created_at',start),
          sb.from('orders').select('id,total_cents,created_at').eq('status','awaiting_payment').eq('recovery_opt_in',true).is('recovery_sent_at',null).is('paid_at',null).not('mp_preference_id','is',null).gte('created_at',new Date(now-7*86400000).toISOString()).lte('created_at',new Date(now-1800000).toISOString()).order('created_at',{ascending:false}).limit(100)
        ]);
        if(version !== loadVersion) return;
        if(result[2].error) throw result[2].error;
        var stats=aggregateTraffic(result[0].rows), f=aggregateFunnel(result[0].rows,result[1].rows,now);
        var cards=metric('Visitas',stats.views)+metric('Visitantes',stats.visitors)+metric('Pedidos pagos',f.paidOrders)+metric('Conversão por sessão',pct(f.paid,f.visits));
        var bars=[['Sessões com visita',f.visits],['Viram produto',f.products],['Carrinho',f.carts],['Pagamento iniciado',f.checkouts],['Compra confirmada',f.paid]].map(function(v){
          return '<div><div class="flex justify-between text-xs text-gray-300 mb-1"><span>'+v[0]+'</span><b>'+v[1]+' · '+pct(v[1],f.visits)+'</b></div><div class="h-2 rounded bg-white/10"><div class="h-2 rounded bg-violet-500" style="width:'+(f.visits?100*v[1]/f.visits:0)+'%"></div></div></div>';
        }).join('');
        var campaignRows=f.campaigns.slice(0,50).map(function(g){return '<tr class="border-t border-white/10"><td class="p-2">'+escHtml(g.source)+'</td><td class="p-2">'+escHtml(g.campaign || 'Sem campanha')+'</td><td class="p-2">'+g.visits+'</td><td class="p-2">'+g.paid+'</td><td class="p-2">'+pct(g.paid,g.visits)+'</td></tr>';}).join('');
        var recoveryRows=(result[2].data || []).map(function(o){
          if(!/^[0-9a-f-]{36}$/i.test(o.id)) return '';
          return '<div class="flex flex-wrap gap-2 justify-between items-center border-t border-white/10 py-2"><div><b class="text-white">#'+escHtml(o.id.slice(0,8))+' · '+escHtml((Number(o.total_cents)/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}))+'</b><p class="text-xs text-gray-400">'+escHtml(new Date(o.created_at).toLocaleString('pt-BR'))+'</p></div><button type="button" class="px-3 py-2 rounded-lg bg-violet-600 text-white text-xs font-bold disabled:opacity-50" onclick="sendTrafficRecovery(\''+o.id+'\',this)">Enviar lembrete</button></div>';
        }).join('');
        box.innerHTML = '<p class="text-xs text-gray-400">Sessões e pedidos criados no período. Compras diretas podem pular a visualização do produto. '+f.unattributed+' pedido(s) pago(s) sem atribuição.</p>'+
          (result[0].capped||result[1].capped?'<p class="text-amber-300 text-xs">Limite de 10.000 registros por tabela; reduza o período para maior precisão.</p>':'')+
          '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">'+cards+'</div>'+
          '<section class="rounded-2xl bg-black/25 border border-white/10 p-4 space-y-3"><h4 class="text-sm font-bold text-white">Funil de vendas</h4>'+bars+'</section>'+
          '<section class="rounded-2xl bg-black/25 border border-white/10 p-4"><h4 class="text-sm font-bold text-white mb-2">Campanhas e origens</h4><div class="overflow-x-auto"><table class="text-xs min-w-full text-left text-gray-300"><thead><tr><th class="p-2">Canal</th><th class="p-2">Campanha</th><th class="p-2">Sessões</th><th class="p-2">Com compra</th><th class="p-2">Conversão</th></tr></thead><tbody>'+ (campaignRows || '<tr><td colspan="5" class="p-2">Sem sessões no período.</td></tr>')+'</tbody></table></div></section>'+
          '<section class="rounded-2xl bg-black/25 border border-white/10 p-4 space-y-2"><h4 class="text-sm font-bold text-white">Recuperação de carrinhos</h4><p class="text-sm text-gray-300"><b class="text-amber-300">'+f.abandoned+'</b> sessões com carrinho e sem pagamento iniciado após 30 min (estimativa, não identifica pessoas).</p><p class="text-xs text-gray-400">Últimos 7 dias: pedidos pendentes há 30 min ou mais, com autorização explícita. Envio manual, único, pelo chat.</p>'+ (recoveryRows||'<p class="text-xs text-gray-400">Nenhum pedido elegível para lembrete.</p>')+'</section>'+
          '<div class="grid lg:grid-cols-3 gap-4">'+listHtml('Categorias mais vistas',stats.topCategories,'Sem dados.')+listHtml('Produtos mais vistos',stats.topProducts,'Sem dados.')+listHtml('Origem das visitas',stats.topOrigins,'Sem dados.')+'</div>';
      } catch(e) {
        if(version===loadVersion) box.innerHTML='<p class="text-amber-300 text-xs">Não foi possível carregar o funil. Confira sua sessão administrativa e tente Atualizar.</p>';
      }
    };
  }

  if (typeof document !== 'undefined') {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (install() || tries > 40) clearInterval(timer);
    }, 500);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { aggregateTraffic: aggregateTraffic, startOfPeriod: startOfPeriod, aggregateFunnel: aggregateFunnel, campaignSlug: campaignSlug };
  }
})();
