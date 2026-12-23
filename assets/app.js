/* Site formation PHI & IA — logique commune (sans dépendance externe). */
(function () {
  const C = window.CONTENU || {};
  const _safe = (kind) => { try { const s = window[kind]; s.setItem('__t', '1'); s.removeItem('__t'); return s; } catch (e) { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; } };
  const LS = _safe('localStorage'), SS = _safe('sessionStorage');
  const CFG = window.CONFIG || {};
  const DEMO = !CFG.SUPABASE_URL || !CFG.SUPABASE_KEY;

  // ------------------------------------------------------------ utilitaires
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 1) => (n === null || n === undefined || isNaN(n)) ? '—' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const prenom = (t) => String(t || '').toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/œ/g, 'oe').replace(/[^a-z0-9]+/g, ' ').trim();

  function mention(note) {
    if (note === null || note === undefined || isNaN(note)) return '—';
    const m = (C.bareme?.mentions || []).find((x) => note >= x.min);
    return m ? m.mention : '—';
  }
  function niveau(note) {
    const n = (C.niveaux || []).find((x) => note >= x.min);
    return n ? n.niveau : '—';
  }

  // code participant (gardé dans le navigateur)
  const Moi = {
    get code() { return LS.getItem('phi_code') || ''; },
    set code(v) { if (v) { try { API.logout(); } catch (e) { /* rien */ } LS.setItem('phi_code', v.toUpperCase().trim()); } else LS.removeItem('phi_code'); },
  };

  // ------------------------------------------------------------ API Supabase (fetch direct)
  const Remote = {
    url: (CFG.SUPABASE_URL || '').replace(/\/$/, ''),
    key: CFG.SUPABASE_KEY,
    session() { try { return JSON.parse(SS.getItem('phi_admin') || 'null'); } catch { return null; } },
    async token() {
      const s = this.session();
      if (!s) return this.key;
      if (s.expires_at && Date.now() / 1000 > s.expires_at - 60) {
        const r = await fetch(`${this.url}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: this.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh_token }) });
        if (!r.ok) { SS.removeItem('phi_admin'); return this.key; }
        const j = await r.json(); this._store(j); return j.access_token;
      }
      return s.access_token;
    },
    _store(j) { SS.setItem('phi_admin', JSON.stringify({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600), email: j.user?.email })); },
    async _req(path, opt = {}) {
      const headers = Object.assign({ apikey: this.key, Authorization: 'Bearer ' + (await this.token()) }, opt.headers || {});
      if (opt.body && !(opt.body instanceof Blob) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      const r = await fetch(this.url + path, Object.assign({}, opt, { headers }));
      const txt = await r.text();
      let data = null; try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
      if (!r.ok) throw new Error((data && (data.message || data.msg || data.error_description || data.error)) || ('Erreur ' + r.status));
      return data;
    },
    rpc(fn, args) { return this._req('/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args || {}) }); },
    select(t, q = 'select=*') { return this._req(`/rest/v1/${t}?${q}`); },

    config() { return this.rpc('public_config'); },
    register(p) { return this.rpc('register', { p }); },
    whoami(code) { return this.rpc('whoami', { p_code: code }); },
    maFiche(code) { return this.rpc('ma_fiche', { p_code: code }); },
    majFiche(code, p) { return this.rpc('maj_fiche', { p_code: code, p }); },
    getTest(code, phase) { return this.rpc('get_test', { p_code: code, p_phase: phase }); },
    submitDiagnostic(code, phase, profil, autoeval, reponses) { return this.rpc('submit_diagnostic', { p_code: code, p_phase: phase, p_profil: profil, p_autoeval: autoeval, p_reponses: reponses }); },
    getQuiz(code, id) { return this.rpc('get_quiz', { p_code: code, p_quiz: id }); },
    submitQuiz(code, id, rep) { return this.rpc('submit_quiz', { p_code: code, p_quiz: id, p_reponses: rep }); },
    ressources() { return this.rpc('list_ressources'); },
    // Lien temporaire (6 h) vers un fichier du dossier privé « ressources » : refusé si le document n'est pas visible pour ce visiteur.
    async lienFichier(path) {
      const r = await this._req(`/storage/v1/object/sign/ressources/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', body: JSON.stringify({ expiresIn: 21600 }) });
      return this.url + '/storage/v1' + (r.signedURL || r.signedUrl);
    },
    setRessourceVisible(id, visible) { return this._req(`/rest/v1/ressources?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ visible }) }); },

    // espace formateur
    adminEmail() { return this.session()?.email || null; },
    async login(email, password) {
      const r = await fetch(`${this.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: this.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error_description || j.msg || 'Connexion refusée');
      this._store(j);
      if (!(await this.rpc('is_admin'))) { this.logout(); throw new Error("Ce compte n'est pas autorisé comme formateur."); }
    },
    async signup(email, password) {
      const retour = location.origin + location.pathname.replace(/[^/]*$/, '') + 'resultats.html';
      const r = await fetch(`${this.url}/auth/v1/signup?redirect_to=${encodeURIComponent(retour)}`, { method: 'POST', headers: { apikey: this.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.msg || j.error_description || 'Création refusée');
      return j;
    },
    logout() { SS.removeItem('phi_admin'); },
    async adminData() {
      const [participants, diagnostics, attempts, quizzes, questions, settings, ressources, groupes, messages, messageDest, ateliers, rapporteurs, atelierReponses, atelierRapports, evaluations, atelierGroupe] = await Promise.all([
        this.select('participants', 'select=*&order=created_at'), this.select('diagnostics'), this.select('quiz_attempts'),
        this.select('quizzes', 'select=*&order=jour,ordre'), this.select('questions', 'select=*&order=ordre'),
        this.select('settings'), this.select('ressources', 'select=*&order=jour.nullsfirst,created_at'), this.select('groupes', 'select=*&order=ordre,nom'),
        this.select('messages', 'select=*&order=created_at.desc').catch(() => null), this.select('message_dest', 'select=message_id,participant_id,lu_at,email_statut').catch(() => []),
        this.select('ateliers', 'select=*&order=jour,ordre,created_at').catch(() => null), this.select('rapporteurs').catch(() => []),
        this.select('atelier_reponses', 'select=*&order=updated_at').catch(() => []), this.select('atelier_rapports').catch(() => []),
        this.select('evaluations_jour', 'select=jour,notes,points_forts,a_ameliorer,created_at&order=created_at').catch(() => null),
        this.select('atelier_groupe').catch(() => null)]);
      return { participants, diagnostics, attempts, quizzes, questions, settings: Object.fromEntries(settings.map((s) => [s.key, s.value])), ressources, groupes, messages, messageDest, ateliers, rapporteurs, atelierReponses, atelierRapports, evaluations, atelierGroupe };
    },
    setQuizOpen(id, ouvert) { return this._req(`/rest/v1/quizzes?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ ouvert }) }); },
    setSetting(key, value) { return this._req('/rest/v1/settings', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ key, value }) }); },
    addRessource(r) { return this._req('/rest/v1/ressources', { method: 'POST', body: JSON.stringify(r) }); },
    async uploadFile(file) {
      const safe = file.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_');
      const path = `${Date.now()}_${safe}`;
      await this._req(`/storage/v1/object/ressources/${path}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'true' }, body: file });
      return { path, url: `${this.url}/storage/v1/object/public/ressources/${path}` };
    },
    async deleteRessource(r) {
      if (r.storage_path) await this._req(`/storage/v1/object/ressources/${r.storage_path}`, { method: 'DELETE' }).catch(() => {});
      return this._req(`/rest/v1/ressources?id=eq.${r.id}`, { method: 'DELETE' });
    },
    deleteParticipant(id) { return this._req(`/rest/v1/participants?id=eq.${id}`, { method: 'DELETE' }); },
    deleteAttempt(table, id) { return this._req(`/rest/v1/${table}?id=eq.${id}`, { method: 'DELETE' }); },
    async addParticipant(p) {
      const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const code = Array.from(crypto.getRandomValues(new Uint32Array(6)), (n) => alpha[n % alpha.length]).join('');
      const row = { code, nom: p.nom.trim().toUpperCase(), prenom: p.prenom.trim(), profession: p.profession.trim(), structure: p.structure || null,
        region: p.region || null, email: p.email?.trim() || null, telephone: p.telephone?.trim() || null, consentement: true, photo: p.photo || null };
      const r = await this._req('/rest/v1/participants', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
      return r[0];
    },
    envoyerCode(arg) { return this._req('/functions/v1/envoyer-code', { method: 'POST', body: JSON.stringify(arg) }); },
    addGroupes(liste) { return this._req('/rest/v1/groupes', { method: 'POST', body: JSON.stringify(liste) }); },
    renameGroupe(id, nom) { return this._req(`/rest/v1/groupes?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ nom }) }); },
    deleteGroupe(id) { return this._req(`/rest/v1/groupes?id=eq.${id}`, { method: 'DELETE' }); },
    async reinitGroupes() {
      await this._req('/rest/v1/rapporteurs?jour=gte.1', { method: 'DELETE' }).catch(() => {});
      return this._req('/rest/v1/participants?groupe_id=not.is.null', { method: 'PATCH', body: JSON.stringify({ groupe_id: null }) });
    },
    setGroupe(pid, gid) { return this._req(`/rest/v1/participants?id=eq.${pid}`, { method: 'PATCH', body: JSON.stringify({ groupe_id: gid || null }) }); },
    // ---- messagerie
    async envoyerMessage(m) {
      let fichier_path = null, fichier_nom = null;
      if (m.file) {
        const safe = m.file.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_');
        fichier_path = `${crypto.randomUUID()}/${safe}`; fichier_nom = m.file.name;
        await this._req(`/storage/v1/object/messages/${fichier_path}`, { method: 'POST', headers: { 'Content-Type': m.file.type || 'application/octet-stream' }, body: m.file });
      }
      const [msg] = await this._req('/rest/v1/messages', { method: 'POST', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ sujet: m.sujet, corps: m.corps, fichier_path, fichier_nom, sur_site: m.sur_site, par_email: m.par_email, cible: m.cible }) });
      await this._req('/rest/v1/message_dest', { method: 'POST', body: JSON.stringify(m.ids.map((id) => ({ message_id: msg.id, participant_id: id }))) });
      return msg;
    },
    envoyerEmails(message_id) { return this._req('/functions/v1/envoyer-message', { method: 'POST', body: JSON.stringify({ message_id }) }); },
    async deleteMessage(m) {
      if (m.fichier_path) await this._req(`/storage/v1/object/messages/${m.fichier_path}`, { method: 'DELETE' }).catch(() => {});
      return this._req(`/rest/v1/messages?id=eq.${m.id}`, { method: 'DELETE' });
    },
    mesMessages(code) { return this.rpc('mes_messages', { p_code: code }); },
    // ---- envois des inscrits au formateur (fonction envoyer-formateur, table envois_formateur)
    envoiFormateur(code, action, extra) { return this._req('/functions/v1/envoyer-formateur', { method: 'POST', body: JSON.stringify(Object.assign({ code, action }, extra || {})) }); },
    envoisRecus() { return this._req('/rest/v1/envois_formateur?select=*&order=created_at.desc&limit=500'); },
    marquerEnvoi(id, lu) { return this._req(`/rest/v1/envois_formateur?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ lu }) }); },
    async deleteEnvoi(e) {
      if (e.fichier_path) await this._req(`/storage/v1/object/messages/${e.fichier_path}`, { method: 'DELETE' }).catch(() => {});
      return this._req(`/rest/v1/envois_formateur?id=eq.${e.id}`, { method: 'DELETE' });
    },
    // ---- évaluation de la journée
    mesEvaluations(code) { return this.rpc('mes_evaluations', { p_code: code }); },
    evaluerJour(code, jour, notes, forts, ameliorer) { return this.rpc('evaluer_jour', { p_code: code, p_jour: jour, p_notes: notes, p_forts: forts, p_ameliorer: ameliorer }); },
    // ---- ateliers
    mesAteliers(code) { return this.rpc('mes_ateliers', { p_code: code }); },
    repondreAtelier(code, id, reponses) { return this.rpc('repondre_atelier', { p_code: code, p_atelier: id, p_reponses: reponses }); },
    async saveAtelier(a) {
      const corps = { jour: a.jour, titre: a.titre, consigne: a.consigne, questions: a.questions, mode: a.mode, ouvert: !!a.ouvert };
      if (a.id) return this._req(`/rest/v1/ateliers?id=eq.${a.id}`, { method: 'PATCH', body: JSON.stringify(corps) });
      return this._req('/rest/v1/ateliers', { method: 'POST', body: JSON.stringify(corps) });
    },
    setAtelier(id, champs) { return this._req(`/rest/v1/ateliers?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify(champs) }); },
    deleteAtelier(id) { return this._req(`/rest/v1/ateliers?id=eq.${id}`, { method: 'DELETE' }); },
    setRapporteur(gid, jour, pid) {
      if (!pid) return this._req(`/rest/v1/rapporteurs?groupe_id=eq.${gid}&jour=eq.${jour}`, { method: 'DELETE' });
      return this._req('/rest/v1/rapporteurs', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ groupe_id: gid, jour, participant_id: pid }) });
    },
    deleteReponse(id) { return this._req(`/rest/v1/atelier_reponses?id=eq.${id}`, { method: 'DELETE' }); },
    genererRapport(atelier_id) { return this._req('/functions/v1/rapport-atelier', { method: 'POST', body: JSON.stringify({ atelier_id }) }); },
    // ---- copies des groupes (texte de l'exercice, photos des réponses, retour publié au groupe)
    saveAtelierGroupe(atelier_id, groupe_id, champs) {
      return this._req('/rest/v1/atelier_groupe?on_conflict=atelier_id,groupe_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify(Object.assign({ atelier_id, groupe_id, updated_at: new Date().toISOString() }, champs)) });
    },
    async uploadCopie(atelier_id, groupe_id, file, nom) {
      const ext = file.type === 'application/pdf' ? 'pdf' : 'jpg';
      const path = `${atelier_id}/${groupe_id}/${crypto.randomUUID()}.${ext}`;
      await this._req(`/storage/v1/object/copies/${path}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      return { path, nom: nom || file.name || 'copie', type: file.type || '' };
    },
    deleteCopie(path) { return this._req(`/storage/v1/object/copies/${path}`, { method: 'DELETE' }).catch(() => {}); },
    async lienCopie(path) {
      const r = await this._req(`/storage/v1/object/sign/copies/${path}`, { method: 'POST', body: JSON.stringify({ expiresIn: 3600 }) });
      return this.url + '/storage/v1' + (r.signedURL || r.signedUrl);
    },
    async supprimerFichiersCopies(photos) {
      const prefixes = (photos || []).map((f) => f.path).filter(Boolean);
      if (prefixes.length) await this._req('/storage/v1/object/copies', { method: 'DELETE', body: JSON.stringify({ prefixes }) }).catch(() => {});
    },
    async effacerCopiesGroupe(atelier_id, groupe_id, photos) {
      await this.supprimerFichiersCopies(photos);
      return this._req(`/rest/v1/atelier_groupe?atelier_id=eq.${atelier_id}&groupe_id=eq.${groupe_id}`, { method: 'PATCH', body: JSON.stringify({ photos: [], retour: '', retour_publie: false, retour_modele: null, correction: '', correction_maj: null }) });
    },
    async effacerAtelier(atelier_id, photos) {
      await this.supprimerFichiersCopies(photos);
      await this._req(`/rest/v1/atelier_reponses?atelier_id=eq.${atelier_id}`, { method: 'DELETE' });
      await this._req(`/rest/v1/atelier_rapports?atelier_id=eq.${atelier_id}`, { method: 'DELETE' });
      return this._req(`/rest/v1/atelier_groupe?atelier_id=eq.${atelier_id}`, { method: 'PATCH', body: JSON.stringify({ photos: [], retour: '', retour_publie: false, retour_modele: null, correction: '', correction_maj: null }) }).catch((e) => { if (!/atelier_groupe|schema cache/.test(e.message)) throw e; });
    },
    rapporteur(code, atelier_id, action, extra) { return this._req('/functions/v1/rapporteur', { method: 'POST', body: JSON.stringify(Object.assign({ code, atelier_id, action }, extra || {})) }); },
    // Assistant PHI (J2)
    resultatsJ3(code) { return this._req('/functions/v1/resultats-j3', { method: 'POST', body: JSON.stringify({ code }) }); },
    assistant(code, action, extra) { return this._req('/functions/v1/assistant', { method: 'POST', body: JSON.stringify(Object.assign({ code, action }, extra || {})) }); },
    mettreAuPropre(slug) { return this._req('/functions/v1/assistant', { method: 'POST', body: JSON.stringify({ action: 'mettre_au_propre', slug }) }); },
    competences() { return this.select('competences', 'select=*&order=ordre'); },
    saveCompetence(slug, champs) { return this._req(`/rest/v1/competences?slug=eq.${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(Object.assign({ updated_at: new Date().toISOString() }, champs)) }); },
    async uploadCompetence(slug, file) {
      const ext = file.type === 'application/pdf' ? 'pdf' : 'jpg';
      const path = `competences/${slug}/${crypto.randomUUID()}.${ext}`;
      await this._req(`/storage/v1/object/copies/${path}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      return { path, nom: file.name || 'fiche', type: file.type || '' };
    },
    echangesAssistant() { return this.select('assistant_echanges', 'select=*&order=created_at.desc&limit=300'); },
    quotasAssistant(jour) { return this.select('assistant_quota', `select=*&jour=eq.${jour}`); },
    saveQuota(groupe_id, jour, champs) {
      return this._req('/rest/v1/assistant_quota?on_conflict=groupe_id,jour', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(Object.assign({ groupe_id, jour }, champs)) });
    },
    testerPrompt(prompt, signal, regles) { return this._req('/functions/v1/assistant', { method: 'POST', body: JSON.stringify({ action: 'tester', prompt, signal, regles }) }); },
    genererSkill() { return this._req('/functions/v1/assistant', { method: 'POST', body: JSON.stringify({ action: 'generer_skill' }) }); },
    saveAtelierJ3(etape, champs) { return this._req(`/rest/v1/atelier_j3?etape=eq.${encodeURIComponent(etape)}`, { method: 'PATCH', body: JSON.stringify(champs) }); },
    lancerJ3(prompt, entree, web) { return this._req('/functions/v1/atelier-j3', { method: 'POST', body: JSON.stringify({ prompt, entree, web: !!web }) }); },
    // Harness J4
    harness(action, extra) { return this._req('/functions/v1/harness', { method: 'POST', body: JSON.stringify(Object.assign({ action }, extra || {})) }); },
    saveHarnessPrompt(slug, champs) { return this._req(`/rest/v1/harness_prompts?slug=eq.${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(Object.assign({ updated_at: new Date().toISOString() }, champs)) }); },
    deleteEchange(id) { return this._req(`/rest/v1/assistant_echanges?id=eq.${id}`, { method: 'DELETE' }); },
    interpreterAtelier(atelier_id) { return this._req('/functions/v1/retour-groupe', { method: 'POST', body: JSON.stringify({ atelier_id, tous: true }) }); },
    async retourCommun(atelier_id, groupes, retour, publie) {
      return this._req('/rest/v1/atelier_groupe?on_conflict=atelier_id,groupe_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify(groupes.map((groupe_id) => ({ atelier_id, groupe_id, retour, retour_publie: publie, updated_at: new Date().toISOString() }))) });
    },
    analyserCopies(atelier_id, groupe_id) { return this._req('/functions/v1/retour-groupe', { method: 'POST', body: JSON.stringify({ atelier_id, groupe_id }) }); },
    messageLu(code, id) { return this.rpc('message_lu', { p_code: code, p_id: id }); },
    async lienPieceJointe(path) {
      const r = await this._req(`/storage/v1/object/sign/messages/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', body: JSON.stringify({ expiresIn: 21600 }) });
      return this.url + '/storage/v1' + (r.signedURL || r.signedUrl);
    },
    setPhoto(id, photo) { return this._req(`/rest/v1/participants?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ photo: photo || null }) }); },
  };

  const API = DEMO && window.MockAPI ? window.MockAPI : Remote;

  // ------------------------------------------------------------ mise en page commune
  const PAGES = [
    ['index.html', 'Accueil'], ['fiche.html', 'Ma fiche'], ['diagnostic.html', 'Diagnostic'],
    ['quiz.html', 'Quiz'], ['ateliers.html', 'Ateliers'], ['documents.html', 'Documents'], ['assistant.html', 'Assistant PHI'], ['enquete-j3.html', 'Enquête J3'], ['messages.html', 'Messages'], ['visio.html', 'Visio'],
  ];
  // Le formateur ne passe ni diagnostic ni quiz : son menu ne garde que les pages communes et son espace.
  const PAGES_FORMATEUR = [['index.html', 'Accueil'], ['resultats.html', 'Espace formateur'], ['harness-j4.html', 'Harness J4'], ['atelier-j3.html', 'Atelier J3'], ['atelier-final.html', 'Atelier final'], ['phi-skill.html', 'PHI Skill'], ['documents.html', 'Documents'], ['visio.html', 'Visio']];
  const PAGES_PARTICIPANT = ['fiche.html', 'diagnostic.html', 'quiz.html', 'ateliers.html', 'assistant.html', 'messages.html'];
  function layout() {
    const here = (location.pathname.split('/').pop() || 'index.html');
    const formateur = !!API.adminEmail();
    const connecte = formateur || !!Moi.code;
    const pages = formateur ? PAGES_FORMATEUR : connecte ? PAGES : [];
    const nav = pages.map(([h, t]) => `<a href="${h}" class="${h === here ? 'actif' : ''}"${h === here ? ' aria-current="page"' : ''}>${t}</a>`).join('');
    if (formateur && Moi.code) LS.removeItem('phi_code'); // le formateur ne porte jamais l'identité d'un participant
    const code = formateur ? '' : Moi.code;
    const droite = formateur
      ? `<details class="profil formateur"><summary aria-label="Profil formateur"><span class="avatar" aria-hidden="true"></span><span class="nom-profil">Formateur</span></summary>
          <div class="profil-menu"><p class="qui"><b class="nom-profil-long">Formateur</b><span>${esc(API.adminEmail())}</span></p>
          <a href="resultats.html">Espace formateur</a><a href="resultats.html#ateliers">Ateliers et rapporteurs</a><a href="resultats.html#msg">Messages aux participants</a><button type="button" class="deconnexion">Se déconnecter</button></div></details>`
      : code
      ? `<details class="profil"><summary aria-label="Mon profil"><span class="avatar" aria-hidden="true"></span><span class="nom-profil">${esc(code)}</span></summary>
          <div class="profil-menu"><p class="qui"><b class="nom-profil-long">Participant</b><span>Code personnel : <b>${esc(code)}</b></span></p>
          <a href="fiche.html">Ma fiche</a><a href="diagnostic.html">Mon diagnostic</a><a href="quiz.html">Mes quiz</a><a href="ateliers.html">Mes ateliers</a><button type="button" class="deconnexion">Se déconnecter</button></div></details>`
      : `<a class="lien-connexion" href="index.html#connexion">Se connecter</a>${here === 'inscription.html' ? '' : `<a class="cta" href="inscription.html">M'inscrire</a>`}`;
    const head = document.createElement('header'); head.className = 'top';
    head.innerHTML = `<div class="wrap"><a class="brand" href="index.html">Formation PHI et IA<small>${esc(C.formation?.lieu || '')}, ${esc(C.formation?.dates || '')}</small></a>
      ${connecte ? '<button class="burger" aria-label="Ouvrir le menu" aria-expanded="false">Menu</button>' : ''}<nav class="menu ${connecte ? '' : 'invite'}" aria-label="${connecte ? 'Pages du site' : 'Connexion'}">${nav}${droite}</nav></div>`;
    document.body.prepend(head);
    if (formateur) {
      $('.deconnexion', head).onclick = () => { API.logout(); location.href = 'index.html'; };
      document.addEventListener('click', (e) => { const d = $('details.profil', head); if (d && !d.contains(e.target)) d.open = false; });
    }
    if (code) {
      $('.deconnexion', head).onclick = () => { Moi.code = ''; location.href = 'index.html'; };
      document.addEventListener('click', (e) => { const d = $('details.profil', head); if (d && !d.contains(e.target)) d.open = false; });
      API.mesMessages(code).then((l) => {
        const n = (l || []).filter((m) => !m.lu).length; const a = $('nav.menu a[href="messages.html"]', head);
        if (n && a) a.insertAdjacentHTML('beforeend', ` <span class="pastille" aria-label="${n} message(s) non lu(s)">${n}</span>`);
      }).catch(() => {});
      API.whoami(code).then((me) => {
        if (!me) { Moi.code = ''; return location.reload(); }
        $$('.nom-profil', head).forEach((x) => (x.textContent = prenom(me.prenom)));
        $('.nom-profil-long', head).textContent = `${prenom(me.prenom)} ${me.nom}`;
        if (!me.diagnostics?.pre && here !== 'diagnostic.html') {
          const r = document.createElement('div'); r.className = 'rappel-diag';
          r.innerHTML = `<div class="wrap"><p><b>${esc(prenom(me.prenom))}, commencez par le diagnostic initial.</b> Il évalue votre niveau en IA pour que le formateur adapte le cadrage de la formation. Environ 10 minutes, ce n'est pas un examen.</p><a class="btn petit" href="diagnostic.html">Faire mon diagnostic</a></div>`;
          head.after(r);
        }
        if (here !== 'quiz.html') rappelEvaluation(code, me);
        if (me.photo && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(me.photo)) { const av = $('.avatar', head); av.classList.add('photo'); av.style.backgroundImage = `url("${me.photo}")`; }
      }).catch(() => {});
    }
    if ($('.burger', head)) $('.burger', head).onclick = (e) => { const o = $('nav.menu', head).classList.toggle('ouvert'); e.currentTarget.setAttribute('aria-expanded', String(o)); };
    if (DEMO) {
      const b = document.createElement('div'); b.className = 'bandeau';
      const w = document.createElement('div'); w.className = 'wrap'; w.textContent = "Aperçu de démonstration : les données sont fictives et restent dans ce navigateur. Le site réel sera relié à la base Supabase."; b.append(w);
      head.after(b);
    }
    const f = document.createElement('footer');
    f.innerHTML = `<div class="wrap"><p>${esc(C.formation?.titre || '')}. Formation conçue et animée par ${esc(C.formation?.organisme || '')}, formateur senior ${esc(C.formation?.formateur || '')}.</p><div class="pied-logos"><img src="assets/logo-ministere.png" alt="Ministère de la Santé et de la Protection sociale" width="74" height="60"><img src="assets/logo-eclisse.png" alt="Eclisse.com" width="60" height="44"></div><a class="acces-formateur" href="resultats.html">Accès formateur</a></div>`;
    document.body.append(f);
  }

  // ------------------------------------------------------------ évaluation de la journée (fenêtre après le quiz)
  const CRITERES_EVAL = [
    ['globale', 'Appréciation globale de la journée'],
    ['utilite', 'Utilité du contenu pour mon travail'],
    ['exercices', 'Intérêt des ateliers et exercices'],
    ['formateur_clarte', 'Clarté des explications du formateur'],
    ['formateur_ecoute', 'Disponibilité et écoute du formateur'],
    ['rythme', 'Rythme et organisation de la journée'],
  ];
  const NIVEAUX_EVAL = ['', 'Pas du tout satisfait', 'Peu satisfait', 'Moyennement satisfait', 'Satisfait', 'Très satisfait'];
  function evaluerJournee(code, jour, opts = {}) {
    if (!code || !jour || document.getElementById('dlg-eval')) return;
    const d = document.createElement('dialog'); d.id = 'dlg-eval'; d.className = 'dlg-eval'; d.setAttribute('aria-labelledby', 'eval-titre');
    d.innerHTML = `<form method="dialog" id="f-eval" novalidate>
      <h3 id="eval-titre" tabindex="-1" autofocus>Évaluez la journée ${jour}</h3>
      <p class="sous" style="margin-top:0">${opts.apresQuiz ? 'Merci pour votre quiz ! ' : ''}Une minute pour dire ce que vous avez pensé de la journée et du formateur. Vos réponses sont <b>anonymes</b> pour le formateur.</p>
      <p class="sous echelle-leg">Notes de 1 (pas du tout satisfait) à 5 (très satisfait).</p>
      ${CRITERES_EVAL.map(([k, l]) => `<fieldset class="etoiles"><legend>${esc(l)}</legend><div class="rangee">${[1, 2, 3, 4, 5].map(n =>
        `<label title="${NIVEAUX_EVAL[n]}"><input type="radio" name="ev-${k}" value="${n}"><span>${n}</span></label>`).join('')}</div></fieldset>`).join('')}
      <div class="champ"><label for="ev-forts">Ce qui vous a le plus servi aujourd'hui (facultatif)</label><textarea id="ev-forts" rows="2" maxlength="3000"></textarea></div>
      <div class="champ"><label for="ev-amel">Ce qu'il faudrait améliorer (facultatif)</label><textarea id="ev-amel" rows="2" maxlength="3000"></textarea></div>
      <div id="m-eval"></div>
      <div class="actions"><button class="btn" value="ok" id="ev-go">Envoyer mon évaluation</button><button class="btn sec" value="plus-tard" id="ev-tard" formnovalidate>Plus tard</button></div></form>`;
    document.body.append(d);
    const fermer = () => { d.close(); d.remove(); };
    $('#ev-tard', d).onclick = (e) => { e.preventDefault(); SS.setItem('phi_eval_tard_' + jour, '1'); fermer(); };
    d.addEventListener('cancel', () => { SS.setItem('phi_eval_tard_' + jour, '1'); d.remove(); });
    $('#f-eval', d).onsubmit = async (e) => {
      e.preventDefault();
      const notes = {}; CRITERES_EVAL.forEach(([k]) => { const c = $(`input[name="ev-${k}"]:checked`, d); if (c) notes[k] = Number(c.value); });
      if (Object.keys(notes).length < CRITERES_EVAL.length) return message($('#m-eval', d), 'err', 'Donnez une note (de 1 à 5) à chaque ligne.');
      $('#ev-go', d).disabled = true;
      try {
        await API.evaluerJour(code, jour, notes, $('#ev-forts', d).value, $('#ev-amel', d).value);
        $('#f-eval', d).innerHTML = `<h3>Merci !</h3><p>Votre évaluation de la journée ${jour} est enregistrée.</p><div class="actions"><button class="btn" value="ok">Fermer</button></div>`;
        $('#f-eval', d).onsubmit = (ev) => { ev.preventDefault(); fermer(); };
      } catch (err) {
        if (/déjà évalué/.test(err.message)) { fermer(); return; }
        message($('#m-eval', d), 'err', /evaluer_jour|schema cache|Could not find/.test(err.message) ? "L'évaluation n'est pas encore disponible : réessayez plus tard." : err.message);
        $('#ev-go', d).disabled = false;
      }
    };
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  // Rappel : premier jour dont le quiz est fait mais pas l'évaluation (sauf « Plus tard » dans cette session).
  async function rappelEvaluation(code, me) {
    const jours = Object.keys(me.quiz || {}).map(id => Number((String(id).match(/(\d+)/) || [])[1])).filter(Boolean).sort();
    if (!jours.length) return;
    let faits = [];
    try { faits = await API.mesEvaluations(code) || []; } catch (e) { return; }
    const j = jours.find(x => !faits.includes(x) && !SS.getItem('phi_eval_tard_' + x));
    if (j) evaluerJournee(code, j);
  }

  function message(el, type, text) { el.innerHTML = `<div class="msg ${type}">${esc(text)}</div>`; }

  // bloc « code participant » réutilisable
  async function demanderCode(zone, onOk) {
    const code = Moi.code;
    if (code) {
      try {
        const me = await API.whoami(code);
        if (me) return onOk(me);
      } catch (e) { /* on redemande */ }
      Moi.code = '';
    }
    zone.innerHTML = `<div class="carte" style="max-width:34rem">
      <h3>Votre code personnel</h3>
      <p class="sous" style="margin:0 0 12px">Saisissez le code à 6 caractères reçu à l'inscription.</p>
      <form id="f-code"><div class="champ"><input type="text" id="code" maxlength="6" autocomplete="off" placeholder="Ex. 7KQ2MD" style="text-transform:uppercase;letter-spacing:4px;font-weight:700"></div>
      <div id="m-code"></div>
      <div class="actions"><button class="btn">Continuer</button><a class="btn sec" href="inscription.html">Je ne suis pas encore inscrit</a></div></form>
      <details class="oubli"><summary>Code oublié ?</summary>
        <form id="f-oubli"><p class="sous" style="margin:6px 0 8px">Indiquez l'adresse e-mail donnée à l'inscription : nous vous y renvoyons votre code.</p>
        <div class="champ"><input type="email" id="oubli-mail" maxlength="160" autocomplete="email" placeholder="votre.adresse@exemple.ma"></div>
        <div id="m-oubli"></div><div class="actions"><button class="btn sec" id="oubli-go">Recevoir mon code</button></div></form></details></div>`;
    $('#f-oubli').onsubmit = async (ev) => {
      ev.preventDefault();
      const m = $('#oubli-mail').value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m)) return message($('#m-oubli'), 'err', 'Adresse e-mail invalide.');
      $('#oubli-go').disabled = true;
      try { await API.envoyerCode({ email: m }); message($('#m-oubli'), 'ok', "Si cette adresse correspond à une inscription, votre code vient d'y être envoyé. Regardez aussi dans les courriers indésirables."); }
      catch (e) { message($('#m-oubli'), 'err', e.message); }
      setTimeout(() => { const b = $('#oubli-go'); if (b) b.disabled = false; }, 30000);
    };
    $('#f-code').onsubmit = async (ev) => {
      ev.preventDefault();
      const v = $('#code').value.trim().toUpperCase();
      try {
        const me = await API.whoami(v);
        if (!me) return message($('#m-code'), 'err', 'Code inconnu. Vérifiez-le ou inscrivez-vous.');
        Moi.code = v; onOk(me);
      } catch (e) { message($('#m-code'), 'err', e.message); }
    };
  }

  function bandeauMoi(me) {
    return `<div class="msg info" style="display:flex;gap:var(--space-sm);align-items:center;flex-wrap:wrap"><span>Vous êtes <b>${esc(prenom(me.prenom))} ${esc(me.nom)}</b>, code <b>${esc(me.code)}</b>.</span>
      <a href="#" id="pas-moi" style="margin-left:auto">Ce n'est pas moi</a></div>`;
  }
  document.addEventListener('click', (e) => { if (e.target && e.target.id === 'pas-moi') { e.preventDefault(); Moi.code = ''; location.reload(); } });

  // rendu d'une question (single, multi, text, échelle)
  function renderQuestion(q, i, nom) {
    let corps = '';
    if (q.type === 'single') corps = `<div class="choix">${q.options.map((o, j) => `<label><input type="radio" name="${nom}" value="${j}"> <span>${esc(o)}</span></label>`).join('')}</div>`;
    else if (q.type === 'multi') corps = `<div class="choix">${q.options.map((o, j) => `<label><input type="checkbox" name="${nom}" value="${j}" ${q.max ? `data-max="${q.max}"` : ''}> <span>${esc(o)}</span></label>`).join('')}</div>`;
    else corps = `<input type="text" name="${nom}" autocomplete="off" placeholder="Votre réponse">`;
    return `<div class="question" data-id="${esc(q.id)}"><div class="num">Question ${i}</div><div class="enonce">${esc(q.label)}</div>${corps}<div class="corrige cache"></div></div>`;
  }
  function lireReponse(form, q, nom) {
    if (q.type === 'single') { const c = $(`input[name="${nom}"]:checked`, form); return c ? Number(c.value) : null; }
    if (q.type === 'multi') return $$(`input[name="${nom}"]:checked`, form).map((x) => Number(x.value));
    const t = $(`input[name="${nom}"]`, form); return t ? t.value.trim() : '';
  }
  document.addEventListener('change', (e) => {
    const el = e.target; if (!el.dataset || !el.dataset.max) return;
    const all = $$(`input[name="${el.name}"]:checked`);
    if (all.length > Number(el.dataset.max)) el.checked = false;
  });

  // Photo de profil : réduite dans le navigateur (JPEG, 480 px au plus) avant l'envoi.
  function photoJPEG(file) {
    return new Promise((ok, ko) => {
      if (!file) return ok('');
      if (!/^image\//.test(file.type)) return ko(new Error('Choisissez une image (JPEG, PNG…).'));
      if (file.size > 15 * 1024 * 1024) return ko(new Error('Image trop lourde (15 Mo au plus).'));
      const img = new Image(); const u = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(u);
        let max = 480, q = 0.85, out = '';
        for (let i = 0; i < 8; i++) {
          const k = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
          out = c.toDataURL('image/jpeg', q);
          if (out.length <= 290000) return ok(out);
          q = Math.max(0.5, q - 0.1); max = Math.round(max * 0.85);
        }
        ko(new Error('Image impossible à réduire, essayez une autre photo.'));
      };
      img.onerror = () => { URL.revokeObjectURL(u); ko(new Error('Image illisible, essayez une autre photo.')); };
      img.src = u;
    });
  }

  window.App = { evaluerJournee, CRITERES_EVAL, photoJPEG, C, CFG, DEMO, API, Moi, $, $$, esc, prenom, fmt, norm, mention, niveau, layout, message, demanderCode, bandeauMoi, renderQuestion, lireReponse };
  const PUBLIQUES = ['index.html', 'inscription.html', 'resultats.html'];
  const ICI = location.pathname.split('/').pop() || 'index.html';
  if (API.adminEmail() && PAGES_PARTICIPANT.includes(ICI)) { // pages de participant : le formateur est renvoyé vers son espace
    document.documentElement.style.visibility = 'hidden';
    location.replace('resultats.html' + ({ 'messages.html': '#msg', 'ateliers.html': '#ateliers', 'assistant.html': '#comp', 'quiz.html': '#quest', 'diagnostic.html': '#quest', 'fiche.html': '#fiche' }[ICI] || ''));
  } else if (!API.adminEmail() && !Moi.code && !PUBLIQUES.includes(ICI)) {
    document.documentElement.style.visibility = 'hidden';
    location.replace('index.html#connexion');
  }
  document.addEventListener('DOMContentLoaded', layout);
})();
