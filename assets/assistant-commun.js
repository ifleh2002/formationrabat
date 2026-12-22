// Outils communs de l'Assistant PHI (page des inscrits et onglet « Compétences » du formateur).
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enLigne = (x) => x.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');

  // Markdown simple (titres, listes, gras, tableaux) : tout est échappé avant la mise en forme.
  function md(t) {
    const l = esc(t).split('\n'); const out = []; let i = 0;
    const cellules = (x) => x.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    while (i < l.length) {
      const x = l[i];
      if (/^\s*\|.*\|\s*$/.test(x) && i + 1 < l.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(l[i + 1]) && l[i + 1].includes('-')) {
        const tete = cellules(x); i += 2; const lignes = [];
        while (i < l.length && /^\s*\|.*\|\s*$/.test(l[i])) lignes.push(cellules(l[i++]));
        out.push(`<div class="tab-md"><table><thead><tr>${tete.map((c) => `<th>${enLigne(c)}</th>`).join('')}</tr></thead><tbody>${lignes.map((r) => `<tr>${r.map((c) => `<td>${enLigne(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if (/^---+\s*$/.test(x)) out.push('<hr>');
      else if (/^#{1,6}\s/.test(x)) out.push(`<h4>${enLigne(x.replace(/^#+\s*/, ''))}</h4>`);
      else if (/^\s*[-*•]\s+/.test(x)) out.push(`<li>${enLigne(x.replace(/^\s*[-*•]\s+/, ''))}</li>`);
      else if (/^\s*\d+[.)]\s+/.test(x)) out.push(`<li class="num">${enLigne(x.replace(/^\s*/, ''))}</li>`);
      else if (x.trim()) out.push(`<p>${enLigne(x)}</p>`);
      i++;
    }
    return out.join('').replace(/(<li(?: class="num")?>.*?<\/li>)+/g, (m) => `<ul class="md-liste">${m}</ul>`);
  }

  const enBase64 = (blob) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => ko(new Error('Fichier illisible.')); r.readAsDataURL(blob); });
  // Photo réduite à 1600 px en JPEG ; PDF gardé tel quel (6 Mo au plus).
  const reduire = (file) => new Promise((ok, ko) => {
    if (file.type === 'application/pdf') return file.size > 6 * 1024 * 1024 ? ko(new Error('PDF trop lourd (6 Mo au plus).')) : ok(file);
    if (!/^image\//.test(file.type)) return ko(new Error('Choisissez une photo ou un PDF.'));
    const img = new Image(); const u = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(u); const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => b ? ok(b) : ko(new Error('Photo illisible.')), 'image/jpeg', 0.85); };
    img.onerror = () => { URL.revokeObjectURL(u); ko(new Error('Photo illisible (réglez l\'appareil photo sur JPEG ou faites une capture d\'écran).')); };
    img.src = u;
  });

  // Archive .zip sans compression (format « stored »), pour installer la compétence dans Claude : assistant-phi/SKILL.md.
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(fichiers) {
    const enc = new TextEncoder(); const parts = []; const central = []; let pos = 0;
    const d = new Date(); const heure = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); const jour = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const f of fichiers) {
      const nom = enc.encode(f.nom); const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data; const crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, heure, 2], [12, jour, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, nom.length, 2], [28, 0, 2]]
        .forEach(([o, v, n]) => n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
      const c = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, heure, 2], [14, jour, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, nom.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, pos, 4]]
        .forEach(([o, v, n]) => n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
      parts.push(new Uint8Array(h.buffer), nom, data); central.push(new Uint8Array(c.buffer), nom);
      pos += 30 + nom.length + data.length;
    }
    const taille = central.reduce((s, x) => s + x.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, fichiers.length, 2], [10, fichiers.length, 2], [12, taille, 4], [16, pos, 4], [20, 0, 2]]
      .forEach(([o, v, n]) => n === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true));
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }
  function telecharger(nom, contenu, type) {
    const blob = contenu instanceof Blob ? contenu : new Blob([contenu], { type: type || 'text/markdown;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nom; document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  async function copier(texte, bouton) {
    try { await navigator.clipboard.writeText(texte); }
    catch (e) { const t = document.createElement('textarea'); t.value = texte; document.body.append(t); t.select(); try { document.execCommand('copy'); } catch (x) { /* rien */ } t.remove(); }
    if (bouton) { const l = bouton.textContent; bouton.textContent = 'Copié'; setTimeout(() => { bouton.textContent = l; }, 1500); }
  }
  window.PhiAssistant = { md, enBase64, reduire, zip, telecharger, copier };
})();
