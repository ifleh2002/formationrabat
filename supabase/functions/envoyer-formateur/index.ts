// Un inscrit envoie au formateur un texte, un fichier, ou les deux (authentifié par son code participant).
// Le fichier va dans le bucket privé « messages », sous inscrits/<participant>/ : seul le formateur peut l'ouvrir.
// Actions : envoyer { texte, fichier?: { nom, type, donnees (base64) } } ; liste (ses propres envois).
import { createClient } from "npm:@supabase/supabase-js@2";
import { decodeBase64 } from "jsr:@std/encoding@1/base64";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const MAX_OCTETS = 10 * 1024 * 1024;
const MAX_JOUR = 40;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { return rep(400, { error: "Requête invalide ou fichier trop lourd." }); }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const code = String(b.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return rep(401, { error: "Code participant inconnu." });
  const { data: p } = await db.from("participants").select("id").eq("code", code).maybeSingle();
  if (!p) return rep(401, { error: "Code participant inconnu." });
  const action = String(b.action || "");

  if (action === "liste") {
    const { data } = await db.from("envois_formateur").select("id, texte, fichier_nom, lu, created_at").eq("participant_id", p.id).order("created_at", { ascending: false }).limit(50);
    return rep(200, { envois: data || [] });
  }

  if (action === "envoyer") {
    const texte = String(b.texte || "").slice(0, 20000).trim();
    const f = b.fichier && b.fichier.donnees ? b.fichier : null;
    if (!texte && !f) return rep(400, { error: "Écrivez un message ou joignez un fichier." });
    const depuis = new Date(Date.now() - 86400000).toISOString();
    const { count } = await db.from("envois_formateur").select("id", { count: "exact", head: true }).eq("participant_id", p.id).gte("created_at", depuis);
    if ((count || 0) >= MAX_JOUR) return rep(429, { error: "Trop d'envois aujourd'hui : voyez le formateur." });
    const { data: der } = await db.from("envois_formateur").select("created_at").eq("participant_id", p.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (der && Date.now() - new Date(der.created_at).getTime() < 5000) return rep(429, { error: "Patientez quelques secondes avant un nouvel envoi." });

    // deno-lint-ignore no-explicit-any
    const ligne: any = { participant_id: p.id, texte };
    if (f) {
      let octets: Uint8Array;
      try { octets = decodeBase64(String(f.donnees)); } catch { return rep(400, { error: "Fichier illisible." }); }
      if (!octets.length) return rep(400, { error: "Fichier vide." });
      if (octets.length > MAX_OCTETS) return rep(400, { error: "Fichier trop lourd (10 Mo au plus)." });
      const nom = String(f.nom || "fichier").slice(0, 150);
      const sur = nom.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80) || "fichier";
      const type = /^[\w.+-]+\/[\w.+-]+$/.test(String(f.type || "")) ? String(f.type) : "application/octet-stream";
      const path = `inscrits/${p.id}/${crypto.randomUUID()}_${sur}`;
      const { error } = await db.storage.from("messages").upload(path, octets, { contentType: type, upsert: false });
      if (error) return rep(500, { error: "Envoi du fichier impossible : " + error.message });
      Object.assign(ligne, { fichier_path: path, fichier_nom: nom, fichier_type: type, taille: octets.length });
    }
    const { data: n, error } = await db.from("envois_formateur").insert(ligne).select("id, created_at").single();
    if (error) return rep(500, { error: "Envoi impossible : " + error.message });
    return rep(200, { ok: true, id: n.id, created_at: n.created_at });
  }
  return rep(400, { error: "Action inconnue." });
});
