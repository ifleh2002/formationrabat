// Harness J4 : lance une mission de veille et fait avancer le manager et ses agents, un appel à Claude par exécution.
// Chaque exécution répond tout de suite, travaille en arrière-plan puis réveille les agents suivants : la mission continue page fermée.
// Accès : formateur (session Supabase + table admins) ou jeton interne x-harness (table harness_prive). Secrets : ANTHROPIC_API_KEY ; ANTHROPIC_WORKSPACE_ID facultatif.
// deno-lint-ignore-file no-explicit-any
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { ACCES, type Appel, type Depot, faireUnPas, LIMITES } from "./moteur.ts";

const MODELE = "claude-opus-5-6";
const DELAI = 125_000; // une exécution est coupée à 150 s
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ok = <T>(r: { data: T; error: any }): T => { if (r.error) throw new Error("Base : " + r.error.message); return r.data; };
const COLS = "id,mission_id,parent_id,num,profondeur,nom,prompts,acces,etat,resultat";

const db: Depot = {
  mission: async (id) => ok(await sb.from("harness_missions").select("*").eq("id", id).single()),
  agent: async (id) => ok(await sb.from("harness_agents").select("*").eq("id", id).single()),
  agents: async (m) => ok(await sb.from("harness_agents").select(COLS).eq("mission_id", m).order("num")) as any[],
  prendre: async (id) => ((ok(await sb.rpc("harness_prendre", { p_agent: id })) as any[]) || [])[0] || null,
  creerAgent: async (a) => {
    for (let k = 0; ; k++) {
      const d = ok(await sb.from("harness_agents").select("num").eq("mission_id", a.mission_id).order("num", { ascending: false }).limit(1)) as any[];
      const r = await sb.from("harness_agents").insert({ ...a, num: d.length ? d[0].num + 1 : 0 }).select("id,num,nom").single();
      if (!r.error) return r.data; // deux agents créés au même instant : on prend le numéro suivant
      if (r.error.code !== "23505" || k > 6) throw new Error("Base : " + r.error.message);
    }
  },
  majAgent: async (id, champs, siPas) => {
    let q = sb.from("harness_agents").update(champs).eq("id", id);
    if (siPas !== undefined) q = q.eq("pas", siPas).eq("etat", "en_cours");
    return ((ok(await q.select("id")) as any[]) || []).length > 0;
  },
  relancerAgent: async (id, champs) => ((ok(await sb.from("harness_agents").update(champs).eq("id", id).eq("etat", "fini").select("id")) as any[]) || []).length > 0,
  majMission: async (id, champs) => { ok(await sb.from("harness_missions").update(champs).eq("id", id).eq("etat", "en_cours")); },
  journal: async (mission_id, agent_id, type, texte) => { ok(await sb.from("harness_journal").insert({ mission_id, agent_id, type, texte })); },
  signaux: async (m) => ok(await sb.from("harness_signaux").select("*").eq("mission_id", m).order("num")) as any[],
  ajouterSignal: async (s) => {
    for (let k = 0; ; k++) {
      const l = ok(await sb.from("harness_signaux").select("num,url,titre").eq("mission_id", s.mission_id).order("num", { ascending: false })) as any[];
      const d = l.find((x) => x.url === s.url); if (d) return { doublon: d.num };
      const num = l.length ? l[0].num + 1 : 1;
      const r = await sb.from("harness_signaux").insert({ ...s, num });
      if (!r.error) return { num };
      if (r.error.code !== "23505" || k > 6) throw new Error("Base : " + r.error.message);
    }
  },
  classerSignal: async (m, num, champs) => ((ok(await sb.from("harness_signaux").update(champs).eq("mission_id", m).eq("num", num).select("id")) as any[]) || []).length > 0,
  sources: async (mission_id, l) => {
    const u = new Map<string, any>(); for (const s of l) if (!u.has(s.url) || s.lu) u.set(s.url, { ...s, mission_id });
    const lus = [...u.values()].filter((s) => s.lu), vus = [...u.values()].filter((s) => !s.lu);
    if (vus.length) ok(await sb.from("harness_sources").upsert(vus, { onConflict: "mission_id,url", ignoreDuplicates: true }));
    if (lus.length) ok(await sb.from("harness_sources").upsert(lus, { onConflict: "mission_id,url" }));
  },
  urls: async (m) => (ok(await sb.from("harness_sources").select("url").eq("mission_id", m).limit(1000)) as any[]).map((x) => x.url),
  compter: async (m, u) => { ok(await sb.rpc("harness_compter", { p_mission: m, p_entree: u.entree, p_cache: u.cache, p_sortie: u.sortie, p_recherches: u.recherches })); },
};

