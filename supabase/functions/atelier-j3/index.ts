// Atelier J3 (projeté par le formateur) : applique le prompt d'une étape au texte ou tableau de l'étape,
// avec, pour l'étape « Chercher », la recherche web de Claude (liens et dates renvoyés).
// Réservé au formateur : session Supabase + table admins. Secrets : ANTHROPIC_API_KEY ; ANTHROPIC_WORKSPACE_ID facultatif.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SYSTEME = `Tu assistes une cellule de veille en santé publique au Maroc (DELM / CNOUSP), pendant une formation menée avec l'OMS. La salle suit ton travail au projecteur : sois clair, court et structuré (titres courts, listes, tableaux Markdown).
Applique exactement le prompt de l'étape au texte ou au tableau fourni. Les données d'exercice sont fictives.
N'invente rien : si une information manque, écris « non précisé ». Ne cite aucun nom de patient. Réponds en français, sans préambule.`;

const SYSTEME_WEB = `${SYSTEME}
Tu peux chercher sur le web. Pour chaque information trouvée, donne la date de publication et le lien de la source. Préfère les sources officielles (ministère de la Santé, OMS, ECDC, CDC) et la presse reconnue. Signale clairement ce qui n'est pas confirmé. Si tu ne trouves rien de récent, dis-le.`;

// deno-lint-ignore no-explicit-any
function erreurClaude(e: any) {
  if (e instanceof Anthropic.AuthenticationError) return rep(503, { error: "Clé Claude refusée." });
  if (e instanceof Anthropic.RateLimitError) return rep(429, { error: "Claude est très demandé, réessayez dans une minute." });
  if (e instanceof Anthropic.APIError) {
    const m = String(e?.error?.error?.message || e.message || "").slice(0, 300);
    console.error("Erreur Claude", e.status, m);
    return rep(502, { error: `Claude a refusé la demande (${e.status ?? "?"}) : ${m}` });
  }
  return rep(500, { error: "Erreur inattendue : " + (e as Error).message });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await db.auth.getUser(jwt);
  const mail = u?.user?.email?.toLowerCase();
  if (!mail) return rep(401, { error: "Connexion formateur requise." });
  const { data: adm } = await db.from("admins").select("email").ilike("email", mail.replace(/[\\%_]/g, (c) => "\\" + c)).maybeSingle();
  if (!adm) return rep(403, { error: "Réservé au formateur." });

  const prompt = String(b.prompt || "").slice(0, 20000).trim();
  const entree = String(b.entree || "").slice(0, 60000).trim();
  const web = !!b.web;
  if (!prompt) return rep(400, { error: "Il faut un prompt." });
  if (!entree && !web) return rep(400, { error: "Il faut un texte ou un tableau à traiter." });
  const cle = Deno.env.get("ANTHROPIC_API_KEY");
  if (!cle) return rep(503, { error: "Clé ANTHROPIC_API_KEY absente dans Supabase." });
  const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
  const client = new Anthropic({ apiKey: cle, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });

  // deno-lint-ignore no-explicit-any
  const messages: any[] = [{ role: "user", content: `<prompt>\n${prompt}\n</prompt>${entree ? `\n\n<donnees>\n${entree}\n</donnees>` : ""}` }];
  // deno-lint-ignore no-explicit-any
  const params: any = {
    model: "claude-opus-5-5", max_tokens: 8000, output_config: { effort: "low" },
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    system: web ? SYSTEME_WEB : SYSTEME,
  };
  // Recherche web : on essaie la version la plus récente de l'outil, puis des formes plus simples si l'API la refuse (400).
  // deno-lint-ignore no-explicit-any
  const essais: any[] = web ? [
    { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 6, user_location: { type: "approximate", country: "MA", timezone: "Africa/Casablanca" } }] },
    { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 6 }], sansRepli: true },
    { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 6 }], sansRepli: true },
  ] : [{}];
  // deno-lint-ignore no-explicit-any
  let derniere: any = null;
  for (const essai of essais) {
    // deno-lint-ignore no-explicit-any
    const p: any = { ...params };
    if (essai.tools) p.tools = essai.tools;
    if (essai.sansRepli) { delete p.betas; delete p.fallbacks; }
    try { return await executer(p); }
    catch (e) {
      derniere = e;
      // deno-lint-ignore no-explicit-any
      const st = (e as any)?.status;
      console.error("Essai refusé", JSON.stringify(essai), st, String((e as any)?.error?.error?.message || (e as Error).message).slice(0, 300));
      if (!(e instanceof Anthropic.APIError) || st !== 400) break;
    }
  }
  return erreurClaude(derniere);

  // deno-lint-ignore no-explicit-any
  async function executer(params: any) {
    // deno-lint-ignore no-explicit-any
    let r: any = null;
    // deno-lint-ignore no-explicit-any
    const blocs: any[] = [];
    const msgs = [...messages];
    for (let i = 0; i < 4; i++) {
      r = params.betas ? await client.beta.messages.create({ ...params, messages: msgs }) : await client.messages.create({ ...params, messages: msgs });
      blocs.push(...r.content);
      if (r.stop_reason !== "pause_turn") break;
      msgs.push({ role: "assistant", content: r.content });
    }
    if (r.stop_reason === "refusal") return rep(502, { error: "Claude n'a pas pu traiter cette demande." });
    const sortie = blocs.filter((x) => x.type === "text").map((x) => x.text).join("").trim();
    if (!sortie) return rep(502, { error: "Réponse vide de Claude, réessayez." });
    const vus = new Map<string, { url: string; titre: string; date: string }>();
    for (const x of blocs) {
      if (x.type === "web_search_tool_result" && Array.isArray(x.content)) {
        for (const s of x.content) if (s.url && !vus.has(s.url)) vus.set(s.url, { url: s.url, titre: s.title || s.url, date: s.page_age || "" });
      }
    }
    const cites = new Set<string>();
    for (const x of blocs) if (x.type === "text" && Array.isArray(x.citations)) for (const c of x.citations) if (c.url) cites.add(c.url);
    const sources = [...vus.values()].sort((a, b) => Number(cites.has(b.url)) - Number(cites.has(a.url))).slice(0, 15)
      .map((s) => ({ ...s, cite: cites.has(s.url) }));
    return rep(200, { sortie, sources });
  }
});
