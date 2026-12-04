/* Page Installations : installations Crosswind (cadran + appli) par pays et par ville (administrateurs seulement ; le serveur le vérifie aussi). */
(function () {
  "use strict";
  var E = window.Espace, esc = E.esc, $ = function (s) { return document.querySelector(s); };
  var S = E.exigerConnexion(); if (!S) return;
  if (!S.user.admin) { location.replace("./"); return; }
  E.enTete({ actif: "installations" }); E.piedDePage();

  var donnees = null, aeroports = {}, prefixes = {};
  var nomPays = (function () {
    try { var dn = new Intl.DisplayNames(["fr"], { type: "region" }); return function (c) { try { return dn.of(c) || c; } catch (e) { return c; } }; }
    catch (e) { return function (c) { return c; }; }
  })();
  var nb = function (x) { return Number(x || 0).toLocaleString("fr-FR"); };

  function debutSemaine(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x.getTime(); }
  function debutMois(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(1); return x.getTime(); }

  function afficher() {
    if (!donnees) return;
    var sansLu = $("#sans-lu").checked, now = donnees.maintenant || Date.now(), j1 = now - 86400000;
    var sem = debutSemaine(now), mois = debutMois(now);
    var lignes = [];
    donnees.montres.forEach(function (m) {
      var a = m[0] ? aeroports[m[0]] : null, pays = a ? a[1] : (m[0] ? (prefixes[m[0].slice(0, 2)] || "") : ""), ville = a ? a[0] : "Lieu inconnu";
      if (sansLu && pays === "LU") return;
      lignes.push({ code: m[0], produit: m[1], cree: m[2], vu: m[3], pays: pays, ville: ville });
    });
    var cSem = 0, cMois = 0, groupes = {};
    lignes.forEach(function (l) {
      if (l.cree >= sem) cSem++;
      if (l.cree >= mois) cMois++;
      var kp = l.pays || "~", kv = l.pays ? l.ville + "|" + l.code : "?";
      var g = groupes[kp] || (groupes[kp] = {});
      var v = g[kv] || (g[kv] = { ville: l.pays ? l.ville : "Lieu inconnu", code: l.pays ? l.code : "", face: 0, app: 0, actif: 0 });
      v[l.produit]++;
      if (l.vu >= j1 && l.cree < j1) v.actif++;
    });
    var h = '<div class="chiffres">' +
      '<div class="carte"><b>' + nb(cSem) + '</b><span>cette semaine (depuis lundi)</span></div>' +
      '<div class="carte"><b>' + nb(cMois) + '</b><span>ce mois</span></div>' +
      '<div class="carte"><b>' + nb(lignes.length) + '</b><span>au total depuis le 26/11</span></div></div>';
    var pays = Object.keys(groupes).sort(function (a, b) {
      if (a === "~") return 1; if (b === "~") return -1;
      return nomPays(a).localeCompare(nomPays(b), "fr");
    });
    var tot = { face: 0, app: 0, actif: 0 };
    var corps = pays.map(function (p) {
      var villes = Object.keys(groupes[p]).map(function (k) { return groupes[p][k]; })
        .sort(function (a, b) { return a.ville.localeCompare(b.ville, "fr"); });
      var s = { face: 0, app: 0, actif: 0 };
      villes.forEach(function (v) { s.face += v.face; s.app += v.app; s.actif += v.actif; });
      tot.face += s.face; tot.app += s.app; tot.actif += s.actif;
      return '<tr class="pays"><td colspan="2">' + esc(p === "~" ? "Pays inconnu" : nomPays(p)) + '</td><td class="n">' + nb(s.face) + '</td><td class="n">' + nb(s.app) +
        '</td><td class="n">' + nb(s.face + s.app) + '</td><td class="n">' + nb(s.actif) + '</td></tr>' +
        villes.map(function (v) {
          return '<tr><td>' + esc(v.ville) + '</td><td class="code">' + esc(v.code) + '</td><td class="n">' + nb(v.face) + '</td><td class="n">' + nb(v.app) +
            '</td><td class="n">' + nb(v.face + v.app) + '</td><td class="n">' + nb(v.actif) + '</td></tr>';
        }).join("");
    }).join("");
    h += '<div class="carte"><div class="defile"><table class="liste"><thead><tr><th>Pays / ville</th><th>OACI</th><th class="n">Cadran</th><th class="n">Appli</th><th class="n">Total</th><th class="n">Actif 24 h</th></tr></thead><tbody>' +
      corps + '<tr class="total"><td colspan="2">Total</td><td class="n">' + nb(tot.face) + '</td><td class="n">' + nb(tot.app) + '</td><td class="n">' + nb(tot.face + tot.app) +
      '</td><td class="n">' + nb(tot.actif) + '</td></tr></tbody></table></div></div>';
    $("#contenu").innerHTML = h;
  }

  $("#sans-lu").addEventListener("change", afficher);
  Promise.all([
    E.api("stats.installations", {}),
    fetch("../aviator/airports.json").then(function (r) { return r.json(); }).catch(function () { return []; })
  ]).then(function (res) {
    // Pays le plus fréquent pour chaque préfixe OACI à deux lettres : sert aux terrains absents de la liste (ex. GMMC → Maroc)
    var compte = {};
    (res[1] || []).forEach(function (a) {
      aeroports[a[0]] = [a[2], a[3]];
      var p = a[0].slice(0, 2), c = compte[p] || (compte[p] = {}); c[a[3]] = (c[a[3]] || 0) + 1;
    });
    Object.keys(compte).forEach(function (p) { var c = compte[p]; prefixes[p] = Object.keys(c).sort(function (x, y) { return c[y] - c[x]; })[0]; });
    donnees = res[0];
    afficher();
  }).catch(function (e) { $("#err").textContent = e.message || "Erreur."; $("#err").hidden = false; });
})();
