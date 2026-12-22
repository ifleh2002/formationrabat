// Espace formateur, onglet « Compétences » : les 6 compétences de l'Assistant PHI (fiche papier saisie ou photographiée,
// mise au propre par Claude, versions 1 et 2, publication), le quota de demandes des groupes et les résultats envoyés par les rapporteurs.
(function () {
  const { $, $$, esc, API, message } = App;
  const { md, reduire, zip, telecharger, copier } = PhiAssistant;
  const QUOTA = 10;
  let D = null, C = [], ECH = [], QT = [], OUV = false, ouvertes = new Set(), brouillons = {}, tousEch = false;
  const jourIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const heure = (d) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const sec = () => $('section[data-p="comp"]');
  const nomG = (id) => (D.groupes.find(g => g.id === id) || {}).nom || 'Groupe ?';
  const nomC = (slug) => (C.find(c => c.slug === slug) || {}).nom || slug || '?';

  async function charger() {
    try {
      [C, ECH, QT] = await Promise.all([API.competences(), API.echangesAssistant(), API.quotasAssistant(jourIso())]);
      OUV = !!D.settings && [true, 'true'].includes(D.settings.assistant_md_ouvert);
    } catch (e) {
      sec().innerHTML = /competences|assistant_|schema cache|Could not find|does not exist/.test(e.message)
        ? '<div class="msg info">L\'Assistant PHI n\'est pas encore installé dans la base : lancez <b>supabase/migration-assistant.sql</b> dans le SQL Editor de Supabase, puis cliquez sur « Actualiser ».</div>'
        : `<div class="msg err">${esc(e.message)}</div>`;
      return false;
    }
    return true;
  }

  function carteComp(c) {
    const b = brouillons[c.slug] || {}; const val = (k) => (typeof b[k] === 'string' ? b[k] : c[k]) || '';
    const photos = Array.isArray(c.photos) ? c.photos : [];
    return `<details class="carte comp" data-slug="${esc(c.slug)}" ${ouvertes.has(c.slug) ? 'open' : ''}>
      <summary><b>G${c.groupe} · ${esc(c.nom)}</b> <span class="tag">version ${c.version}</span> ${c.publie && c.md.trim() ? '<span class="tag in">publiée</span>' : '<span class="tag">non publiée</span>'}${c.slug === 'regles' ? ' <span class="sous" style="margin:0">(ajoutée à chaque demande)</span>' : ''}</summary>
      <div class="comp-corps">
        <div class="champ"><label for="cs-${esc(c.slug)}">Fiche du groupe : saisie (facultatif si vous la photographiez)</label>
          <textarea id="cs-${esc(c.slug)}" data-k="saisie" rows="5" placeholder="Recopiez ici la fiche « Notre compétence » du groupe…">${esc(val('saisie'))}</textarea></div>
        <div class="ag-copies"><b>Photo de la fiche</b> ${photos.length ? photos.map((f, i) => `<span class="ag-fic">${esc(f.type === 'application/pdf' ? 'PDF' : 'Photo')} ${i + 1} <button type="button" class="lien" data-cvoir="${i}">voir</button><button type="button" class="lien danger" data-cdel="${i}">retirer</button></span>`).join(' ') : '<span class="sous">aucune</span>'}
          <div class="actions"><label class="btn petit sec">Photographier la fiche<input type="file" accept="image/*" capture="environment" data-cup hidden></label>
          <label class="btn petit sec">Téléverser (photo, PDF)<input type="file" accept="image/*,application/pdf" multiple data-cup hidden></label></div></div>
        <div class="actions"><button type="button" class="btn petit" data-propre>${c.version > 1 ? 'Mettre au propre la version 2 avec Claude' : 'Mettre au propre avec Claude'}</button>
          ${c.secours ? '<button type="button" class="btn petit sec" data-secours>Charger la version de secours</button>' : ''}</div>
        <div class="champ"><label for="cm-${esc(c.slug)}">Compétence en Markdown : c'est ce texte que l'Assistant applique</label>
          <textarea id="cm-${esc(c.slug)}" data-k="md" rows="12" class="mono">${esc(val('md'))}</textarea></div>
        <div class="m-comp"></div>
        <div class="actions">
          <button type="button" class="btn petit sec" data-save>Enregistrer</button>
          ${c.publie ? '<button type="button" class="btn petit sec" data-pub="0">Masquer aux rapporteurs</button>' : '<button type="button" class="btn petit" data-pub="1">Enregistrer et publier</button>'}
          ${c.version < 2 ? '<button type="button" class="btn petit sec" data-v2>Passer en version 2</button>' : ''}
        </div>
        ${c.md_v1 ? `<details class="sous"><summary>Voir la version 1</summary><div class="lecture">${md(c.md_v1)}</div></details>` : ''}
      </div></details>`;
  }

  function quotas() {
    const gs = D.groupes.filter(g => D.participants.some(p => p.groupe_id === g.id));
    return `<div class="carte"><h3 style="margin-top:0">Demandes à l'Assistant aujourd'hui</h3>
      <table class="tab"><thead><tr><th>Groupe</th><th>Utilisées</th><th></th></tr></thead><tbody>
      ${gs.map(g => { const q = QT.find(x => x.groupe_id === g.id) || { utilises: 0, bonus: 0 };
        return `<tr><td>${esc(g.nom)}</td><td>${q.utilises} / ${QUOTA + (q.bonus || 0)}</td><td><button type="button" class="btn petit sec" data-bonus="${g.id}">+5 demandes</button></td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  function echanges() {
    const liste = ECH.filter(e => tousEch || e.envoye);
    const gs = D.groupes.filter(g => liste.some(e => e.groupe_id === g.id));
    const der = (e) => [...(e.messages || [])].reverse().find(m => m.role === 'assistant');
    return `<div class="carte"><h3 style="margin-top:0">Résultats envoyés par les rapporteurs</h3>
      <div class="actions"><label class="sous" style="margin:0"><input type="checkbox" id="ech-tous" ${tousEch ? 'checked' : ''}> Voir aussi les échanges non envoyés</label></div>
      ${gs.length ? gs.map(g => `<h4>${esc(g.nom)}</h4>${liste.filter(e => e.groupe_id === g.id).map(e => `<div class="ech-ligne">
          <span class="tag">${esc(nomC(e.competence))}</span> ${e.envoye ? '<span class="tag in">envoyé ' + esc(heure(e.envoye_at || e.updated_at)) + '</span>' : '<span class="tag">non envoyé</span>'}
          <span class="sous" style="margin:0">${esc((e.titre || '').slice(0, 70))}</span>
          <span class="actions" style="margin:0;display:inline-flex">${der(e) ? `<button type="button" class="btn petit" data-projeter="${e.id}">Projeter</button><button type="button" class="btn petit sec" data-ecop="${e.id}">Copier</button>` : ''}<button type="button" class="lien danger" data-edel="${e.id}">supprimer</button></span></div>`).join('')}`).join('')
        : '<p class="sous">Aucun résultat envoyé pour le moment. Les rapporteurs cliquent sur « Envoyer au formateur » sous une réponse.</p>'}</div>`;
  }

  function projeter(e) {
    const o = document.createElement('div'); o.className = 'projection';
    o.innerHTML = `<div class="proj-barre"><b>${esc(nomG(e.groupe_id))} · ${esc(nomC(e.competence))}</b><button type="button" class="btn petit sec" data-fermer>Fermer (Échap)</button></div>
      <div class="proj-corps">${(e.messages || []).map(m => m.role === 'assistant' ? `<div class="as-bulle as-ia">${md(m.texte)}</div>` : `<div class="as-bulle as-moi"><div class="as-texte">${esc(m.texte || '(pièce jointe)')}</div></div>`).join('')}</div>`;
    const fermer = () => { o.remove(); document.removeEventListener('keydown', k); };
    const k = (ev) => { if (ev.key === 'Escape') fermer(); };
    document.addEventListener('keydown', k); $('[data-fermer]', o).onclick = fermer;
    document.body.append(o); if (o.requestFullscreen) o.requestFullscreen().catch(() => {});
  }

  function vue() {
    const z = sec(); if (!z) return;
    const nPub = C.filter(c => c.publie && c.md.trim()).length;
    z.innerHTML = `<div class="carte"><h3 style="margin-top:0">Assistant PHI : les compétences des groupes</h3>
        <p class="sous" style="margin-top:0">Pour chaque groupe, photographiez ou saisissez sa fiche, cliquez sur « Mettre au propre avec Claude », relisez, puis publiez. Les rapporteurs ne voient que les compétences publiées (${nPub}/6 publiées). « Règles communes » s'ajoute toute seule à chaque demande.</p>
        <div class="actions"><button type="button" class="btn petit ${OUV ? 'sec' : ''}" id="c-ouv">${OUV ? 'Fermer le téléchargement pour les inscrits' : 'Ouvrir le téléchargement de Assistant-PHI.md aux inscrits'}</button>
          <button type="button" class="btn petit sec" id="c-dl">Télécharger Assistant-PHI.md</button><button type="button" class="btn petit sec" id="c-zip">Télécharger pour Claude (.zip)</button></div>
        <div id="m-cglob"></div></div>
      ${C.map(carteComp).join('')}
      <div class="grille2" style="display:grid;gap:var(--space-lg)">${quotas()}${echanges()}</div>`;
    brancher(z);
  }

  // Même assemblage que la fonction serveur (téléchargement du formateur, même si rien n'est encore ouvert aux inscrits).
  function assembler() {
    const pub = C.filter(c => c.publie && c.md.trim());
    const ordre = [...pub.filter(c => c.slug === 'regles'), ...pub.filter(c => c.slug !== 'regles').sort((a, b) => a.ordre - b.ordre)];
    return `---\nname: assistant-phi\ndescription: Assistant de veille en santé publique. À utiliser pour remplir une fiche signal, extraire un tableau à partir d'articles, classer et prioriser des signaux, traduire une source (arabe, darija, anglais, espagnol) ou vérifier une réponse de l'IA.\n---\n\n# Assistant PHI\n\nÉcrit par les six groupes de la formation PHI et IA, Rabat, décembre 2026.\n\nTu es l'assistant d'une cellule de veille. Choisis la compétence qui correspond à la demande. Si tu hésites, demande laquelle utiliser. Applique toujours les règles communes.\n`
      + ordre.map(c => '\n' + c.md.trim().replace(/^(#{1,5})\s/gm, '#$1 ') + '\n').join('');
  }

  function brancher(z) {
    $$('details.comp', z).forEach(d => d.addEventListener('toggle', () => { d.open ? ouvertes.add(d.dataset.slug) : ouvertes.delete(d.dataset.slug); }));
    $('#c-ouv', z).onclick = async () => { try { await API.setSetting('assistant_md_ouvert', !OUV); D.settings.assistant_md_ouvert = !OUV; OUV = !OUV; vue(); } catch (e) { message($('#m-cglob'), 'err', e.message); } };
    $('#c-dl', z).onclick = () => telecharger('Assistant-PHI.md', assembler());
    $('#c-zip', z).onclick = () => telecharger('assistant-phi.zip', zip([{ nom: 'assistant-phi/SKILL.md', data: assembler() }]));
    $$('details.comp', z).forEach(d => {
      const slug = d.dataset.slug; const c = C.find(x => x.slug === slug); const m = $('.m-comp', d);
      const lire = () => ({ saisie: $('[data-k="saisie"]', d).value, md: $('[data-k="md"]', d).value });
      $$('textarea[data-k]', d).forEach(t => t.addEventListener('input', () => { brouillons[slug] = lire(); }));
      const enregistrer = async (extra, msg) => {
        try { await API.saveCompetence(slug, Object.assign(lire(), extra || {})); delete brouillons[slug]; ouvertes.add(slug); await recharger(); message($('.m-comp', $(`details.comp[data-slug="${slug}"]`)), 'ok', msg); }
        catch (e) { message(m, 'err', e.message); }
      };
      $('[data-save]', d).onclick = () => enregistrer(null, 'Enregistré.');
      $('[data-pub]', d).onclick = (ev) => {
        const pub = ev.currentTarget.dataset.pub === '1';
        if (pub && !lire().md.trim()) return message(m, 'err', 'La compétence en Markdown est vide : mettez la fiche au propre ou chargez la version de secours.');
        enregistrer({ publie: pub }, pub ? 'Publiée : les rapporteurs peuvent la choisir.' : 'Masquée aux rapporteurs.');
      };
      if ($('[data-v2]', d)) $('[data-v2]', d).onclick = (ev) => {
        const b = ev.currentTarget; if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Confirmer : la version 1 est archivée'; return; }
        enregistrer({ md_v1: lire().md || c.md, version: 2, saisie: '' }, 'Version 2 : saisissez ou photographiez les changements du groupe, puis « Mettre au propre ». La version 1 reste publiée tant que vous ne publiez pas la nouvelle.');
      };
      if ($('[data-secours]', d)) $('[data-secours]', d).onclick = () => { $('[data-k="md"]', d).value = c.secours; brouillons[slug] = lire(); message(m, 'ok', 'Version de secours chargée : relisez puis « Enregistrer et publier ».'); };
      $('[data-propre]', d).onclick = async (ev) => {
        const b = ev.currentTarget; b.disabled = true; message(m, 'info', 'Claude met la fiche au propre (environ 30 secondes)…');
        try { await API.saveCompetence(slug, { saisie: lire().saisie }); const r = await API.mettreAuPropre(slug);
          brouillons[slug] = { saisie: lire().saisie, md: r.md }; ouvertes.add(slug); await recharger();
          message($('.m-comp', $(`details.comp[data-slug="${slug}"]`)), 'ok', 'Fiche mise au propre : relisez, corrigez si besoin, puis « Enregistrer et publier ».'); }
        catch (e) { message(m, 'err', e.message); b.disabled = false; }
      };
      $$('[data-cup]', d).forEach(inp => inp.onchange = async () => {
        const fichiers = [...inp.files]; inp.value = ''; const photos = Array.isArray(c.photos) ? [...c.photos] : [];
        try { for (const f of fichiers) { message(m, 'info', 'Envoi…'); photos.push(await API.uploadCompetence(slug, await reduire(f))); }
          await API.saveCompetence(slug, { photos, saisie: lire().saisie }); ouvertes.add(slug); await recharger(); }
        catch (e) { message(m, 'err', e.message); }
      });
      $$('[data-cvoir]', d).forEach(b => b.onclick = async () => { try { window.open(await API.lienCopie(c.photos[Number(b.dataset.cvoir)].path), '_blank', 'noopener'); } catch (e) { message(m, 'err', e.message); } });
      $$('[data-cdel]', d).forEach(b => b.onclick = async () => {
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'confirmer ?'; return; }
        const photos = [...c.photos]; const [f] = photos.splice(Number(b.dataset.cdel), 1);
        try { await API.deleteCopie(f.path); await API.saveCompetence(slug, { photos }); ouvertes.add(slug); await recharger(); } catch (e) { message(m, 'err', e.message); }
      });
    });
    $$('[data-bonus]', z).forEach(b => b.onclick = async () => {
      const q = QT.find(x => x.groupe_id === b.dataset.bonus) || { utilises: 0, bonus: 0 };
      b.disabled = true; try { await API.saveQuota(b.dataset.bonus, jourIso(), { utilises: q.utilises || 0, bonus: (q.bonus || 0) + 5 }); await recharger(); } catch (e) { b.disabled = false; alert(e.message); }
    });
    if ($('#ech-tous', z)) $('#ech-tous', z).onchange = (ev) => { tousEch = ev.target.checked; vue(); };
    $$('[data-projeter]', z).forEach(b => b.onclick = () => projeter(ECH.find(e => e.id === b.dataset.projeter)));
    $$('[data-ecop]', z).forEach(b => b.onclick = () => { const e = ECH.find(x => x.id === b.dataset.ecop); const der = [...e.messages].reverse().find(m => m.role === 'assistant'); copier(der ? der.texte : '', b); });
    $$('[data-edel]', z).forEach(b => b.onclick = async () => {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'confirmer la suppression ?'; return; }
      try { await API.deleteEchange(b.dataset.edel); await recharger(); } catch (e) { alert(e.message); }
    });
  }

  async function recharger() { if (await charger()) vue(); }
  window.Competences = { rendre(d) { D = d; recharger(); } };
})();
