// Assistant PHI (J2) : le rapporteur choisit une compétence publiée par le formateur, colle ou photographie un signal,
// et Claude applique la compétence (plus les « Règles communes », toujours ajoutées). Les membres du groupe lisent les échanges.
// Inscrits : authentifiés par leur code (actions etat, demander, envoyer, telecharger).
// Formateur : session Supabase + table admins (action mettre_au_propre : Claude met une fiche papier au propre en Markdown).
// Quota : 10 demandes par groupe et par jour (+ bonus accordé par le formateur). Aucun nom de participant n'est envoyé à Claude.
// Secrets : ANTHROPIC_API_KEY ; ANTHROPIC_WORKSPACE_ID facultatif.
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

const QUOTA = 10;
const MAX_FICHIERS = 4;
const MAX_OCTETS = 6 * 1024 * 1024;
const DEBUT = Date.UTC(2026, 11, 21); // J1 = 21 décembre 2026

const SYSTEME = `Tu es l'« Assistant PHI », utilisé pendant la formation « Intelligence en santé publique avec application de l'IA » (surveillance épidémiologique, ministère de la Santé du Maroc, DELM / CNOUSP, avec l'OMS).
Le rapporteur d'un groupe te confie un signal ou un texte (collé, ou en photo / PDF). Tu appliques EXACTEMENT la compétence ci-dessous, rédigée par les participants, ainsi que les règles communes.
Si une image ou un PDF est joint, lis-le ; s'il est illisible en partie, dis-le au lieu de deviner.
Réponds en français (ou dans la langue demandée par la compétence), sans préambule, au format demandé par la compétence. Si une information manque, écris « non précisé ». N'invente rien. Ne cite aucun nom de patient.
Si le rapporteur te pose ensuite une question ou demande une modification, réponds-y en gardant la compétence.`;

const SYSTEME_PROPRE = `Tu aides le formateur d'une formation de santé publique (surveillance épidémiologique, Maroc, avec l'OMS). Un groupe de participants a rempli une fiche papier « Notre compétence » selon la méthode R-T-C-C-I (Rôle, Tâche, Contexte, Contraintes, Itération). Tu reçois la saisie et/ou la photo de la fiche.
Mets-la au propre en Markdown, en gardant les idées et les mots du groupe : ne rajoute pas de règle qu'ils n'ont pas écrite, corrige seulement l'orthographe et la clarté. Si une partie est illisible, écris « [illisible] ».
Format exact (rien avant, rien après) :
# Compétence : {nom de la compétence}

## Rôle
...

## Tâche
...

## Contexte
...

## Contraintes
Format : ... (le format de sortie demandé par le groupe)
- ... (une règle par ligne)

## Itération
... (ce que le groupe change après le test ; sinon « Version 1 »)`;

// deno-lint-ignore no-explicit-any
function erreurClaude(e: any) {
  if (e instanceof Anthropic.AuthenticationError) return rep(503, { error: "Clé Claude refusée : voyez le formateur." });
  if (e instanceof Anthropic.RateLimitError) return rep(429, { error: "Claude est très demandé, réessayez dans une minute." });
  if (e instanceof Anthropic.APIError) return rep(502, { error: `Claude est indisponible pour le moment (${e.status ?? "?"}).` });
  return rep(500, { error: "Erreur inattendue : " + (e as Error).message });
}

function aujourdhui() {
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const [y, m, d] = iso.split("-").map(Number);
  const jour = Math.min(4, Math.max(1, Math.round((Date.UTC(y, m - 1, d) - DEBUT) / 86400000) + 1));
  return { iso, jour };
}

function claude() {
  const cle = Deno.env.get("ANTHROPIC_API_KEY");
  if (!cle) return null;
  const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
  return new Anthropic({ apiKey: cle, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });
}

// deno-lint-ignore no-explicit-any
async function appeler(client: Anthropic, system: string, messages: any[], effort: string) {
  // deno-lint-ignore no-explicit-any
  const r: any = await client.beta.messages.create({
    model: "claude-opus-5-5", max_tokens: 6000, output_config: { effort },
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    system, messages,
  // deno-lint-ignore no-explicit-any
  } as any);
  if (r.stop_reason === "refusal") throw new Error("refus");
  // deno-lint-ignore no-explicit-any
  return (r.content as any[]).filter((x) => x.type === "text").map((x) => x.text).join("\n").trim();
}

// deno-lint-ignore no-explicit-any
function piece(type: string, data: string): any {
  return type === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
    : { type: "image", source: { type: "base64", media_type: "image/jpeg", data } };
}

