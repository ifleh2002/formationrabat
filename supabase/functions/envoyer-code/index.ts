// Envoi du code personnel par e-mail (SMTP Gmail, port 465).
// Secrets à définir dans Supabase (Edge Functions > Secrets) : GMAIL_USER, GMAIL_APP_PASSWORD.
// Deux usages :
//   { participant_id }  : le formateur connecté (table admins) envoie le code à un inscrit ;
//   { email }           : un participant qui a oublié son code le reçoit à l'adresse de son inscription.
import nodemailer from "npm:nodemailer@6.9.16";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SITE = "https://formationrabat.vercel.app/";
const DELAI_MIN = 2; // minutes entre deux envois au même participant

function message(p: { prenom: string; code: string }) {
  const prenom = (p.prenom || "").trim().replace(/^./, (c) => c.toUpperCase());
  const texte = `Bonjour ${prenom},

Voici votre code personnel pour la formation « Intelligence en santé publique avec application de l'IA » (Rabat, 21-24 décembre 2026) :

    ${p.code}

Il vous sert pour le diagnostic et les quiz, sur ${SITE}

Bonne formation,
IFLEH Driss, formateur senior`;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1b2430;line-height:1.5">
<p>Bonjour ${esc(prenom)},</p>
<p>Voici votre code personnel pour la formation « Intelligence en santé publique avec application de l'IA » (Rabat, 21-24 décembre 2026) :</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:4px;color:#004a87;margin:18px 0">${esc(p.code)}</p>
<p>Il vous sert pour le diagnostic et les quiz, sur <a href="${SITE}">${SITE}</a></p>
<p>Bonne formation,<br>IFLEH Driss, formateur senior</p></div>`;
  return { texte, html };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });

  const user = Deno.env.get("GMAIL_USER");
  const pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) return rep(503, { error: "L'envoi d'e-mails n'est pas encore configuré.", code: "non_configure" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  let body: { participant_id?: string; email?: string } = {};
  try { body = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }

  let p: { id: string; prenom: string; code: string; email: string | null; code_envoye_at: string | null } | null = null;
  let parFormateur = false;

  if (body.participant_id) {
    // Formateur : vérifier la session et la table admins.
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await db.auth.getUser(jwt);
    const mail = u?.user?.email?.toLowerCase();
    if (!mail) return rep(401, { error: "Connexion formateur requise." });
    const { data: adm } = await db.from("admins").select("email").ilike("email", mail).maybeSingle();
    if (!adm) return rep(403, { error: "Réservé au formateur." });
    const { data } = await db.from("participants").select("id, prenom, code, email, code_envoye_at").eq("id", body.participant_id).maybeSingle();
    p = data; parFormateur = true;
    if (!p) return rep(404, { error: "Participant introuvable." });
    if (!p.email) return rep(400, { error: "Ce participant n'a pas d'adresse e-mail." });
  } else if (body.email) {
    const email = String(body.email).trim().toLowerCase().slice(0, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return rep(400, { error: "Adresse e-mail invalide." });
    const { data } = await db.from("participants").select("id, prenom, code, email, code_envoye_at").ilike("email", email.replace(/[\\%_]/g, (c) => "\\" + c)).order("created_at", { ascending: false }).limit(1);
    p = data?.[0] ?? null;
    // Réponse identique que l'adresse soit connue ou non, pour ne pas révéler qui est inscrit.
    if (!p) return rep(200, { ok: true });
  } else {
    return rep(400, { error: "Requête invalide." });
  }

  if (!parFormateur && p.code_envoye_at && Date.now() - new Date(p.code_envoye_at).getTime() < DELAI_MIN * 60000) {
    return rep(200, { ok: true });
  }

  const { texte, html } = message(p);
  try {
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
    await t.sendMail({
      from: `"Formation PHI et IA" <${user}>`,
      to: p.email!,
      subject: "Votre code personnel : formation PHI et IA",
      text: texte, html,
    });
  } catch (e) {
    console.error("smtp", e);
    return rep(502, { error: "L'e-mail n'a pas pu être envoyé. Réessayez plus tard." });
  }
  await db.from("participants").update({ code_envoye_at: new Date().toISOString() }).eq("id", p.id);
  return rep(200, { ok: true, envoye_a: parFormateur ? p.email : undefined });
});
