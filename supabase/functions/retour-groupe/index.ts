// Interprétation commune d'un atelier par Claude : lit ENSEMBLE les réponses de tous les groupes (saisies par les rapporteurs
// et/ou copies photographiées, bucket privé « copies ») et rédige 6 lignes au maximum (remarque, ajustement, conseil),
// enregistrées et publiées pour tous les groupes (atelier_groupe.retour). Le formateur peut ensuite les modifier ou les masquer.
// Secret requis : ANTHROPIC_API_KEY ; ANTHROPIC_WORKSPACE_ID facultatif. Requête : { atelier_id, tous: true } avec la session du formateur.
// Aucun nom de participant n'est envoyé.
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

const SYSTEME_TOUS = `Tu assistes le formateur d'une formation de 4 jours, « Intelligence en santé publique avec application de l'IA », destinée aux cadres de la surveillance épidémiologique du ministère de la Santé du Maroc (DELM, CNOUSP), avec l'OMS. Les participants font les exercices en groupes ; tu reçois les réponses de TOUS les groupes à un même atelier (saisies sur le site et/ou copies photographiées).
Ta tâche : les interpréter ENSEMBLE et rédiger, en français, un retour très court adressé à tous les participants (« vous »), affiché à chacun sur le site.
Format obligatoire : 6 lignes au maximum, chacune commençant par un mot-clé en gras :
**Remarque :** ce qui est réussi dans l'ensemble, en citant si utile un groupe par son nom (1 à 2 lignes) ;
**Ajustement :** l'erreur, l'oubli ou la confusion la plus fréquente et la correction attendue (1 à 2 lignes) ;
**Conseil :** un conseil concret pour la suite (1 à 2 lignes).
Repères : vérification des sorties de l'IA, protection des données personnelles et loi 09-08, RSI, rigueur épidémiologique, méthode R-T-C-C-I (Rôle, Tâche, Contexte, Contraintes, Itération).
Règles : bienveillant, précis, phrases courtes, pas de titre ni de liste ; n'invente rien ; aucun nom de personne ; si un groupe n'a pas répondu ou si une copie est illisible, ne l'invente pas.`;