const ENTETE = `---
name: assistant-phi
description: Assistant de veille en santé publique. À utiliser pour remplir une fiche signal, extraire un tableau à partir d'articles, classer et prioriser des signaux, traduire une source (arabe, darija, anglais, espagnol) ou vérifier une réponse de l'IA.
---

# Assistant PHI

Écrit par les six groupes de la formation PHI et IA, Rabat, décembre 2026.

Tu es l'assistant d'une cellule de veille. Choisis la compétence qui correspond à la demande. Si tu hésites, demande laquelle utiliser. Applique toujours les règles communes.
`;
// Un titre « # X » devient « ## X », « ## Rôle » devient « ### Rôle » (la compétence se range sous le titre du fichier).
const descendre = (md: string) => md.trim().replace(/^(#{1,5})\s/gm, "#$1 ");

// deno-lint-ignore no-explicit-any
function assembler(comps: any[]) {
  const pub = comps.filter((c) => c.publie && c.md.trim());
  const ordre = [...pub.filter((c) => c.slug === "regles"), ...pub.filter((c) => c.slug !== "regles").sort((a, b) => a.ordre - b.ordre)];
  return ENTETE + ordre.map((c) => "\n" + descendre(c.md) + "\n").join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const action = String(b.action || "");

  // ------------------------------------------------------------ formateur
  if (["mettre_au_propre", "tester", "generer_skill"].includes(action)) {
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await db.auth.getUser(jwt);
    const mail = u?.user?.email?.toLowerCase();
    if (!mail) return rep(401, { error: "Connexion formateur requise." });
    const { data: adm } = await db.from("admins").select("email").ilike("email", mail.replace(/[\\%_]/g, (c) => "\\" + c)).maybeSingle();
    if (!adm) return rep(403, { error: "Réservé au formateur." });
  }
  // Atelier final (projeté par le formateur) : applique un prompt modifiable à un signal, sans quota.
  if (action === "tester") {
    const prompt = String(b.prompt || "").slice(0, 20000).trim();
    const signal = String(b.signal || "").slice(0, 20000).trim();
    const regles = String(b.regles || "").slice(0, 20000).trim();
    if (!prompt || !signal) return rep(400, { error: "Il faut un prompt et un signal." });
    const client = claude();
    if (!client) return rep(503, { error: "Clé ANTHROPIC_API_KEY absente dans Supabase." });
    const system = `${SYSTEME}\n\n<competence>\n${prompt}\n</competence>${regles ? `\n\n<regles_communes>\n${regles}\n</regles_communes>` : ""}`;
    try {
      const sortie = await appeler(client, system, [{ role: "user", content: signal }], "low");
      return rep(200, { sortie });
    } catch (e) {
      if ((e as Error).message === "refus") return rep(502, { error: "Claude n'a pas pu traiter ce signal." });
      return erreurClaude(e);
    }
  }
  // PHI Skill : Claude réunit les prompts validés en un seul fichier SKILL.md.
  if (action === "generer_skill") {
    const { data: cs } = await db.from("competences").select("slug, nom, ordre, af_prompt, af_valide").order("ordre");
    const ok = (cs || []).filter((c) => c.af_valide && c.af_prompt.trim());
    if (!ok.length) return rep(400, { error: "Aucune compétence validée." });
    const client = claude();
    if (!client) return rep(503, { error: "Clé ANTHROPIC_API_KEY absente dans Supabase." });
    const ordre = [...ok.filter((c) => c.slug === "regles"), ...ok.filter((c) => c.slug !== "regles")];
    const consigne = `Voici les compétences validées par les participants d'une formation de veille en santé publique (Maroc). Rédige un fichier SKILL.md unique qui les réunit, utilisable dans Claude, ChatGPT ou Gemini.
Format exact, rien avant ni après :
---
name: assistant-phi
description: (une phrase : quand utiliser ce skill, en citant les tâches couvertes)
---

# Assistant PHI

(2 à 3 lignes : rôle général, choisir la compétence adaptée à la demande, demander laquelle si on hésite, toujours appliquer les règles communes)

Puis une section « ## Compétence : {nom} » par compétence, dans l'ordre donné (règles communes d'abord), avec ses sous-titres ### Rôle, ### Tâche, ### Contexte, ### Contraintes, ### Itération.
Garde le contenu et les règles des participants : ne rajoute aucune règle, corrige seulement la forme et les répétitions.

${ordre.map((c) => `<competence nom="${c.nom}">\n${c.af_prompt}\n</competence>`).join("\n\n")}`;
    try {
      const md = await appeler(client, "Tu mets en forme des documents en Markdown, en français, sans rien inventer.", [{ role: "user", content: consigne }], "low");
      if (!md) return rep(502, { error: "Réponse vide de Claude, réessayez." });
      return rep(200, { md, n: ok.length });
    } catch (e) {
      if ((e as Error).message === "refus") return rep(502, { error: "Claude n'a pas pu générer le skill." });
      return erreurClaude(e);
    }
  }
  if (action === "mettre_au_propre") {
    const { data: c } = await db.from("competences").select("*").eq("slug", String(b.slug || "")).maybeSingle();
    if (!c) return rep(404, { error: "Compétence introuvable." });
    const photos: { path: string; type?: string }[] = Array.isArray(c.photos) ? c.photos : [];
    if (!c.saisie.trim() && !photos.length) return rep(400, { error: "Saisissez la fiche ou ajoutez sa photo d'abord." });
    const client = claude();
    if (!client) return rep(503, { error: "Clé ANTHROPIC_API_KEY absente dans Supabase." });
    // deno-lint-ignore no-explicit-any
    const contenu: any[] = [];
    for (const f of photos.slice(0, MAX_FICHIERS)) {
      const { data: blob } = await db.storage.from("copies").download(f.path);
      if (blob) contenu.push(piece(f.type || blob.type, encodeBase64(new Uint8Array(await blob.arrayBuffer()))));
    }
    contenu.push({ type: "text", text: `Compétence : « ${c.nom} » (groupe ${c.groupe}), version ${c.version}.\n${c.version > 1 && c.md_v1 ? `Version 1 déjà publiée :\n<v1>\n${c.md_v1}\n</v1>\nLa fiche ci-dessous indique ce que le groupe change : produis la version 2 complète.\n` : ""}${c.saisie.trim() ? `Saisie de la fiche :\n<fiche>\n${c.saisie}\n</fiche>` : "(voir la photo de la fiche)"}` });
    try {
      const md = await appeler(client, SYSTEME_PROPRE, [{ role: "user", content: contenu }], "low");
      if (!md) return rep(502, { error: "Réponse vide de Claude, réessayez." });
      await db.from("competences").update({ md, updated_at: new Date().toISOString() }).eq("slug", c.slug);
      return rep(200, { md });
    } catch (e) {
      if ((e as Error).message === "refus") return rep(502, { error: "Claude n'a pas pu traiter cette fiche." });
      return erreurClaude(e);
    }
  }

  // ------------------------------------------------------------ inscrits
  const code = String(b.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return rep(401, { error: "Code participant inconnu." });
  const { data: p } = await db.from("participants").select("id, groupe_id").eq("code", code).maybeSingle();
  if (!p) return rep(401, { error: "Code participant inconnu." });
  const { data: comps } = await db.from("competences").select("slug, nom, groupe, ordre, md, version, publie").order("ordre");
  const toutes = comps || [];

  if (action === "telecharger") {
    const { data: s } = await db.from("settings").select("value").eq("key", "assistant_md_ouvert").maybeSingle();
    if (![true, "true"].includes(s?.value)) return rep(403, { error: "Le téléchargement n'est pas encore ouvert par le formateur." });
    return rep(200, { md: assembler(toutes), nom: "Assistant-PHI.md" });
  }

  if (!p.groupe_id) return rep(403, { error: "Vous n'êtes dans aucun groupe : voyez le formateur." });
  const { iso, jour } = aujourdhui();
  const { data: ra } = await db.from("rapporteurs").select("participant_id").eq("groupe_id", p.groupe_id).eq("jour", jour).maybeSingle();
  const estRapporteur = !!ra && ra.participant_id === p.id;
  const { data: q } = await db.from("assistant_quota").select("utilises, bonus").eq("groupe_id", p.groupe_id).eq("jour", iso).maybeSingle();
  const limite = QUOTA + (q?.bonus || 0);
  const restant = Math.max(0, limite - (q?.utilises || 0));

  if (action === "etat") {
    const { data: s } = await db.from("settings").select("value").eq("key", "assistant_md_ouvert").maybeSingle();
    const { data: g } = await db.from("groupes").select("nom, ordre").eq("id", p.groupe_id).maybeSingle();
    const { data: ech } = await db.from("assistant_echanges").select("id, competence, titre, messages, envoye, created_at, updated_at")
      .eq("groupe_id", p.groupe_id).order("created_at", { ascending: false }).limit(40);
    let signaux: unknown[] = [];
    if (estRapporteur && g?.ordre) {
      const { data: sg } = await db.from("assistant_signaux").select("id, etape, competence, titre, texte").eq("groupe", g.ordre).order("id");
      signaux = sg || [];
    }
    return rep(200, {
      jour, groupe: g?.nom || "", rapporteur: estRapporteur, restant, limite,
      competences: toutes.filter((c) => c.publie && c.md.trim() && c.slug !== "regles").map((c) => ({ slug: c.slug, nom: c.nom, version: c.version })),
      regles: toutes.some((c) => c.slug === "regles" && c.publie && c.md.trim()),
      echanges: ech || [], signaux, md_ouvert: [true, "true"].includes(s?.value),
    });
  }

  if (!estRapporteur) return rep(403, { error: "Seul le rapporteur du jour de votre groupe peut utiliser l'Assistant." });

  if (action === "envoyer") {
    const { data: e } = await db.from("assistant_echanges").update({ envoye: true, envoye_at: new Date().toISOString() })
      .eq("id", String(b.echange_id || "")).eq("groupe_id", p.groupe_id).select("id").maybeSingle();
    if (!e) return rep(404, { error: "Échange introuvable." });
    return rep(200, { ok: true });
  }

  if (action === "demander") {
    const texte = String(b.texte || "").slice(0, 20000).trim();
    // deno-lint-ignore no-explicit-any
    const fichiers: any[] = (Array.isArray(b.fichiers) ? b.fichiers : []).slice(0, MAX_FICHIERS);
    if (!texte && !fichiers.length) return rep(400, { error: "Collez un signal, ou joignez une photo ou un fichier." });
    for (const f of fichiers) {
      const n = Math.floor(String(f?.donnees || "").length * 3 / 4);
      if (!n || n > MAX_OCTETS) return rep(400, { error: "Fichier vide ou trop lourd (6 Mo au plus)." });
    }
    // deno-lint-ignore no-explicit-any
    let ech: any = null;
    if (b.echange_id) {
      const { data } = await db.from("assistant_echanges").select("*").eq("id", String(b.echange_id)).eq("groupe_id", p.groupe_id).maybeSingle();
      if (!data) return rep(404, { error: "Échange introuvable." });
      ech = data;
    }
    const slug = ech ? ech.competence : String(b.competence || "");
    const comp = toutes.find((c) => c.slug === slug && c.publie && c.md.trim());
    if (!comp) return rep(400, { error: "Choisissez une compétence publiée par le formateur." });
    if (restant <= 0) return rep(429, { error: `Les ${limite} demandes du jour de votre groupe sont utilisées : demandez au formateur d'en ajouter.` });
    const client = claude();
    if (!client) return rep(503, { error: "L'Assistant n'est pas encore activé : voyez le formateur." });

    // Réserve la demande avant l'appel (rendue en cas d'échec).
    await db.from("assistant_quota").upsert({ groupe_id: p.groupe_id, jour: iso, utilises: (q?.utilises || 0) + 1, bonus: q?.bonus || 0 }, { onConflict: "groupe_id,jour" });
    const rendre = async () => {
      const { data } = await db.from("assistant_quota").select("utilises").eq("groupe_id", p.groupe_id).eq("jour", iso).maybeSingle();
      await db.from("assistant_quota").update({ utilises: Math.max(0, (data?.utilises || 1) - 1) }).eq("groupe_id", p.groupe_id).eq("jour", iso);
    };

    const regles = toutes.find((c) => c.slug === "regles" && c.publie && c.md.trim());
    const system = `${SYSTEME}\n\n<competence nom="${comp.nom}">\n${comp.md}\n</competence>${regles ? `\n\n<regles_communes>\n${regles.md}\n</regles_communes>` : ""}`;
    const histo = (ech?.messages || []) as { role: string; texte: string; fichiers?: number }[];
    // deno-lint-ignore no-explicit-any
    const messages: any[] = histo.slice(-12).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.texte + (m.fichiers ? `\n[${m.fichiers} pièce(s) jointe(s) lors de ce message]` : "") || "(pièce jointe)" }));
    // deno-lint-ignore no-explicit-any
    const contenu: any[] = fichiers.map((f) => piece(f.type === "application/pdf" ? "application/pdf" : "image/jpeg", String(f.donnees)));
    contenu.push({ type: "text", text: texte || "Applique la compétence au signal joint." });
    messages.push({ role: "user", content: contenu });
    try {
      const sortie = await appeler(client, system, messages, "low");
      if (!sortie) { await rendre(); return rep(502, { error: "Réponse vide de Claude, réessayez." }); }
      const maintenant = new Date().toISOString();
      const nouveaux = [...histo, { role: "user", texte, fichiers: fichiers.length || undefined, at: maintenant }, { role: "assistant", texte: sortie, at: maintenant }];
      let id = ech?.id;
      if (ech) await db.from("assistant_echanges").update({ messages: nouveaux, updated_at: maintenant }).eq("id", ech.id);
      else {
        const titre = (texte || "Signal en pièce jointe").replace(/\s+/g, " ").slice(0, 80);
        const { data: n } = await db.from("assistant_echanges").insert({ groupe_id: p.groupe_id, participant_id: p.id, competence: comp.slug, titre, messages: nouveaux }).select("id").single();
        id = n?.id;
      }
      return rep(200, { echange_id: id, sortie, restant: restant - 1 });
    } catch (e) {
      await rendre();
      if ((e as Error).message === "refus") return rep(502, { error: "Claude n'a pas pu traiter ce signal." });
      return erreurClaude(e);
    }
  }
  return rep(400, { error: "Action inconnue." });
});
