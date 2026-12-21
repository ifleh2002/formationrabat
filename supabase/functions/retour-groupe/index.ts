// Retour à un groupe rédigé par Claude : lit le texte de l'exercice du groupe, ses réponses saisies sur le site et les photos / PDF
// de sa copie (bucket privé « copies »), puis rédige interprétation, ajustements et conseils adressés au groupe.
// Secret requis : ANTHROPIC_API_KEY ; ANTHROPIC_WORKSPACE_ID facultatif. Requête : { atelier_id, groupe_id } avec la session du formateur.
// Aucun nom de participant n'est envoyé. Le retour est enregistré NON publié : le formateur le relit puis le publie.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SYSTEME = `Tu assistes le formateur d'une formation de 4 jours, « Intelligence en santé publique avec application de l'IA », destinée aux cadres de la surveillance épidémiologique du ministère de la Santé du Maroc (DELM, CNOUSP), avec l'OMS. Les participants font des exercices en groupes de 6 ; un groupe rend sa réponse sur papier (photos ou PDF de la copie) et/ou saisie sur le site.
Ta tâche : lire la réponse d'UN groupe et rédiger, en français, un retour adressé directement à ce groupe (« vous »), qui sera affiché aux membres du groupe sur le site de la formation.
Structure attendue (titres ##) :
## Ce que nous avons lu : résumé fidèle de leur réponse en 3 à 5 lignes ; signale clairement les passages illisibles ou absents au lieu de les deviner.
## Points forts : ce qui est juste et bien fait, concrètement.
## Ajustements : erreurs, oublis ou imprécisions, avec pour chacun la correction ou la bonne pratique attendue (vérification des sorties de l'IA, protection des données personnelles et loi 09-08, RSI, rigueur épidémiologique, méthode de prompt R-T-C-C-I : Rôle, Tâche, Contexte, Contraintes, Itération).
## Conseils pour la suite : 2 ou 3 conseils concrets et faciles à appliquer.
Règles : bienveillant, précis, phrases courtes ; n'invente rien ; ne cite aucun nom de personne même s'il figure sur la copie ; si la copie ne répond pas à l'exercice ou est vide, dis-le simplement. Markdown simple, 250 à 450 mots.`;

const MAX_FICHIERS = 10;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  const cle = Deno.env.get("ANTHROPIC_API_KEY");
  if (!cle) return rep(503, { error: "La rédaction automatique n'est pas encore configurée (clé ANTHROPIC_API_KEY absente).", code: "non_configure" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await db.auth.getUser(jwt);
  const mail = u?.user?.email?.toLowerCase();
  if (!mail) return rep(401, { error: "Connexion formateur requise." });
  const { data: adm } = await db.from("admins").select("email").ilike("email", mail.replace(/[\\%_]/g, (c) => "\\" + c)).maybeSingle();
  if (!adm) return rep(403, { error: "Réservé au formateur." });

  let body: { atelier_id?: string; groupe_id?: string } = {};
  try { body = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const { data: a } = await db.from("ateliers").select("*").eq("id", body.atelier_id ?? "").maybeSingle();
  if (!a) return rep(404, { error: "Atelier introuvable." });
  const { data: g } = await db.from("groupes").select("id, nom").eq("id", body.groupe_id ?? "").maybeSingle();
  if (!g) return rep(404, { error: "Groupe introuvable." });
  const { data: ag } = await db.from("atelier_groupe").select("texte, photos").eq("atelier_id", a.id).eq("groupe_id", g.id).maybeSingle();
  const { data: rs } = await db.from("atelier_reponses").select("reponses").eq("atelier_id", a.id).eq("groupe_id", g.id).maybeSingle();
  const questions: string[] = Array.isArray(a.questions) ? a.questions : [];
  const reps: string[] = Array.isArray(rs?.reponses) ? rs!.reponses : [];
  const fichiers: { path: string; type?: string }[] = (Array.isArray(ag?.photos) ? ag!.photos : []).slice(0, MAX_FICHIERS);
  if (!fichiers.length && !reps.some((x) => (x || "").trim())) return rep(400, { error: "Aucune copie ni réponse pour ce groupe : photographiez ou téléversez d'abord sa copie." });

  // deno-lint-ignore no-explicit-any
  const contenu: any[] = [];
  for (const [i, f] of fichiers.entries()) {
    const { data: blob, error } = await db.storage.from("copies").download(f.path);
    if (error || !blob) return rep(500, { error: `Copie ${i + 1} introuvable dans le stockage : retirez-la puis renvoyez-la.` });
    const data = encodeBase64(new Uint8Array(await blob.arrayBuffer()));
    const pdf = (f.type || blob.type) === "application/pdf" || f.path.endsWith(".pdf");
    contenu.push({ type: "text", text: `Copie ${i + 1} sur ${fichiers.length} :` });
    contenu.push(pdf
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
      : { type: "image", source: { type: "base64", media_type: blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg", data } });
  }
  contenu.push({ type: "text", text: `Atelier du jour ${a.jour} : « ${a.titre} »
Groupe : ${g.nom}
${a.consigne ? `Consigne donnée aux participants :\n${a.consigne}\n` : ""}${ag?.texte ? `Texte de l'exercice remis à ce groupe :\n<exercice>\n${ag.texte}\n</exercice>\n` : ""}
Questions :
${questions.map((q, k) => `${k + 1}. ${q}`).join("\n")}

Réponses saisies sur le site par le groupe :
${reps.some((x) => (x || "").trim()) ? questions.map((q, k) => `Question ${k + 1} : ${(reps[k] || "").trim() || "(pas de réponse)"}`).join("\n") : "(aucune : la réponse est sur la ou les copies photographiées ci-dessus)"}

${fichiers.length ? `Les ${fichiers.length} copie(s) photographiée(s) ci-dessus contiennent la réponse écrite du groupe.` : ""}
Rédige le retour au groupe.` });

  const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
  const client = new Anthropic({ apiKey: cle, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });
  try {
    // deno-lint-ignore no-explicit-any
    const r: any = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 8000,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEME,
      messages: [{ role: "user", content: contenu }],
    // deno-lint-ignore no-explicit-any
    } as any);
    if (r.stop_reason === "refusal") return rep(502, { error: "Claude a refusé d'analyser cette copie." });
    // deno-lint-ignore no-explicit-any
    const texte = (r.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    if (!texte) return rep(502, { error: "Réponse vide de Claude, réessayez." });
    const ligne = { atelier_id: a.id, groupe_id: g.id, retour: texte, retour_modele: r.model, updated_at: new Date().toISOString() };
    const { error } = await db.from("atelier_groupe").upsert(ligne, { onConflict: "atelier_id,groupe_id" });
    if (error) return rep(500, { error: "Retour rédigé mais non enregistré : " + error.message, retour: texte });
    return rep(200, ligne);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return rep(503, { error: "Clé ANTHROPIC_API_KEY refusée : vérifiez-la dans les secrets Supabase.", code: "non_configure" });
    if (e instanceof Anthropic.RateLimitError) return rep(429, { error: "Trop de demandes à Claude, réessayez dans une minute." });
    if (e instanceof Anthropic.APIError && /anthropic-workspace-id/.test(e.message)) return rep(503, { error: "Votre clé Anthropic n'est rattachée à aucun workspace : ajoutez dans Supabase le secret ANTHROPIC_WORKSPACE_ID (identifiant du workspace, visible dans console.anthropic.com > Settings > Workspaces), ou créez une clé dans un workspace.", code: "non_configure" });
    if (e instanceof Anthropic.APIError) return rep(502, { error: `Erreur Claude (${e.status ?? "?"}) : ${e.message}` });
    return rep(500, { error: "Erreur inattendue : " + (e as Error).message });
  }
});