// deno-lint-ignore no-explicit-any
function erreur(e: any) {
    if (e instanceof Anthropic.AuthenticationError) return rep(503, { error: "Clé ANTHROPIC_API_KEY refusée : vérifiez-la dans les secrets Supabase.", code: "non_configure" });
    if (e instanceof Anthropic.RateLimitError) return rep(429, { error: "Trop de demandes à Claude, réessayez dans une minute." });
    if (e instanceof Anthropic.APIError && /anthropic-workspace-id/.test(e.message)) return rep(503, { error: "Votre clé Anthropic n'est rattachée à aucun workspace : ajoutez dans Supabase le secret ANTHROPIC_WORKSPACE_ID (identifiant du workspace, visible dans console.anthropic.com > Settings > Workspaces), ou créez une clé dans un workspace.", code: "non_configure" });
    if (e instanceof Anthropic.APIError) return rep(502, { error: `Erreur Claude (${e.status ?? "?"}) : ${e.message}` });
    return rep(500, { error: "Erreur inattendue : " + (e as Error).message });
}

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

  let body: { atelier_id?: string; groupe_id?: string; tous?: boolean } = {};
  try { body = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const { data: a } = await db.from("ateliers").select("*").eq("id", body.atelier_id ?? "").maybeSingle();
  if (!a) return rep(404, { error: "Atelier introuvable." });
  const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
  const client = new Anthropic({ apiKey: cle, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });
  const questions: string[] = Array.isArray(a.questions) ? a.questions : [];

  // ---- Interprétation commune : les réponses de tous les groupes lues ENSEMBLE, publiée à tous les groupes.
  {
    const { data: groupes } = await db.from("groupes").select("id, nom, ordre").order("ordre");
    const { data: membres } = await db.from("participants").select("groupe_id").not("groupe_id", "is", null);
    const actifs = (groupes ?? []).filter((g) => (membres ?? []).some((m) => m.groupe_id === g.id));
    const { data: ags } = await db.from("atelier_groupe").select("groupe_id, texte, photos").eq("atelier_id", a.id);
    const { data: rss } = await db.from("atelier_reponses").select("groupe_id, reponses").eq("atelier_id", a.id).not("groupe_id", "is", null);
    // deno-lint-ignore no-explicit-any
    const contenu: any[] = []; let nbFichiers = 0; let nbRep = 0;
    for (const g of actifs) {
      const ag = (ags ?? []).find((x) => x.groupe_id === g.id);
      const reps: string[] = Array.isArray((rss ?? []).find((x) => x.groupe_id === g.id)?.reponses) ? (rss ?? []).find((x) => x.groupe_id === g.id)!.reponses : [];
      const fichiers: { path: string; type?: string }[] = (Array.isArray(ag?.photos) ? ag!.photos : []).slice(0, 4);
      const aRep = reps.some((x) => (x || "").trim());
      if (aRep || fichiers.length) nbRep++;
      contenu.push({ type: "text", text: `### ${g.nom}\n${ag?.texte ? `Exercice remis à ce groupe :\n<exercice>\n${ag.texte}\n</exercice>\n` : ""}Réponses saisies sur le site :\n${aRep ? questions.map((q, k) => `Question ${k + 1} : ${(reps[k] || "").trim() || "(pas de réponse)"}`).join("\n") : "(aucune)"}${fichiers.length ? `\nCopie(s) photographiée(s) de ${g.nom} ci-dessous :` : ""}` });
      for (const f of fichiers) {
        const { data: blob } = await db.storage.from("copies").download(f.path);
        if (!blob) continue;
        nbFichiers++;
        const data = encodeBase64(new Uint8Array(await blob.arrayBuffer()));
        const pdf = (f.type || blob.type) === "application/pdf" || f.path.endsWith(".pdf");
        contenu.push(pdf ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
          : { type: "image", source: { type: "base64", media_type: blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg", data } });
      }
    }
    if (!nbRep) return rep(400, { error: "Aucun groupe n'a encore répondu." });
    contenu.unshift({ type: "text", text: `Atelier du jour ${a.jour} : « ${a.titre} »\n${a.consigne ? `Consigne donnée aux participants :\n${a.consigne}\n` : ""}Questions :\n${questions.map((q, k) => `${k + 1}. ${q}`).join("\n")}\n\nRéponses des ${actifs.length} groupes${nbFichiers ? " (avec copies photographiées)" : ""} :` });
    contenu.push({ type: "text", text: "Rédige l'interprétation commune." });
    try {
      // deno-lint-ignore no-explicit-any
      const r: any = await client.beta.messages.create({
        model: "claude-opus-5-5", max_tokens: 4000, output_config: { effort: "medium" },
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        system: SYSTEME_TOUS, messages: [{ role: "user", content: contenu }],
      // deno-lint-ignore no-explicit-any
      } as any);
      if (r.stop_reason === "refusal") return rep(502, { error: "Claude a refusé d'interpréter ces réponses." });
      // deno-lint-ignore no-explicit-any
      const texte = (r.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (!texte) return rep(502, { error: "Réponse vide de Claude, réessayez." });
      const t = new Date().toISOString();
      const lignes = actifs.map((g) => ({ atelier_id: a.id, groupe_id: g.id, retour: texte, retour_publie: true, retour_modele: r.model, updated_at: t }));
      const { error } = await db.from("atelier_groupe").upsert(lignes, { onConflict: "atelier_id,groupe_id" });
      if (error) return rep(500, { error: "Interprétation rédigée mais non enregistrée : " + error.message, retour: texte });
      return rep(200, { retour: texte, groupes: actifs.length });
    } catch (e) { return erreur(e); }
  }
  return rep(400, { error: "Requête invalide : l'interprétation porte sur tous les groupes de l'atelier." });
});
