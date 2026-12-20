const { SUPABASE_URL, SUPABASE_ANON_KEY, configured, send } = require("./_lib");
const { smmConfigured } = require("./_smm");
const { iptvConfigured, iptvProvidersConfigured } = require("./_iptv");
const { pushConfigured, vapidPublicKey } = require("./_push");

// Public storefront config. Only the anon key (safe with RLS) is exposed.
// When env vars are missing the storefront shows the catalog in
// "configuration pending" mode instead of breaking.
module.exports = (req, res) => {
  send(res, 200, {
    configured: configured(),
    // Só o booleano: a chave SMM nunca sai do servidor.
    smmConfigured: smmConfigured(),
    iptvConfigured: iptvConfigured(),
    iptvProvidersConfigured: iptvProvidersConfigured(),
    // Push: só a chave pública VAPID sai (a privada fica na Vercel).
    pushConfigured: pushConfigured(),
    vapidPublicKey: pushConfigured() ? vapidPublicKey() : null,
    supabaseUrl: SUPABASE_URL || null,
    supabaseAnonKey: SUPABASE_ANON_KEY || null,
    // Sem contato externo: suporte é só pelo site (chat do pedido e
    // área do cliente). Nenhum e-mail/WhatsApp sai na config pública.
  });
};
