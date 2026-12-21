// Outils du rapporteur de groupe (page Ateliers, sans compte : authentifié par son code participant).
// Actions : « liste » (copies déjà jointes), « envoyer » (photo JPEG ou PDF en base64, rangée dans le bucket privé « copies »),
// « retirer » (une copie), « corriger » (Claude commente le brouillon du groupe ; la correction est enregistrée et lisible par le groupe),
// « voir » (tout membre du groupe lit cette correction).
// Hors « voir », seul le rapporteur du jour, pour un atelier collectif ouvert, peut s'en servir. Aucun nom de participant n'est envoyé à Claude.
// Secrets : ANTHROPIC_API_KEY ; ANTHROPIC_WORKSPACE_ID facultatif.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { encodeBase64, decodeBase64 } from "jsr:@std/encoding@1/base64";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const MAX_COPIES = 6;
const MAX_OCTETS = 6 * 1024 * 1024;
const derniers = new Map<string, number>(); // anti-rafale : une correction toutes les 20 s par rapporteur (par instance)

const SYSTEME = `Tu aides le rapporteur d'un groupe pendant un atelier de la formation « Intelligence en santé publique avec application de l'IA » (surveillance épidémiologique, ministère de la Santé du Maroc, DELM / CNOUSP, avec l'OMS). Le groupe n'a pas encore rendu sa réponse : tu lis son brouillon (champs saisis et/ou photo de la copie) et tu l'aides à l'améliorer AVANT l'envoi.
Réponds en français, directement au groupe (« vous »), en 8 lignes au maximum :
**Ce qui va :** 1 à 2 lignes ;
**À corriger ou compléter :** pour chaque question qui en a besoin, une ligne « Question N : … » avec la correction ou l'élément manquant ;
**Conseil :** 1 ligne.
Repères : vérification des sorties de l'IA, protection des données personnelles et loi 09-08, RSI, rigueur épidémiologique, méthode de prompt R-T-C-C-I (Rôle, Tâche, Contexte, Contraintes, Itération).
Règles : bienveillant, précis ; ne rédige pas toute la réponse à leur place, guide-les ; n'invente rien ; aucun nom de personne ; signale ce qui est illisible sur une photo.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const code = String(b.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return rep(401, { error: "Code participant inconnu." });
  const { data: p } = await db.from("participants").select("id, groupe_id").eq("code", code).maybeSingle();
  if (!p) return rep(401, { error: "Code participant inconnu." });
  const { data: a } = await db.from("ateliers").select("*").eq("id", String(b.atelier_id || "")).maybeSingle();
  if (!a) return rep(404, { error: "Atelier introuvable." });
  if (a.mode !== "groupe") return rep(400, { error: "Réservé aux ateliers à réponse collective." });
  if (!p.groupe_id) return rep(403, { error: "Vous n'êtes dans aucun groupe : voyez le formateur." });
  const { data: ag } = await db.from("atelier_groupe").select("texte, photos, correction, correction_maj").eq("atelier_id", a.id).eq("groupe_id", p.groupe_id).maybeSingle();
  const action = String(b.action || "");
  // « voir » : tout membre du groupe lit la dernière correction de Claude demandée par son rapporteur (lecture seule).
  if (action === "voir") return rep(200, { correction: ag?.correction || "", maj: ag?.correction_maj || null });

  const { data: ra } = await db.from("rapporteurs").select("participant_id").eq("groupe_id", p.groupe_id).eq("jour", a.jour).maybeSingle();
  if (!ra || ra.participant_id !== p.id) return rep(403, { error: "Seul le rapporteur de votre groupe pour ce jour peut faire cela." });

  const photos: { path: string; nom?: string; type?: string }[] = Array.isArray(ag?.photos) ? ag!.photos : [];
  const liste = () => photos.map((f, i) => ({ i, nom: f.nom || `Copie ${i + 1}`, type: f.type || "" }));
  if (action === "liste") return rep(200, { copies: liste(), correction: ag?.correction || "", maj: ag?.correction_maj || null });
  if (!a.ouvert) return rep(403, { error: "Cet atelier est fermé." });

  if (action === "envoyer") {
    const type = b.type === "application/pdf" ? "application/pdf" : "image/jpeg";
    let octets: Uint8Array;
    try { octets = decodeBase64(String(b.donnees || "")); } catch { return rep(400, { error: "Fichier illisible." }); }
    if (!octets.length) return rep(400, { error: "Fichier vide." });
    if (octets.length > MAX_OCTETS) return rep(400, { error: "Fichier trop lourd (6 Mo au plus)." });
    if (photos.length >= MAX_COPIES) return rep(400, { error: `${MAX_COPIES} copies au plus : retirez-en une d'abord.` });
    const path = `${a.id}/${p.groupe_id}/${crypto.randomUUID()}.${type === "application/pdf" ? "pdf" : "jpg"}`;
    const { error } = await db.storage.from("copies").upload(path, octets, { contentType: type });
    if (error) return rep(500, { error: "Envoi impossible : " + error.message });
    photos.push({ path, nom: String(b.nom || "copie").slice(0, 120), type });
    const { error: e2 } = await db.from("atelier_groupe").upsert({ atelier_id: a.id, groupe_id: p.groupe_id, photos, updated_at: new Date().toISOString() }, { onConflict: "atelier_id,groupe_id" });
    if (e2) return rep(500, { error: e2.message });
    return rep(200, { copies: liste() });
  }

  if (action === "retirer") {
    const i = Number(b.index);
    if (!Number.isInteger(i) || i < 0 || i >= photos.length) return rep(400, { error: "Copie introuvable." });
    const [f] = photos.splice(i, 1);
    await db.storage.from("copies").remove([f.path]);
    await db.from("atelier_groupe").update({ photos, updated_at: new Date().toISOString() }).eq("atelier_id", a.id).eq("groupe_id", p.groupe_id);
    return rep(200, { copies: liste() });
  }

  if (action === "corriger") {
    const cle = Deno.env.get("ANTHROPIC_API_KEY");
    if (!cle) return rep(503, { error: "La correction par Claude n'est pas encore activée." });
    const t = derniers.get(p.id) || 0;
    if (Date.now() - t < 20000) return rep(429, { error: "Patientez quelques secondes avant de redemander une correction." });
    derniers.set(p.id, Date.now());
    const questions: string[] = Array.isArray(a.questions) ? a.questions : [];
    const reps: string[] = (Array.isArray(b.reponses) ? b.reponses : []).slice(0, questions.length).map((x: unknown) => String(x ?? "").slice(0, 8000));
    const aTexte = reps.some((x) => x.trim());
    if (!aTexte && !photos.length) return rep(400, { error: "Saisissez une réponse ou joignez une photo de la copie d'abord." });
    // deno-lint-ignore no-explicit-any
    const contenu: any[] = [];
    for (const f of photos.slice(0, 4)) {
      const { data: blob } = await db.storage.from("copies").download(f.path);
      if (!blob) continue;
      const data = encodeBase64(new Uint8Array(await blob.arrayBuffer()));
      contenu.push((f.type || blob.type) === "application/pdf"
        ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
        : { type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
    }
    contenu.push({ type: "text", text: `Atelier du jour ${a.jour} : « ${a.titre} »
${a.consigne ? `Consigne :\n${a.consigne}\n` : ""}${ag?.texte ? `Exercice remis à ce groupe :\n<exercice>\n${ag.texte}\n</exercice>\n` : ""}
Questions :
${questions.map((q, k) => `${k + 1}. ${q}`).join("\n")}

Brouillon du groupe :
${aTexte ? questions.map((q, k) => `Question ${k + 1} : ${(reps[k] || "").trim() || "(vide)"}`).join("\n") : "(rien de saisi : voir la photo de la copie ci-dessus)"}

Aide le groupe à améliorer sa réponse.` });
    const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
    const client = new Anthropic({ apiKey: cle, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });
    try {
      // deno-lint-ignore no-explicit-any
      const r: any = await client.beta.messages.create({
        model: "claude-opus-5-5", max_tokens: 3000, output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        system: SYSTEME, messages: [{ role: "user", content: contenu }],
      // deno-lint-ignore no-explicit-any
      } as any);
      if (r.stop_reason === "refusal") return rep(502, { error: "Claude n'a pas pu commenter cette réponse." });
      // deno-lint-ignore no-explicit-any
      const texte = (r.content as any[]).filter((x) => x.type === "text").map((x) => x.text).join("\n").trim();
      if (!texte) return rep(502, { error: "Réponse vide de Claude, réessayez." });
      const maj = new Date().toISOString();
      await db.from("atelier_groupe").upsert({ atelier_id: a.id, groupe_id: p.groupe_id, correction: texte, correction_maj: maj }, { onConflict: "atelier_id,groupe_id" });
      return rep(200, { correction: texte, maj });
    } catch (e) {
      derniers.delete(p.id);
      if (e instanceof Anthropic.RateLimitError) return rep(429, { error: "Claude est très demandé, réessayez dans une minute." });
      if (e instanceof Anthropic.APIError) return rep(502, { error: `Claude est indisponible pour le moment (${e.status ?? "?"}).` });
      return rep(500, { error: "Erreur inattendue : " + (e as Error).message });
    }
  }
  return rep(400, { error: "Action inconnue." });
});
