// Envoi par e-mail d'un message du formateur à ses destinataires (SMTP Gmail, port 465).
// Secrets : GMAIL_USER, GMAIL_APP_PASSWORD (les mêmes que pour envoyer-code).
// Requête : { message_id } avec la session du formateur (table admins).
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
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep(405, { error: "Méthode non autorisée." });
  const user = Deno.env.get("GMAIL_USER"), pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) return rep(503, { error: "L'envoi d'e-mails n'est pas encore configuré.", code: "non_configure" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await db.auth.getUser(jwt);
  const mail = u?.user?.email?.toLowerCase();
  if (!mail) return rep(401, { error: "Connexion formateur requise." });
  const { data: adm } = await db.from("admins").select("email").ilike("email", mail.replace(/[\\%_]/g, (c) => "\\" + c)).maybeSingle();
  if (!adm) return rep(403, { error: "Réservé au formateur." });

  let body: { message_id?: string } = {};
  try { body = await req.json(); } catch { return rep(400, { error: "Requête invalide." }); }
  const { data: m } = await db.from("messages").select("*").eq("id", body.message_id ?? "").maybeSingle();
  if (!m) return rep(404, { error: "Message introuvable." });

  const { data: dests } = await db.from("message_dest").select("participant_id, email_statut, participants(prenom, nom, email)").eq("message_id", m.id);
  let piece: { filename: string; content: Uint8Array } | null = null;
  if (m.fichier_path) {
    const { data: f, error } = await db.storage.from("messages").download(m.fichier_path);
    if (error || !f) return rep(500, { error: "Pièce jointe introuvable." });
    piece = { filename: m.fichier_nom || "piece-jointe", content: new Uint8Array(await f.arrayBuffer()) };
  }

  const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
  let envoyes = 0, echecs = 0, sans = 0;
  for (const d of dests ?? []) {
    if (d.email_statut === "envoye") continue;
    // deno-lint-ignore no-explicit-any
    const p = (d as any).participants as { prenom: string; nom: string; email: string | null } | null;
    if (!p?.email) { sans++; await db.from("message_dest").update({ email_statut: "sans_email" }).eq("message_id", m.id).eq("participant_id", d.participant_id); continue; }
    const prenom = (p.prenom || "").trim().replace(/^./, (c) => c.toUpperCase());
    const texte = `Bonjour ${prenom},\n\n${m.corps}\n\n--\nIFLEH Driss, formateur senior\nFormation « Intelligence en santé publique avec application de l'IA », Rabat\n${SITE}`;
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1b2430;line-height:1.55">
<p>Bonjour ${esc(prenom)},</p><div style="white-space:pre-wrap">${esc(m.corps)}</div>
<p style="margin-top:22px;color:#5b6470;font-size:13px">IFLEH Driss, formateur senior<br>Formation « Intelligence en santé publique avec application de l'IA », Rabat<br><a href="${SITE}">${SITE}</a></p></div>`;
    try {
      await t.sendMail({ from: `"Formation PHI et IA" <${user}>`, to: p.email, subject: m.sujet, text: texte, html,
        attachments: piece ? [{ filename: piece.filename, content: piece.content }] : [] });
      envoyes++;
      await db.from("message_dest").update({ email_statut: "envoye" }).eq("message_id", m.id).eq("participant_id", d.participant_id);
    } catch (e) {
      console.error("smtp", e); echecs++;
      await db.from("message_dest").update({ email_statut: "echec" }).eq("message_id", m.id).eq("participant_id", d.participant_id);
    }
  }
  return rep(200, { ok: true, envoyes, echecs, sans_email: sans });
});
