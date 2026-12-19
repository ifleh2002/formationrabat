/* Répartition équilibrée des participants en groupes (espace formateur).
 * Critères, du plus fort au plus faible :
 *   1. régions différentes dans un même groupe ;
 *   2. structures différentes dans un même groupe ;
 *   3. moyenne des groupes proche au diagnostic initial (note /20) ;
 *   4. usage de l'IA (réponse « fréquence » du profil) équilibré entre groupes.
 * Méthode : distribution « en serpentin » par score, puis échanges successifs entre groupes
 * tant qu'ils réduisent le coût ; plusieurs essais, le meilleur est gardé.
 */
(function () {
  const POIDS = { region: 10, structure: 6, score: 1, ia: 4 };

  function repartir(personnes, k, essais = 30) {
    // personnes : [{ id, region, structure, score (/20 ou null), ia (0..3 ou null) }]
    const n = personnes.length;
    if (!n || k < 1) return { groupes: [], cout: 0 };
    const moy = (a) => { const v = a.filter((x) => x !== null && x !== undefined); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
    const mScore = moy(personnes.map((p) => p.score)) ?? 10;
    const mIA = moy(personnes.map((p) => p.ia)) ?? 1.5;
    const P = personnes.map((p) => ({ ...p, s: p.score ?? mScore, i: p.ia ?? mIA,
      r: (p.region || '').trim().toLowerCase(), st: (p.structure || '').trim().toLowerCase() }));

    const paires = (g, cle) => { const c = new Map(); let x = 0; g.forEach((p) => { if (!p[cle]) return; const v = c.get(p[cle]) || 0; x += v; c.set(p[cle], v + 1); }); return x; };
    const coutGroupe = (g) => {
      if (!g.length) return 0;
      const ms = g.reduce((a, p) => a + p.s, 0) / g.length, mi = g.reduce((a, p) => a + p.i, 0) / g.length;
      return POIDS.region * paires(g, 'r') + POIDS.structure * paires(g, 'st')
        + POIDS.score * (ms - mScore) ** 2 * g.length + POIDS.ia * (mi - mIA) ** 2 * g.length;
    };
    const cout = (G) => G.reduce((a, g) => a + coutGroupe(g), 0);

    let meilleur = null, meilleurCout = Infinity;
    for (let e = 0; e < essais; e++) {
      // serpentin par score (avec un peu de hasard pour varier les essais)
      const tri = P.slice().sort((a, b) => (b.s + Math.random() * 1.5) - (a.s + Math.random() * 1.5));
      const G = Array.from({ length: k }, () => []);
      tri.forEach((p, idx) => { const tour = Math.floor(idx / k), pos = idx % k; G[tour % 2 ? k - 1 - pos : pos].push(p); });
      // échanges améliorants
      const c = G.map(coutGroupe);
      let ameliore = true, tours = 0;
      while (ameliore && tours++ < 200) {
        ameliore = false;
        for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) {
          for (let i = 0; i < G[a].length; i++) for (let j = 0; j < G[b].length; j++) {
            const x = G[a][i], y = G[b][j];
            G[a][i] = y; G[b][j] = x;
            const ca = coutGroupe(G[a]), cb = coutGroupe(G[b]);
            if (ca + cb < c[a] + c[b] - 1e-9) { c[a] = ca; c[b] = cb; ameliore = true; }
            else { G[a][i] = x; G[b][j] = y; }
          }
        }
      }
      const total = cout(G);
      if (total < meilleurCout) { meilleurCout = total; meilleur = G.map((g) => g.slice()); }
    }
    return {
      cout: meilleurCout,
      groupes: meilleur.map((g) => ({
        ids: g.map((p) => p.id),
        score: moy(g.map((p) => p.score)),
        ia: moy(g.map((p) => p.ia)),
        regionsDoublons: paires(g, 'r'),
        structuresDoublons: paires(g, 'st'),
      })),
    };
  }

  if (typeof module !== 'undefined') module.exports = { repartir };
  else window.Repartition = { repartir };
})();