const appel: Appel = async (p, vu) => {
  const ws = Deno.env.get("ANTHROPIC_WORKSPACE_ID")?.trim();
  const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), maxRetries: 0, defaultHeaders: ws ? { "anthropic-workspace-id": ws } : undefined });
  const params: any = {
    model: MODELE, max_tokens: 16000, output_config: { effort: p.effort }, cache_control: { type: "ephemeral" },
    betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18", "thinking-binding-controls-2026-08-01"], fallbacks: "default",
    thinking: { type: "adaptive", display: "updates", block_binding: { prefix_mismatch_behavior: "drop_block" } }, // une mise à jour du site ne casse pas une mission en cours ; les phrases du manager entre deux appels, pour la salle
    system: p.systeme, messages: p.messages, tools: p.outils, ...(p.sansOutil ? { tool_choice: { type: "none" } } : {}),
  };
  const ctl = new AbortController(); const h = setTimeout(() => ctl.abort(), DELAI);
  try {
    const flux = client.beta.messages.stream(params, { signal: ctl.signal });
    flux.on("contentBlock", (b: any) => { try { vu(b); } catch { /* l'affichage ne bloque jamais le travail */ } });
    return await flux.finalMessage();
  } catch (e: any) {
    if (e instanceof Anthropic.APIUserAbortError) throw new Error("Claude a dépassé 2 minutes sur cette étape.");
    if (e instanceof Anthropic.RateLimitError) throw Object.assign(new Error("Claude est très demandé."), { attente: Number(e.headers?.get?.("retry-after")) || 20 });
    if (e instanceof Anthropic.APIError && e.status && e.status >= 400 && e.status < 500) {
      const msg = String((e as any).error?.error?.message || e.message);
      if (/credit balance/i.test(msg)) throw Object.assign(new Error("Le crédit Claude est épuisé. Rechargez-le sur platform.claude.com (Facturation), puis cliquez « Reprendre »."), { credit: true });
      const conf: string[] = p.outils.flatMap((o: any) => o.allowed_domains || []);
      const domaines = /domain|user agent/i.test(msg) ? conf.filter((d) => msg.includes(d)) : [];
      throw Object.assign(new Error(`Claude a refusé la demande (${e.status}) : ${msg}`), domaines.length ? { domaines } : { definitif: true });
    }
    throw e;
  } finally { clearTimeout(h); }
};

