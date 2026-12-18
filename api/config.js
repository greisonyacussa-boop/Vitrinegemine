const { SUPABASE_URL, SUPABASE_ANON_KEY, configured, send } = require("./_lib");

// Public storefront config. Only the anon key (safe with RLS) is exposed.
// When env vars are missing the storefront shows the catalog in
// "configuration pending" mode instead of breaking.
module.exports = (req, res) => {
  send(res, 200, {
    configured: configured(),
    supabaseUrl: SUPABASE_URL || null,
    supabaseAnonKey: SUPABASE_ANON_KEY || null,
    supportWhatsapp: process.env.SUPPORT_WHATSAPP || "5521996946520",
  });
};
