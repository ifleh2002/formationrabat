// Résultats validés de l'Atelier J3, en lecture seule pour les inscrits (authentifiés par leur code participant).
// Ne renvoie que ce que le formateur a validé : jamais le prompt, les remarques ni l'extrait nominatif de « Nettoyer ».
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const code = String(b.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return rep(401, { error: "Code participant inconnu." });
  const { data: p } = await db.from("participants").select("id").eq("code", code).maybeSingle();
  if (!p) return rep(401, { error: "Code participant inconnu." });

  const { data: rows } = await db.from("atelier_j3").select("etape, ordre, titre, contenu, publie, publie_entree, valide, valide_at").order("ordre");
  const tout = rows || [];
  const foyer = tout.find((r) => r.etape === "_foyer")?.contenu?.foyer || null;
  const publies = tout.filter((r) => r.ordre > 0 && r.valide && r.valide_at && r.publie);
  const analyserOk = publies.some((r) => r.etape === "analyser");
  const etapes = tout.filter((r) => r.ordre > 0).map((r) => {
    const ok = publies.includes(r);
    // deno-lint-ignore no-explicit-any
    const c: any = r.contenu || {};
    // deno-lint-ignore no-explicit-any
    const e: any = { etape: r.etape, titre: r.titre, question: c.titre || "", valide: ok };
    if (ok) { e.resultat = r.publie; e.valide_at = r.valide_at; }
    if (ok && r.etape === "analyser") { e.tableau = r.publie_entree; e.population = c.population || null; e.titre_courbe = c.graphique?.titre || ""; }
    if (r.etape === "ecrire" && (ok || analyserOk)) {
      e.dossier = (c.textes || [])[0]?.texte || "";
      e.parties = c.parties || [];
    }
    return e;
  });
  return rep(200, { foyer: foyer ? { nom: foyer.nom, mention: foyer.mention, resume: foyer.resume } : null, etapes });
});
