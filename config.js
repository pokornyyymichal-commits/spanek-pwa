// Jediné, co je potřeba upravit před nasazením: adresa Edge Functions tvého Supabase projektu.
// (Není to tajná hodnota – přístup chrání APP_TOKEN, který zadáš v aplikaci.)
window.APP_CONFIG = {
  FUNCTIONS_URL: "https://urgbfmkqawhubesxbgsg.supabase.co/functions/v1",

  // "tep"  = testovací režim: jen obrazovka Tep + Nastavení
  // "full" = Dnes, Spánek, Absence, Tep, Nastavení
  MODE: "tep",
};
