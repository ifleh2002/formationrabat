// Rapport de fin d'atelier rédigé par Claude à partir des réponses des groupes (ou des participants).
// Secret requis : ANTHROPIC_API_KEY (Supabase > Edge Functions > Secrets) ; ANTHROPIC_WORKSPACE_ID facultatif (clé non rattachée à un workspace). Requête : { atelier_id } avec la session du formateur.
// Aucune donnée nominative n'est envoyée : les groupes gardent leur nom, les participants deviennent « Participant 1, 2… ».
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SYSTEME = `Tu assistes le formateur d'une formation de 4 jours, « Intelligence en santé publique avec application de l'IA », destinée aux cadres de la surveillance épidémiologique du ministère de la Santé du Maroc (DELM, CNOUSP), avec l'OMS. Les participants travaillent en ateliers, souvent par groupes de 6 ; un rapporteur saisit les réponses de son groupe.
Ta tâche : lire les réponses d'un atelier et rédiger, en français, le rapport de fin d'atelier que le formateur présentera en restitution plénière.
Le rapport interprète les réponses, il ne se contente pas de les recopier :
- ce que les réponses montrent de la compréhension des participants, les points forts et les bonnes idées à valoriser (en citant le groupe ou le participant concerné) ;
- les convergences et les divergences entre groupes ;
- les erreurs, confusions ou oublis, en particulier sur la vérification des sorties de l'IA, la protection des données personnelles (loi 09-08), le RSI et la rigueur épidémiologique, avec la correction attendue ;
- pour chaque question, une synthèse courte des réponses ;
- 3 à 5 messages clés à retenir et les points que le formateur devrait reprendre en plénière.
Sois factuel : n'invente aucune réponse, signale une réponse vide ou hors sujet. Si les réponses sont trop peu nombreuses pour conclure, dis-le.
Format : Markdown simple (titres ##, listes à puces, gras), 600 à 1 000 mots, ton professionnel et bienveillant.`;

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

  let body: { atelier_id?: string } = {};
  try { body = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const { data: a } = await db.from("ateliers").select("*").eq("id", body.atelier_id ?? "").maybeSingle();
  if (!a) return rep(404, { error: "Atelier introuvable." });
  const questions: string[] = Array.isArray(a.questions) ? a.questions : [];
  const { data: lignes } = await db.from("atelier_reponses").select("groupe_id, participant_id, reponses, updated_at").eq("atelier_id", a.id).order("updated_at");
  const { data: groupes } = await db.from("groupes").select("id, nom, ordre").order("ordre");
  const nomG = new Map((groupes ?? []).map((g) => [g.id, g.nom as string]));

  const collectif = a.mode === "groupe";
  const retenues = (lignes ?? []).filter((l) => collectif ? l.groupe_id : !l.groupe_id)
    .sort((x, y) => collectif ? String(nomG.get(x.groupe_id)).localeCompare(String(nomG.get(y.groupe_id)), "fr", { numeric: true }) : 0);
  if (!retenues.length) return rep(400, { error: "Aucune réponse à analyser pour cet atelier." });

  const blocs = retenues.map((l, i) => {
    const qui = collectif ? (nomG.get(l.groupe_id) || "Groupe sans nom") : `Participant ${i + 1}`;
    const r: string[] = Array.isArray(l.reponses) ? l.reponses : [];
    return `### ${qui}\n` + questions.map((q, k) => `Question ${k + 1} : ${(r[k] || "").trim() || "(pas de réponse)"}`).join("\n");
  }).join("\n\n");
  const demande = `Atelier du jour ${a.jour} : « ${a.titre} »
Mode de réponse : ${collectif ? "collective (une réponse par groupe, saisie par le rapporteur)" : "individuelle (une réponse par participant, noms masqués)"}
${a.consigne ? `Consigne donnée aux participants :\n${a.consigne}\n` : ""}
Questions :
${questions.map((q, k) => `${k + 1}. ${q}`).join("\n")}

Réponses (${retenues.length} ${collectif ? "groupe(s)" : "participant(s)"}) :
<reponses>
${blocs}
</reponses>

Rédige le rapport de fin d'atelier.`;

  // Clé d'organisation non rattachée à un workspace : l'identifiant du workspace passe dans un en-tête (secret facultatif).
  const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
  const client = new Anthropic({ apiKey: cle, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });
  try {
    // deno-lint-ignore no-explicit-any
    const r: any = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 12000,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEME,
      messages: [{ role: "user", content: demande }],
    // deno-lint-ignore no-explicit-any
    } as any);
    if (r.stop_reason === "refusal") return rep(502, { error: "Claude a refusé de rédiger ce rapport. Utilisez « Copier pour Claude.ai »." });
    // deno-lint-ignore no-explicit-any
    const texte = (r.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    if (!texte) return rep(502, { error: "Réponse vide de Claude, réessayez." });
    const ligne = { atelier_id: a.id, contenu: texte, modele: r.model, created_at: new Date().toISOString() };
    const { error } = await db.from("atelier_rapports").upsert(ligne);
    if (error) return rep(500, { error: "Rapport rédigé mais non enregistré : " + error.message, contenu: texte });
    return rep(200, ligne);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return rep(503, { error: "Clé ANTHROPIC_API_KEY refusée : vérifiez-la dans les secrets Supabase.", code: "non_configure" });
    if (e instanceof Anthropic.RateLimitError) return rep(429, { error: "Trop de demandes à Claude, réessayez dans une minute." });
    if (e instanceof Anthropic.APIError && /anthropic-workspace-id/.test(e.message)) return rep(503, { error: "Votre clé Anthropic n'est rattachée à aucun workspace : ajoutez dans Supabase le secret ANTHROPIC_WORKSPACE_ID (identifiant du workspace, visible dans console.anthropic.com > Settings > Workspaces), ou créez une clé dans un workspace.", code: "non_configure" });
    if (e instanceof Anthropic.APIError) return rep(502, { error: `Erreur Claude (${e.status ?? "?"}) : ${e.message}` });
    return rep(500, { error: "Erreur inattendue : " + (e as Error).message });
  }
});