let JETON = "";
const jeton = async () => JETON ||= (ok(await sb.from("harness_prive").select("valeur").eq("cle", "jeton").single()) as any).valeur;
async function moi(corps: unknown) {
  const r = await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/harness", { method: "POST", headers: { "Content-Type": "application/json", "x-harness": await jeton() }, body: JSON.stringify(corps) });
  await r.body?.cancel();
}
// Lance tous les agents prêts ; attend un peu si le seul travail restant est un nouvel essai proche.
async function suite(mission: string, reste = 2): Promise<void> {
  const ids = (ok(await sb.rpc("harness_reveiller", { p_mission: mission })) as any[]) || [];
  const m = await db.mission(mission);
  if (m.etat !== "en_cours") {
    if (m.etat !== "echec") ok(await sb.from("harness_agents").update({ messages: null, attente: null }).eq("mission_id", mission)); // conversations inutiles une fois la mission finie
    ok(await sb.from("harness_agents").update({ etat: "arrete", activite: "Arrêté" }).eq("mission_id", mission).in("etat", ["pret", "attend"]));
    return;
  }
  const chef = (await db.agents(mission)).find((a) => a.profondeur === 0);
  if (chef?.etat === "echec") return void await db.majMission(mission, { etat: "echec", erreur: chef.resultat || "Le manager s'est arrêté.", fini_at: new Date().toISOString() });
  await Promise.all(ids.map((x) => moi({ action: "pas", agent: typeof x === "string" ? x : x.harness_reveiller })));
  if (ids.length || !reste) return;
  const p = ok(await sb.from("harness_agents").select("pret_apres").eq("mission_id", mission).eq("etat", "pret").order("pret_apres").limit(1)) as any[];
  if (!p.length) return;
  const s = new Date(p[0].pret_apres).getTime() - Date.now();
  if (s < 20_000) { await new Promise((r) => setTimeout(r, Math.max(500, s + 300))); return suite(mission, reste - 1); }
}
const fond = (p: Promise<unknown>) => (globalThis as any).EdgeRuntime.waitUntil(p.catch((e) => console.error("harness", e)));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  let b: any = {}; try { b = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  try {
    const interne = !!req.headers.get("x-harness") && req.headers.get("x-harness") === await jeton();
    if (!interne) {
      const { data: u } = await sb.auth.getUser((req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""));
      const mail = u?.user?.email?.toLowerCase(); if (!mail) return rep(401, { error: "Connexion formateur requise." });
      const { data: adm } = await sb.from("admins").select("email").ilike("email", mail.replace(/[\\%_]/g, (c) => "\\" + c)).maybeSingle();
      if (!adm) return rep(403, { error: "Réservé au formateur." });
    }
    if (b.action === "pas" && interne) { fond(faireUnPas(String(b.agent), db, appel).then((m) => m ? suite(m) : undefined)); return rep(202, { ok: true }); }
    if (b.action === "veiller") { fond(suite(String(b.mission), 0)); return rep(202, { ok: true }); }
    if (b.action === "lancer") {
      if (!Deno.env.get("ANTHROPIC_API_KEY")) return rep(503, { error: "Clé ANTHROPIC_API_KEY absente dans Supabase." });
      const sujet = String(b.sujet || "").trim().slice(0, 300); if (!sujet) return rep(400, { error: "Écrivez le sujet de la veille." });
      const acces = Object.keys(ACCES).filter((k) => (b.acces || []).includes(k));
      const dossier = String(b.dossier || "").trim().slice(0, 40000);
      if (!acces.length && !dossier) return rep(400, { error: "Donnez au moins un accès, ou collez un dossier." });
      const deja = ok(await sb.from("harness_missions").select("id").eq("etat", "en_cours").limit(1)) as any[];
      if (deja.length) return rep(409, { error: "Une mission est déjà en cours : attendez la note ou arrêtez-la." });
      const tous = ok(await sb.from("harness_prompts").select("slug,ordre,jour,nom,quand,texte,toujours").order("ordre")) as any[];
      const prompts = tous.filter((p) => p.toujours || (b.prompts || []).includes(p.slug));
      const m = ok(await sb.from("harness_missions").insert({ sujet, zone: String(b.zone || "Maroc").slice(0, 200), periode: String(b.periode || "30 derniers jours").slice(0, 100), demande: String(b.demande || "").trim().slice(0, 3000), dossier, acces, prompts }).select("id").single()) as any;
      const chef = await db.creerAgent({ mission_id: m.id, parent_id: null, profondeur: 0, nom: "Manager", role: "Dirige la mission", prompts: [], acces, pas_max: LIMITES.pasManager, activite: "Lit la mission" });
      await db.journal(m.id, chef.id, "mission", `Reçoit la mission : ${sujet}`);
      fond(suite(m.id)); return rep(200, { mission: m.id });
    }
    const id = String(b.mission || "");
    if (b.action === "arreter") {
      await db.majMission(id, { etat: "arretee", fini_at: new Date().toISOString() }); fond(suite(id, 0)); return rep(200, { ok: true });
    }
    if (b.action === "reprendre") {
      const m = await db.mission(id); if (m.etat !== "echec") return rep(409, { error: "Cette mission n'est pas en échec." });
      // Tous repassent en attente : harness_reveiller relance aussitôt ceux dont les agents attendus ont fini.
      ok(await sb.from("harness_agents").update({ etat: "attend", essais: 0, resultat: "", fini_at: null, activite: "Reprend le travail" }).eq("mission_id", id).in("etat", ["echec", "arrete"]));
      ok(await sb.from("harness_missions").update({ etat: "en_cours", erreur: "", fini_at: null }).eq("id", id).eq("etat", "echec")); fond(suite(id)); return rep(200, { ok: true });
    }
    if (b.action === "valider") {
      const champs: any = { valide: !!b.valide, valide_at: b.valide ? new Date().toISOString() : null };
      if (typeof b.note === "string" && b.note.trim()) champs.note = b.note.slice(0, 40000);
      ok(await sb.from("harness_missions").update(champs).eq("id", id).eq("etat", "livree")); return rep(200, { ok: true });
    }
    if (b.action === "supprimer") { ok(await sb.from("harness_missions").delete().eq("id", id).neq("etat", "en_cours")); return rep(200, { ok: true }); }
    return rep(400, { error: "Action inconnue." });
  } catch (e) { console.error(e); return rep(500, { error: (e as Error).message }); }
});
