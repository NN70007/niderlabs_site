/**
 * Espace d'administration — serveur (Google Apps Script)
 * ------------------------------------------------------
 * Ce script est rattaché à une feuille Google Sheets PRIVÉE « <Nom du site> – Base (privée) »
 * (compte jb@niedercorn.com, partagée avec personne). Il est le seul point d'accès aux données :
 * chaque demande doit porter une session valide, obtenue soit par connexion Google (jeton vérifié
 * auprès de Google), soit par un code envoyé par e-mail.
 *
 * Ce fichier ne contient AUCUNE donnée ni AUCUNE clé : il peut être publié sans risque et sert tel quel
 * à plusieurs sites. Ce qui change d'un site à l'autre est rangé dans les Propriétés du script :
 *   SITE_NOM          nom du site (e-mails, sauvegardes)            ex. NiderLabs
 *   GITHUB_REPO       dépôt du site                                ex. NN70007/niderlabs_site
 *   GITHUB_TOKEN      jeton GitHub « fine-grained » limité à ce dépôt (Contents : lecture et écriture)
 *   GOOGLE_CLIENT_ID  identifiant OAuth du bouton « Se connecter avec Google » (facultatif)
 *
 * Où vivent les données :
 *   - onglet Acces   : qui peut entrer et avec quels droits (admin, actualites) ;
 *   - onglet Journal : connexions, refus, changements de droits, publications ;
 *   - sessions       : Propriétés du script, clé « s:<empreinte du jeton> » (le jeton n'est jamais stocké en clair) ;
 *   - codes e-mail   : cache du script, empreinte seulement, 10 minutes.
 *
 * Installation : voir INSTALLATION.md à la racine du dépôt.
 */

/* ======================= Réglages ======================= */
var CONFIG = {
  VERSION: '2026-12-04-carte-stations',
  // Adresses qui reçoivent tous les droits au premier lancement de « installer ».
  ADMINS_INITIAUX: ['jb@niedercorn.com'],
  NOM_ADMIN_INITIAL: 'Jean-Baptiste Niedercorn',
  NOM_SITE_DEFAUT: 'Nouveau site',
  FUSEAU: 'Europe/Luxembourg',
  SESSION_JOURS: 30,
  CODE_MINUTES: 10,
  CODE_ESSAIS_MAX: 5,
  CODES_PAR_HEURE_PAR_ADRESSE: 5,
  CODES_PAR_HEURE_TOTAL: 60,
  JOURNAL_AFFICHE: 60,
  SAUV_JOURS: 30,
  // Publication
  ARTICLES_MAX: 1000,
  IMAGE_MAX_OCTETS: 6 * 1024 * 1024,
  // Aviator METAR (montres)
  MONTRE_CODE_MINUTES: 15,
  MONTRE_SESSION_MINUTES: 120,
  MONTRE_MEMO_JOURS: 30, // « Remember this phone »
  MONTRE_ESSAIS_PAR_MINUTE: 30,
  CARTE_JOURS: 30
};

var ONGLETS = {
  Acces: ['Email', 'Nom', 'Admin', 'Actualites', 'Actif', 'Note'],
  Journal: ['Date', 'Qui', 'Action', 'Detail'],
  Montres: ['Id', 'Cle', 'Statut', 'Reglages', 'Rev', 'Version', 'Cree', 'Vu', 'Accepte', 'Carte', 'Pro', 'Vols', 'Compte', 'Tactile', 'Proche', 'Diag', 'Club', 'Equipe', 'Indic'],
  // Crosswind Tactical : équipes (heure H et point de ralliement partagés, saisis sur la page par le chef d'équipe)
  Equipes: ['Code', 'Nom', 'Chef', 'Op', 'H', 'RpLat', 'RpLon', 'RpNom', 'Rev', 'Cree', 'Maj'],
  Aeroports: ['Icao', 'Lat', 'Lon', 'Nom', 'Maj'],
  // Boarding : comptes du site public (adresse e-mail seule)
  Comptes: ['Id', 'Email', 'Cree', 'Vu', 'Vols'],
  // Avis laissés sur les pages publiques (Aviator…)
  Avis: ['Date', 'Produit', 'Type', 'Message', 'Email', 'Page'],
  Messages: ['Date', 'Nom', 'Email', 'Organisation', 'Objet', 'Message', 'Page', 'Langue'],
  // Compteur de visites anonyme des pages publiques : jour, page, téléphone/ordinateur (ni cookie, ni adresse IP, ni identifiant)
  Visites: ['Date', 'Site', 'Page', 'Vues', 'Telephone', 'Ordinateur'],
  Provenances: ['Date', 'Source', 'Vues']
};

/* ======================= Points d'entrée ======================= */
function doGet(e) {
  var p = (e && e.parameter) || {};
  // Diagnostic anonyme (aucun identifiant) : quand chaque montre a été vue pour la dernière fois
  if (p.a === 'diag') {
    var now = Date.now();
    return json_({ ok: true, version: CONFIG.VERSION, montres: lire_('Montres').map(function (m) {
      var o = { v: m.Version, vu_min: Math.round((now - Number(m.Vu)) / 60000), cree_min: Math.round((now - Number(m.Cree)) / 60000), rev: m.Rev, test: /^TEST/.test(m.Id) };
      // Boarding : état anonyme (nombre de vols, départ réglé, raison quand pas d'heure de départ)
      if (/^B/.test(m.Version || '') && p.b === '1') {
        try {
          var b = boardingDe_(m);
          o.b = { vols: b.v.length, tr: !!b.tr, mode: b.tr && b.tr.mode, alertes: (b.ps || []).length,
            l: boardingListe_(b, false).map(function (x) { return { h_avant: x.sd ? Math.round((x.sd - now / 1000) / 3600) : null, lv: !!x.lv, tm: x.tm || null, tw: x.tw || null, apt: x.ola != null }; }) };
        } catch (e) { o.b = { err: String(e) }; }
      }
      return o;
    }) });
  }
  // Cadran vol : vérifie la clé AeroDataBox (onglet config) SANS jamais la renvoyer
  if (p.a === 'vdiag') {
    try { return json_(volDiag_()); }
    catch (err) { console.error(err && err.stack || err); return json_({ ok: false, code: 'serveur' }); }
  }
  // Boarding : passage régulier (GitHub Actions toutes les 10 min) — statuts des vols suivis avec alertes, rappels
  // Boarding : diagnostic de la fiche avion d'un vol suivi (immatriculation, réponse AeroDataBox) — sans données personnelles
  if (p.a === 'adiag') {
    try {
      var n = String(p.n || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), d = String(p.d || '').replace(/[^0-9-]/g, '');
      var rec = JSON.parse(PropertiesService.getScriptProperties().getProperty('bv:' + n + ':' + d) || 'null'), f = rec && rec.f;
      var reg = f && f.rg ? String(f.rg).toUpperCase().replace(/[^A-Z0-9-]/g, '') : '';
      var ac = reg ? JSON.parse(PropertiesService.getScriptProperties().getProperty('ac:' + reg) || 'null') : null;
      var brut = null;
      if (false) {
        var rr = volAppel_('/flights/number/' + n + '/' + d + '?withAircraftImage=false&withLocation=false');
        brut = { code: rr.code, avions: Array.isArray(rr.data) ? rr.data.map(function (l) { return { n: l.number, cs: l.codeshareStatus, ac: l.aircraft || null, st: l.status, dep: l.departure ? { g: l.departure.gate || null, t: l.departure.terminal || null, ck: l.departure.checkInDesk || null, ap: l.departure.airport && l.departure.airport.iata } : null }; }) : null };
      }
      var budget = Number(CacheService.getScriptCache().get('adb:' + Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd')) || 0);
      return json_({ ok: true, vol: !!f, md: f ? f.md : null, rg: reg, ms: f ? f.ms || '' : '', fiche: ac, erreur: reg ? CacheService.getScriptCache().get('acerr:' + reg) : null, brut: brut,
        enr: rec ? { age_min: Math.round((Date.now() / 1000 - rec.t) / 60), abord: f && f.ab ? { clic: f.ab, trouve: f.abm || null, methode: f.abq || '', attente: !!f.abp } : null, alx: rec.alx || null, src: f && f.src, sd: f && f.sd, ed: f && f.ed, hx: f && f.hx, st: f && f.st, g: f && f.g, t: f && f.t, o: f && f.o, tk: f && f.tk, atk: f && f.atk, ald: f && f.ald, ea: f && f.ea, ln: f && f.ln } : null, appels_jour: budget, max: BOARDING.APPELS_JOUR });
    } catch (err) { console.error(err && err.stack || err); return json_({ ok: false, code: 'serveur' }); }
  }
  if (p.a === 'conso') return json_(consoJours_());
  if (p.a === 'abtick') return json_(abordTick_());
  if (p.a === 'adsdiag') {
    if (p.n) { var L = boardingListe_({ v: [{ n: String(p.n), d: String(p.d), o: String(p.o || '') }] }, false)[0] || {}; return json_({ ok: true, st: L.st, cw: L.cw, raw: listeLire_('cw:' + String(p.n) + ':' + String(p.d)).map(function (r) { return [r.k, r.v, new Date(r.t * 1000).toISOString().slice(11, 16), String(r.u).slice(0, 4)]; }), b: L.b, ads: L.ads, tk: L.tk, atk: L.atk, ald: L.ald, hx: L.hx, ala: L.ala, alo: L.alo }); }
    try { CacheService.getScriptCache().remove('ads:' + String(p.h || '').toLowerCase()); return json_({ ok: true, live: adsLive_(p.h), autour: p.la ? adsAutour_(Number(p.la), Number(p.lo), 1).length : null }); }
    catch (err) { return json_({ ok: false, e: String(err && err.message || err).slice(0, 200) }); }
  }
  if (p.a === 'tick') {
    try { return json_(boardingTick_()); }
    catch (err) { console.error(err && err.stack || err); return json_({ ok: false, code: 'serveur' }); }
  }
  if (p.a === 'w') {
    try { return json_(montreAppel_(p)); }
    catch (err) {
      if (err && err.public) return json_({ ok: false, error: err.message, code: err.code || 'refus' });
      console.error(err && err.stack || err);
      return json_({ ok: false, code: 'serveur' });
    }
  }
  return json_({ ok: true, version: CONFIG.VERSION });
}

function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'Requête illisible.', code: 'requete' }); }
  if (!req || typeof req !== 'object' || Array.isArray(req)) return json_({ ok: false, error: 'Requête illisible.', code: 'requete' });
  try {
    return json_(route_(req));
  } catch (err) {
    if (err && err.public) return json_({ ok: false, error: err.message, code: err.code || 'refus' });
    console.error(err && err.stack || err);
    return json_({ ok: false, error: 'Erreur du serveur. Réessayez dans un instant.', code: 'serveur' });
  }
}

function route_(req) {
  var a = String(req.action || '');
  // Actions sans session
  if (a === 'auth.google') return authGoogle_(req.idToken);
  if (a === 'auth.demanderCode') return demanderCode_(req.email);
  if (a === 'auth.verifierCode') return verifierCode_(req.email, req.code);
  // Aviator METAR : page publique niderlabs.com/aviator (pas de compte, code affiché sur la montre)
  if (a === 'aviator.ouvrir') return aviatorOuvrir_(req.code, req.garder === true, req.memo);
  // Appli Aviator METAR (montres sans écran tactile) : liée au cadran, elle en reprend les réglages
  if (a === 'aviator.lier') return aviatorLier_(req.jetonApp, req.memo, req.code, req.garder === true);
  if (a === 'aviator.reprendre') return aviatorReprendre_(req.memo);
  if (a === 'aviator.oublier') return aviatorOublier_(req.memo, req.jeton, req.tous === true);
  if (a === 'aviator.enregistrer') return aviatorEnregistrer_(req.jeton, req.reglages, req.accepte);
  if (a === 'aviator.etat') return aviatorEtat_(req.jeton);
  if (a === 'club.liste') return { ok: true, clubs: Object.keys(CLUBS).map(function (k) { return { id: k, nom: CLUBS[k].nom, ville: CLUBS[k].ville }; }) };
  if (a === 'club.choisir') return clubChoisir_(req.jeton, req.club);
  // Crosswind Tactical (bêta) : indicatif, équipe, heure H et point de ralliement
  if (a === 'tac.etat') return tacEtat_(req.jeton);
  if (a === 'tac.indic') return tacIndic_(req.jeton, req.indic);
  if (a === 'tac.creer') return tacCreer_(req.jeton, req.nom);
  if (a === 'tac.rejoindre') return tacRejoindre_(req.jeton, req.code);
  if (a === 'tac.quitter') return tacQuitter_(req.jeton);
  if (a === 'tac.maj') return tacMaj_(req.jeton, req.op, req.h, req.rp);
  if (a === 'aviator.carte') return aviatorCarte_();
  if (a === 'aviator.aeroport') return aviatorAeroport_(req.icao);
  if (a === 'avis') return avis_(req);
  if (a === 'contact') return contact_(req);
  // Compteur de visites anonyme (toutes les pages publiques de niderlabs.com)
  if (a === 'visite') return visite_(req);
  // Aviator METAR Pro (page expérimentale niderlabs.com/aviator/pro)
  if (a === 'pro.charger') return proCharger_(req.jeton);
  if (a === 'pro.enregistrer') return proEnregistrer_(req.jeton, req.pro);
  if (a === 'pro.briefing') return proBriefing_(req.jeton);
  // Boarding (niderlabs.com/boarding) : même jumelage par code que Aviator
  if (a === 'boarding.charger') return boardingCharger_(req.jeton);
  if (a === 'boarding.ajouter') return boardingAjouter_(req.jeton, req.vol);
  // « I'm on board » : la position du téléphone (une seule fois, non conservée) désigne l'avion le plus proche (ADS-B)
  if (a === 'boarding.signaler') return boardingSignaler_(req.jeton, String(req.n || ''), String(req.d || ''), String(req.k || ''), req.v);
  if (a === 'boarding.files') return boardingFiles_(req.jeton, req.ap);
  if (a === 'boarding.file') return boardingFile_(req.jeton, req.ap, String(req.q || ''), req.m);
  if (a === 'boarding.pasmonavion') return boardingPasMonAvion_(req.jeton, String(req.n || ''), String(req.d || ''));
  if (a === 'boarding.abord') return boardingAbord_(req.jeton, String(req.n || ''), String(req.d || ''), Number(req.la), Number(req.lo));
  // position : compteur anonyme (où, résultat, navigateur), sans session et sans la position
  if (a === 'boarding.loc') return boardingLoc_(String(req.w || ''), String(req.r || ''), String(req.nav || ''));
  if (a === 'boarding.supprimer') return boardingSupprimer_(req.jeton, String(req.n || ''), String(req.d || ''));
  if (a === 'boarding.maison') return boardingMaison_(req.jeton, req.tz);
  if (a === 'boarding.trajet') return boardingTrajet_(req.jeton, req.tr);
  if (a === 'boarding.cle') return boardingCle_();
  if (a === 'boarding.abonner') return boardingAbonner_(req.jeton, req.sub, req.oui);
  // Boarding : comptes par e-mail (code à 6 chiffres), montres liées en option
  if (a === 'boarding.code') return compteCode_(req.email);
  if (a === 'boarding.entrer') return compteEntrer_(req.email, req.code, req.garder === true);
  if (a === 'boarding.reprendre') return boardingReprendre_(req.memo);
  if (a === 'boarding.sortir') return boardingSortir_(req.memo, req.jeton);
  if (a === 'boarding.lier') return compteLier_(req.jeton, req.code);
  if (a === 'boarding.delier') return compteDelier_(req.jeton, String(req.ref || ''));
  if (a === 'boarding.effacer') return compteEffacer_(req.jeton, req.confirme === true);
  // Partage d'un vol : lien public en lecture seule (heure d'arrivée, retard, tapis), sans compte
  if (a === 'boarding.partager') return boardingPartager_(req.jeton, String(req.n || ''), String(req.d || ''), req.p);
  if (a === 'boarding.roule') return boardingRoule_(req.jeton, String(req.n || ''), String(req.d || ''), Number(req.la), Number(req.lo));
  if (a === 'boarding.etape') return boardingEtape_(req.jeton, String(req.n || ''), String(req.d || ''), Number(req.e), req.m);
  if (a === 'boarding.voir') return boardingVoir_(String(req.s || ''));

  // Actions avec session : l'utilisateur est relu dans l'onglet Acces à CHAQUE demande
  var user = userFromToken_(req.token);
  switch (a) {
    case 'auth.deconnexion': return deconnexion_(req.token);
    case 'moi': return { ok: true, user: publicUser_(user) };
    case 'acces.lister': return accesLister_(user);
    case 'acces.enregistrer': return accesEnregistrer_(user, req.personne, req.emailOriginal);
    case 'acces.supprimer': return accesSupprimer_(user, req.email);
    case 'acces.deconnecter': return accesDeconnecter_(user, req.email);
    case 'pub.github': return pubGithub_(user, req.methode, req.chemin, req.corps);
    case 'stats.visites': return statsVisites_(user, req.jours);
    case 'stats.installations': return statsInstallations_(user);
    default: throw refus_('Action inconnue.', 'inconnu');
  }
}

/* ======================= Installation et entretien ======================= */
/** À lancer une fois depuis l'éditeur (et sans risque ensuite : rien n'est dupliqué). */
function installer() {
  var ss = classeur_(true);
  Object.keys(ONGLETS).forEach(function (nom) {
    var sh = ss.getSheetByName(nom) || ss.insertSheet(nom);
    var head = ONGLETS[nom];
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
    // Tout en texte : pas de conversion automatique de dates ou de nombres par Sheets
    sh.getRange(1, 1, Math.max(sh.getMaxRows(), 2), head.length).setNumberFormat('@');
  });
  var acc = lire_('Acces');
  var dejaLa = acc.some(function (r) { return emails_(r.Email).some(function (x) { return CONFIG.ADMINS_INITIAUX.map(norm_).indexOf(x) > -1; }); });
  if (!dejaLa) {
    ajouter_('Acces', { Email: CONFIG.ADMINS_INITIAUX.map(norm_).join('; '), Nom: CONFIG.NOM_ADMIN_INITIAL, Admin: 'oui', Actualites: 'oui', Actif: 'oui', Note: 'Administrateur initial' });
  }
  journal_('installation', 'installation', 'Onglets vérifiés (version ' + CONFIG.VERSION + ')');
  MailApp.getRemainingDailyQuota(); // fait demander l'autorisation d'envoyer des e-mails dès l'installation
  var msg = 'Installation terminée. Feuille : ' + ss.getUrl();
  console.log(msg);
  return msg;
}

/** Supprime les sessions expirées (appelé à chaque connexion ; déclencheur nocturne facultatif). */
function nettoyerSignalements_() {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now() / 1000;
  Object.keys(all).forEach(function (k) {
    if (!/^(cw|q|gl):/.test(k) || /^gl:/.test(k)) return;
    try { var l = JSON.parse(all[k]); if (!l.length || now - Math.max.apply(null, l.map(function (r) { return r.t; })) > 6 * 3600) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}
function nettoyerSessions() {
  try { nettoyerSignalements_(); } catch (e) { console.error(e); }
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties(), now = Date.now(), n = 0;
  Object.keys(all).forEach(function (k) {
    // Boarding : statuts de vols et d'avions de plus de 3 jours
    var bv = /^b[vi]:.*:(\d{4}-\d{2}-\d{2})$/.exec(k);
    if (bv) { if (Date.parse(bv[1] + 'T00:00:00Z') < now - 3 * 86400000) { props.deleteProperty(k); n++; } return; }
    // Boarding : liens de partage expirés, fiches d'avions de plus de 60 jours
    if (k.indexOf('shr:') === 0 || k.indexOf('ac:') === 0) {
      try { var o = JSON.parse(all[k]); if ((o.exp && o.exp * 1000 < now) || (o.t && o.t * 1000 < now - 60 * 86400000)) { props.deleteProperty(k); n++; } } catch (e) { props.deleteProperty(k); n++; }
      return;
    }
    if (k.indexOf('s:') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) { props.deleteProperty(k); n++; } } catch (e) { props.deleteProperty(k); n++; }
  });
  return n + ' session(s) supprimée(s)';
}

/* Déclencheur quotidien (Déclencheurs › Ajouter › sauvegarderEspace › tous les jours, 2 h - 3 h) :
   copie Excel de la feuille privée dans le dossier Drive « Sauvegardes – <Nom du site> », SAUV_JOURS jours conservés.
   Les propriétés du script (clés, sessions) ne sont jamais sauvegardées. En cas d'échec, un e-mail prévient le propriétaire. */
function sauvegarderEspace() {
  var nomSite = nomSite_();
  var prefixe = nomSite + ' - Base - ';
  try {
    var ss = classeur_(false), dossier = dossierSauvegardes_();
    var jour = Utilities.formatDate(new Date(), CONFIG.FUSEAU, 'yyyy-MM-dd');
    var res = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx',
      { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('export refusé (code ' + res.getResponseCode() + ')');
    var nom = prefixe + jour + '.xlsx';
    var memes = dossier.getFilesByName(nom); // une seule copie par jour
    while (memes.hasNext()) memes.next().setTrashed(true);
    var blob = res.getBlob().setName(nom);
    if (!blob.getBytes().length) throw new Error('fichier exporté vide');
    dossier.createFile(blob);
    var limite = Date.now() - CONFIG.SAUV_JOURS * 86400000, it = dossier.getFiles(), retirees = 0;
    while (it.hasNext()) {
      var f = it.next(), n = f.getName();
      if (n.indexOf(prefixe) === 0 && /\d{4}-\d{2}-\d{2}\.xlsx$/.test(n) && f.getDateCreated().getTime() < limite) { f.setTrashed(true); retirees++; }
    }
    PropertiesService.getScriptProperties().setProperty('SAUV_DERNIERE', jour);
    return 'Sauvegarde ' + nom + ' enregistrée (' + retirees + ' ancienne(s) retirée(s)) : ' + dossier.getUrl();
  } catch (e) {
    try {
      MailApp.sendEmail(Session.getEffectiveUser().getEmail(), nomSite + ' : échec de la sauvegarde',
        'La sauvegarde quotidienne de la feuille privée a échoué : ' + (e && e.message || e) + '\n\nDernière sauvegarde réussie : ' + (prop_('SAUV_DERNIERE') || 'aucune') + '.');
    } catch (x) { /* rien d'autre à faire */ }
    throw e;
  }
}
function dossierSauvegardes_() {
  var id = prop_('SAUV_DOSSIER_ID');
  if (id) { try { var d0 = DriveApp.getFolderById(id); if (!d0.isTrashed()) return d0; } catch (e) { /* dossier supprimé : on le recrée */ } }
  var d = DriveApp.createFolder('Sauvegardes – ' + nomSite_());
  PropertiesService.getScriptProperties().setProperty('SAUV_DOSSIER_ID', d.getId());
  return d;
}

/* ======================= Authentification ======================= */
function authGoogle_(idToken) {
  var clientId = prop_('GOOGLE_CLIENT_ID');
  if (!clientId) throw refus_("La connexion Google n'est pas configurée sur ce site. Utilisez le code par e-mail.", 'config');
  if (!idToken || typeof idToken !== 'string' || idToken.length > 5000) throw refus_('Connexion Google invalide.', 'auth');
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw refus_('Connexion Google refusée. Réessayez.', 'auth');
  var info = JSON.parse(res.getContentText());
  var okIss = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  var okVerified = info.email_verified === true || info.email_verified === 'true';
  if (info.aud !== clientId || !okIss || !okVerified || Number(info.exp) * 1000 < Date.now()) {
    throw refus_('Connexion Google refusée. Réessayez.', 'auth');
  }
  var row = accesPour_(info.email);
  if (!row) {
    journal_(norm_(info.email), 'refus', 'Connexion Google sans autorisation');
    throw refus_("Votre compte n'est pas autorisé. Demandez l'accès à l'administrateur du site.", 'non_autorise');
  }
  return ouvrirSession_(row, 'google', info.email);
}

function demanderCode_(email) {
  email = norm_(email);
  // Même réponse que l'adresse soit connue ou non : on ne révèle pas qui a un accès
  var neutre = { ok: true, message: "Si cette adresse est autorisée, un code vient d'y être envoyé." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw refus_('Adresse e-mail invalide.', 'email');
  var cache = CacheService.getScriptCache();
  var nAdr = Number(cache.get('otpn:' + email) || 0), nTot = Number(cache.get('otpn:*') || 0);
  if (nAdr >= CONFIG.CODES_PAR_HEURE_PAR_ADRESSE || nTot >= CONFIG.CODES_PAR_HEURE_TOTAL) throw refus_('Trop de demandes. Réessayez dans une heure.', 'limite');
  cache.put('otpn:' + email, String(nAdr + 1), 3600);
  cache.put('otpn:*', String(nTot + 1), 3600);
  var row = accesPour_(email);
  if (!row) { journal_(email, 'refus', 'Code demandé sans autorisation'); return neutre; }
  // Code tiré d'un UUID (générateur aléatoire sûr de Google) plutôt que de Math.random
  var code = String(100000 + parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 12), 16) % 900000);
  cache.put('otp:' + email, JSON.stringify({ h: hash_(code + '|' + email), essais: 0 }), CONFIG.CODE_MINUTES * 60);
  var prenom = String(row.Nom || '').split(' ')[0];
  var site = nomSite_();
  var corps = 'Bonjour' + (prenom ? ' ' + prenom : '') + ',\n\nVoici votre code de connexion à l’espace d’administration de ' + site + ' : ' + code +
    '\n\nCe code est valable ' + CONFIG.CODE_MINUTES + ' minutes. Si vous n’avez rien demandé, ignorez ce message.\n\n' + site;
  MailApp.sendEmail({ to: email, subject: 'Votre code de connexion : ' + code, body: corps, name: site });
  return neutre;
}

function verifierCode_(email, code) {
  email = norm_(email);
  code = String(code || '').replace(/\D/g, '');
  var cache = CacheService.getScriptCache();
  // Lecture, comptage des essais et consommation du code sous verrou : des essais simultanés ne dépassent pas la limite
  verrou_(function () {
    var raw = cache.get('otp:' + email);
    if (!raw) throw refus_('Code expiré ou inconnu. Demandez un nouveau code.', 'code');
    var o = JSON.parse(raw);
    if (o.essais >= CONFIG.CODE_ESSAIS_MAX) { cache.remove('otp:' + email); throw refus_('Trop d’essais. Demandez un nouveau code.', 'code'); }
    if (hash_(code + '|' + email) !== o.h) {
      o.essais++;
      cache.put('otp:' + email, JSON.stringify(o), CONFIG.CODE_MINUTES * 60);
      throw refus_('Code incorrect.', 'code');
    }
    cache.remove('otp:' + email);
  });
  var row = accesPour_(email);
  if (!row) throw refus_("Votre compte n'est pas autorisé.", 'non_autorise');
  return ouvrirSession_(row, 'code', email);
}

function ouvrirSession_(row, via, loginEmail) {
  try { nettoyerSessions(); } catch (e) { /* sans gravité */ }
  var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  var exp = Date.now() + CONFIG.SESSION_JOURS * 86400000;
  loginEmail = norm_(loginEmail);
  PropertiesService.getScriptProperties().setProperty('s:' + hash_(token), JSON.stringify({ email: loginEmail, exp: exp }));
  journal_(loginEmail, 'connexion', via);
  return { ok: true, token: token, expire: exp, user: publicUser_(userFromRow_(row, loginEmail)) };
}

function deconnexion_(token) {
  PropertiesService.getScriptProperties().deleteProperty('s:' + hash_(String(token || '')));
  return { ok: true };
}

function userFromToken_(token) {
  if (!token || typeof token !== 'string' || token.length > 200) throw refus_('Session expirée. Reconnectez-vous.', 'session');
  var props = PropertiesService.getScriptProperties();
  var key = 's:' + hash_(token), raw = props.getProperty(key);
  if (!raw) throw refus_('Session expirée. Reconnectez-vous.', 'session');
  var s = JSON.parse(raw);
  if (s.exp < Date.now()) { props.deleteProperty(key); throw refus_('Session expirée. Reconnectez-vous.', 'session'); }
  var row = accesPour_(s.email);
  if (!row) { props.deleteProperty(key); throw refus_('Votre accès a été retiré.', 'session'); }
  return userFromRow_(row, s.email);
}

/* ======================= Droits ======================= */
function accesPour_(email) {
  email = norm_(email);
  if (!email) return null;
  var rows = lire_('Acces');
  for (var i = 0; i < rows.length; i++) {
    if (emails_(rows[i].Email).indexOf(email) > -1 && oui_(rows[i].Actif)) return rows[i];
  }
  return null;
}
function emails_(v) {
  var out = [];
  String(v || '').split(/[;,\s]+/).forEach(function (e) { e = norm_(e); if (e && out.indexOf(e) < 0) out.push(e); });
  return out;
}
function cle_(r) { return emails_(r.Email)[0] || ''; }

function userFromRow_(r, loginEmail) {
  var ems = emails_(r.Email), admin = oui_(r.Admin);
  return {
    email: norm_(loginEmail) || ems[0] || '',
    emails: ems,
    cle: ems[0] || '',
    nom: String(r.Nom || ems[0] || ''),
    admin: admin,
    actualites: admin || oui_(r.Actualites)
  };
}
function publicUser_(u) {
  return { email: u.email, emails: u.emails, nom: u.nom, admin: u.admin, actualites: u.actualites };
}
function exigerAdmin_(u) { if (!u.admin) throw refus_("Vous n'avez pas les droits pour gérer les accès.", 'droits'); }

/* ======================= Accès ======================= */
function accesLister_(u) {
  exigerAdmin_(u);
  var personnes = lire_('Acces').map(function (r) {
    var x = userFromRow_(r); delete x.email;
    x.actualites = oui_(r.Actualites); // valeur cochée, indépendamment du droit admin
    x.actif = oui_(r.Actif); x.note = String(r.Note || '');
    return x;
  });
  var journal = lire_('Journal').slice(-CONFIG.JOURNAL_AFFICHE).reverse().map(function (r) {
    return { ts: Number(r.Date) || 0, qui: r.Qui, action: r.Action, detail: r.Detail };
  });
  return { ok: true, personnes: personnes, journal: journal };
}

function accesEnregistrer_(u, p, cleOriginale) {
  exigerAdmin_(u);
  if (!p || typeof p !== 'object') throw refus_('Données invalides.', 'donnees');
  var ems = emails_(p.email);
  if (!ems.length) throw refus_('Indiquez au moins une adresse e-mail.', 'donnees');
  ems.forEach(function (e) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200) throw refus_('Adresse e-mail invalide : ' + e, 'donnees'); });
  if (ems.length > 5) throw refus_('Cinq adresses au maximum par personne.', 'donnees');
  var orig = norm_(cleOriginale);
  var ligne = {
    Email: ems.join('; '), Nom: texte_(p.nom, 80) || ems[0],
    Admin: p.admin === true ? 'oui' : '', Actualites: p.actualites === true ? 'oui' : '',
    Actif: p.actif === false ? 'non' : 'oui', Note: texte_(p.note, 200)
  };
  return verrou_(function () {
    var rows = lire_('Acces');
    var cible = orig ? rows.filter(function (r) { return cle_(r) === orig; })[0] : null;
    if (orig && !cible) throw refus_('Cette personne n’existe plus dans la liste.', 'introuvable');
    if (cible && emails_(cible.Email).indexOf(u.email) > -1 && (!ligne.Admin || ligne.Actif !== 'oui' || ems.indexOf(u.email) < 0)) {
      throw refus_('Vous ne pouvez pas retirer vos propres droits d’administration, ni l’adresse avec laquelle vous êtes connecté.', 'droits');
    }
    var doublon = rows.filter(function (r) { return r !== cible && emails_(r.Email).some(function (e) { return ems.indexOf(e) > -1; }); })[0];
    if (doublon) throw refus_('Une de ces adresses est déjà attribuée à ' + (doublon.Nom || cle_(doublon)) + '.', 'donnees');
    if (cible) majLigne_('Acces', function (r) { return cle_(r) === orig; }, ligne);
    else ajouter_('Acces', ligne);
    journal_(u.email, cible ? 'acces.modifie' : 'acces.ajoute', resumeDroits_(ligne));
    return { ok: true };
  });
}

function accesSupprimer_(u, cle) {
  exigerAdmin_(u);
  cle = norm_(cle);
  return verrou_(function () {
    var cible = lire_('Acces').filter(function (r) { return cle_(r) === cle; })[0];
    if (!cible) return { ok: true };
    if (emails_(cible.Email).indexOf(u.email) > -1) throw refus_('Vous ne pouvez pas supprimer votre propre accès.', 'droits');
    supprimerLignes_('Acces', function (r) { return cle_(r) === cle; });
    fermerSessions_(emails_(cible.Email));
    journal_(u.email, 'acces.supprime', cible.Email);
    return { ok: true };
  });
}

function accesDeconnecter_(u, cle) {
  exigerAdmin_(u);
  cle = norm_(cle);
  var cible = lire_('Acces').filter(function (r) { return cle_(r) === cle; })[0];
  if (!cible) throw refus_('Personne introuvable.', 'introuvable');
  var ems = emails_(cible.Email);
  var n = fermerSessions_(ems);
  journal_(u.email, 'acces.deconnecte', cible.Email + ' — ' + n + ' session(s) fermée(s)');
  return { ok: true, fermees: n, vous: ems.indexOf(u.email) > -1 };
}
function fermerSessions_(ems) {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), n = 0;
  Object.keys(all).forEach(function (k) {
    // Boarding : liens de partage expirés, fiches d'avions de plus de 60 jours
    if (k.indexOf('shr:') === 0 || k.indexOf('ac:') === 0) {
      try { var o = JSON.parse(all[k]); if ((o.exp && o.exp * 1000 < now) || (o.t && o.t * 1000 < now - 60 * 86400000)) { props.deleteProperty(k); n++; } } catch (e) { props.deleteProperty(k); n++; }
      return;
    }
    if (k.indexOf('s:') !== 0) return;
    try { if (ems.indexOf(JSON.parse(all[k]).email) > -1) { props.deleteProperty(k); n++; } } catch (e) { /* ignorée */ }
  });
  return n;
}
function resumeDroits_(l) {
  var d = [];
  if (l.Admin) d.push('admin');
  if (l.Actualites) d.push('actualités');
  return l.Email + ' — ' + (d.join(', ') || 'aucun droit') + (l.Actif !== 'oui' ? ' (désactivé)' : '');
}
function journal_(qui, action, detail) { ajouter_('Journal', { Date: String(Date.now()), Qui: qui, Action: action, Detail: texte_(detail, 500) }); }

/* ======================= Publication sur le site (API GitHub) ======================= */
/* Seuls fichiers accessibles : actualites.json et des images dans assets/.
   Le jeton GitHub reste dans les Propriétés du script, jamais dans le navigateur. */
var FICHIER_ACTUS = 'actualites.json';
var ASSET_RE = /^assets\/[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpe?g|png|webp|gif)$/i;

function pubGithub_(u, methode, chemin, corps) {
  if (!u.actualites) throw refus_("Vous n'avez pas accès à la publication des actualités.", 'droits');
  methode = String(methode || 'GET').toUpperCase();
  if (methode !== 'GET' && methode !== 'PUT') throw refus_('Opération non autorisée.', 'droits');
  chemin = String(chemin || '').split('?')[0].replace(/^\/+/, '');
  if (chemin.indexOf('..') > -1 || chemin.indexOf('\\') > -1) throw refus_('Fichier non autorisé.', 'droits');
  var estActus = chemin === FICHIER_ACTUS, estImage = ASSET_RE.test(chemin);
  if (!estActus && !estImage) throw refus_('Fichier non autorisé : ' + texte_(chemin, 120), 'droits');

  var token = prop_('GITHUB_TOKEN');
  var repo = prop_('GITHUB_REPO');
  if (!token || !repo) throw refus_("La publication n'est pas encore configurée (GITHUB_TOKEN ou GITHUB_REPO manquant dans les Propriétés du script).", 'config');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw refus_('Propriété GITHUB_REPO invalide (format attendu : compte/depot).', 'config');
  var url = 'https://api.github.com/repos/' + repo + '/contents/' + chemin.split('/').map(encodeURIComponent).join('/');
  var opts = {
    method: methode.toLowerCase(), muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'socle-espace-admin' }
  };
  var detail = '';
  if (methode === 'PUT') {
    if (!corps || typeof corps !== 'object' || typeof corps.content !== 'string') throw refus_('Contenu manquant.', 'donnees');
    var contenu = corps.content.replace(/\s/g, '');
    if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(contenu) || !contenu.length) throw refus_('Contenu illisible.', 'donnees');
    if (estActus) verifierActualites_(contenu);
    else verifierImage_(contenu);
    var message = (texte_(corps.message, 160) || ('Mise à jour ' + chemin)) + ' — par ' + u.nom;
    var payload = { message: message, content: contenu };
    if (corps.sha) payload.sha = texte_(corps.sha, 64);
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(payload);
    detail = chemin + ' — ' + message;
  }
  var res = UrlFetchApp.fetch(url, opts);
  var code = res.getResponseCode(), txtRes = res.getContentText(), data;
  try { data = JSON.parse(txtRes); } catch (e) { data = { message: String(txtRes).slice(0, 300) }; }
  if (methode === 'PUT') journal_(u.email, code < 300 ? 'publication' : 'publication.echec', detail + (code < 300 ? '' : ' (' + code + ')'));
  // Seuls les champs utiles repartent vers le navigateur
  var out = { sha: data && data.sha || (data && data.content && data.content.sha) || '', message: code < 300 ? '' : String(data && data.message || '') };
  if (methode === 'GET' && code === 200) out.content = String(data.content || '');
  return { ok: true, status: code, data: out };
}

/** actualites.json : tableau d'articles { id, titre, date AAAA-MM-JJ, texte, image facultative assets/… }. */
function verifierActualites_(b64) {
  var liste;
  try { liste = JSON.parse(Utilities.newBlob(Utilities.base64Decode(b64)).getDataAsString('UTF-8')); }
  catch (e) { throw refus_('Le contenu envoyé n’est pas un fichier JSON valide : publication refusée.', 'donnees'); }
  if (!Array.isArray(liste)) throw refus_('actualites.json doit contenir une liste d’articles.', 'donnees');
  if (liste.length > CONFIG.ARTICLES_MAX) throw refus_('Trop d’articles.', 'donnees');
  var ids = {};
  liste.forEach(function (a, i) {
    var n = 'Article ' + (i + 1) + ' : ';
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw refus_(n + 'format invalide.', 'donnees');
    Object.keys(a).forEach(function (k) { if (['id', 'titre', 'date', 'texte', 'image'].indexOf(k) < 0) throw refus_(n + 'champ inconnu « ' + texte_(k, 30) + ' ».', 'donnees'); });
    if (typeof a.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(a.id)) throw refus_(n + 'identifiant invalide.', 'donnees');
    if (ids[a.id]) throw refus_(n + 'identifiant en double.', 'donnees');
    ids[a.id] = true;
    if (typeof a.titre !== 'string' || !a.titre.trim() || a.titre.length > 300) throw refus_(n + 'titre manquant ou trop long.', 'donnees');
    if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw refus_(n + 'date invalide (AAAA-MM-JJ).', 'donnees');
    if (typeof a.texte !== 'string' || a.texte.length > 50000) throw refus_(n + 'texte invalide ou trop long.', 'donnees');
    if (a.image !== undefined && a.image !== '' && (typeof a.image !== 'string' || !ASSET_RE.test(a.image) || a.image.indexOf('..') > -1)) throw refus_(n + 'image invalide (fichier attendu dans assets/).', 'donnees');
  });
}

/** Image : taille plafonnée et signature réelle du fichier (JPEG, PNG, GIF ou WebP), quelle que soit l'extension. */
function verifierImage_(b64) {
  if (b64.length < 16) throw refus_('Ce fichier n’est pas une image JPEG, PNG, GIF ou WebP.', 'donnees');
  if (b64.length * 3 / 4 > CONFIG.IMAGE_MAX_OCTETS) throw refus_('Image trop volumineuse (6 Mo au plus).', 'donnees');
  var o = Utilities.base64Decode(b64.slice(0, 16)).map(function (b) { return (b + 256) % 256; });
  var txt = function (a, b) { return String.fromCharCode.apply(null, o.slice(a, b)); };
  var ok = (o[0] === 0xFF && o[1] === 0xD8 && o[2] === 0xFF) ||
    (o[0] === 0x89 && txt(1, 4) === 'PNG') ||
    txt(0, 4) === 'GIF8' ||
    (txt(0, 4) === 'RIFF' && txt(8, 12) === 'WEBP');
  if (!ok) throw refus_('Ce fichier n’est pas une image JPEG, PNG, GIF ou WebP.', 'donnees');
}

/* ======================= Aviator METAR : montres ======================= */
/* La montre appelle  GET /exec?a=w&id=<identifiant>&k=<clé>&v=<version>&r=<révision connue>
   - premier appel : la montre est enregistrée (seule l'empreinte de la clé est gardée) ;
   - chaque appel : renvoie le code à 6 chiffres en cours (valable MONTRE_CODE_MINUTES), le statut,
     et les réglages s'ils sont plus récents que la révision connue de la montre.
   La page web échange ce code contre un jeton de courte durée qui permet de lire et d'écrire les réglages. */
// gps : aéroport le plus proche, coché d'office pour une nouvelle montre (le cadran 1.0.4 l'affiche dès l'installation)
// Aéroports 1 à 3 par défaut dans le paquet du cadran 1.0.4 (réglages d'essai de l'auteur, retirés au 1.0.5)
var DEFAUTS_PAQUET = ['ELLX', 'LFSB', 'LSGS'];
// Cadran « Crosswind Club » (versions « K… », bêta) : clubs proposés sur watch.gokyo.lu/club. Logo envoyé à la montre
// sous forme de données (palette de 8 couleurs + plages « couleur, longueur » codées sur l'alphabet ci-dessous),
// en trois tailles selon la largeur d'écran (p ≤ 280 px, m ≤ 420 px, g au-delà). Logo utilisé pour la bêta privée.
var CLUBS = {
  AVIASPORT: { nom: 'Aviasport', ville: 'Luxembourg (ELLX)', ap: 'ELLX', lat: 49.6233, lon: 6.2044,
    c1: 0x3E86CE, c2: 0xFFCD28, c3: 0x0E205A, lv: 1,
    logo: {"p":{"w":70,"h":51,"p":[16052141,16768000,12171104,5277355,2905221,268094,1,0],"d":"7O617461516174617l6171605030200720405072617h61715030033703305071617e607140023F01205071607c60705020013J01306070607Z617040013N015070607X61703000392639014070607V622000330032201A2136013070607T61702000362012201120411041132036003070607S6070200035201120114020104030214121401236004070607Q60704000352011204110411020402141304130122034015070607O6070500134112140204010412240304020402040214011203401627N6101341220412040204620104020401042112034003070607M6070400034201020402010412041211020102011412042221020330150617K6201332012422040211821422010411134002070607K607040003414422111203421112140104121102033015070607A6970013320142040122030473011214030143400306A7B500034163011204255422010211633017C59300033201820425040234050422018340040597130003N4320052050423M0140706101514N0820504M504001627050214150405G42100920425F4051403000306070607060716050014J201001210420104K00305060756171400030504H1200204030200211204H5001507062756170400030405D421400304030201220415E4030005070607A6070605030004F253043224E3000405071607C6170400030504D2045324130204D5030006070617E61500030405B41201B425B4001627F6070500031422742301303134150284131016070607F60706001331850412012031230421833002070607H6070013318432011031130415020172033003070607H607030003320184330211121304150201834005070607H6070500034132014443342504012211433016070607H6201332011201640504750201322122033002070607J60703000341321142041534020142010211234005070607J6201332012221720172213340170607L6070300034122110211D201021122034005070607L62013413204011201A21142034002070607N6070400035132010211020102010211021102213340150617O60702000351420112210211022142035004070607P62013520152210211120142035003070607R620135201G2036002070617S6070500136211B20370020627U607060013822132138013070617W60706030013N014070617Y617040013K025070607b61706030023F024071607e6071604003390220406070617g61725030200920405072607k627261556073617p6279627Q"},"m":{"w":104,"h":76,"p":[16315064,16767744,13090387,6064545,3440839,1984904,267836,0],"d":"7_7_7K61503750607_7M60310F30507_7F6030063243320530507_7A603003304G3004307_7660300230443042314331453003307_73300230460030403243003040314503507_500230483141314330413042304403607y300243324G31403000453002507v60023041304230004431263242304802307t600243003041304230201C21304531423001307r6002443241302018201821423000314230027p600242004430201420135211312015204130003044027n600243300030412015205020112050205020105220163043304301307m0241304131403013205012511120501021105020503010512013204131433001307k02420043201220302050201151201151301020502050315030502014304300413001307i300143300030402013305010511152122050215220502150201021123041304302607g60013046201251105021502010522150105030512130501051102051201230423042027g0241314220132051305010511053205220503011503020502010503051133040324201307e30014430402011205020102052215020503010502150302050201020502051105110511020124130433001607d01304530122051301152105130201A5220305321502011204601307c300146143052201051221C203021503051201151201120453001607b01304520155330205020142615503020502010205312304501307a300145301620513050301320314054413020145110205120102012204530017a013045201730501530405A403020123021503017304501307Y600145301950301220305E403012205030182045027Y3001452019211120405466553012201A30443001607X013044301D2040536150256154301D204501307I023B0145302D405360210720615240302D4530013A02307330015c60200A2050605b0250736002605Z60200C105a605001307560013050605X20100D105Y605001307850315260506O5410200D1020536O54300030607D02504O5320110230200811534O503001307H30015T1202305030062011205R603001607I02615Q13035121022012205Q605001307K30015161506H53301422003051302015536H5161503001307M60345M301820533020135N33507R6001514G53315G21534H5030017U600130605K3J205K605030017U60013050605K1I205J605101307V0130526F532015241630526F524001307V0130425130102B60523015200320142054102B524201307V300144301C54201321032014305260201B204501507V3001451C2060524020122103201330541C20443001607V500145201C544020122003201230405260201C304430017X013044301D605340211123112030405260201D4501307X01304517201420605340312530405360501D204501307X300145201420302015206054423042546050142030201630443001607X6001304430132118205F6020153010203020132045027Z024520122112201620605A6050201620302213304501507Z50014530132011302018205061536150201621112113204530017b01304520143011301A251821302016304501307b500146201320103011201N203020302014304530017d0130453013203012221J211021102013204601307d500146301620502011201F2110301120142046027f02462014213011221B2030113010211630453001507f600130462015201130201131103020102210231020302115304601307h50014720162112302010502010302030112010301121153046027j30014730152030201122301122113020301720473001507k02473020182311213012201720473001307m0248201A201122192030473001307n60024830201M2030483001307p60024930201I2030493001307r60024B30211B20314A3001307u3001304D3223324D02307w30024Y3002607y6002304U3002307_703002304Q3003607_733003304L3003507_773004304F3004507_7B503006370630607_7G60310D31607_7N61513350617_7_7_7-"},"g":{"w":122,"h":89,"p":[16315326,16767488,13418575,5343149,3440584,2116743,202824,0],"d":"7_7_7n6253627_7f6050300E31607_7X60300M3050607_7Q603005324A3206507_7M603004304K3104307_7I60300330453141314531463004307_7F3003304630003041324330004131463003507_7B50033049314132433141314131443003607_7830023043324431413144304231413000304503507_756003450030004A3344314131473002307_73500230423141310030423122162231423045304303607_7030023043013041304131201G213045324303607-300245334130201M203043300032423002607y3002423142304130201520132052125021162041310030443002607w3002433001304130201620502012513050301020522016203041304230423002607u5002450030413014201220511251105030105120511020302014204300304330027t60024131423041201420502011205120115130201151105110531530403141314130027s02430030423020135030105111205211205220105120503020502030502015304330004202307q0230440030403013201051102050201020503050201220503020532051105120102030132041314402507o5002453040301330502150201051102053105030105030205030225021503011521320403041314130027o02423140304030142051205110512010532051305031502011511051201051305030132041300031413001307m30013043300030401320125320105030105030105120522051112050201050301051201051143040324302607k60024530402012305120115310512050301021112011211120503051215120512150133040304430027k02472014531152215030211C5230205430102051134702507i5002463015205320105210201G22512050302011205212204630027i024720165130522050301522332115205021502011205130502012304602507g600246301852305114213041544230201551115220102013204630027g300130461920503010211330415B40302013503010513018304602607f0246201A5120132030405F4030132051301920463001307e500130461C502012204056645640301350301B3046027e30013045301G2040546A55301G204602607L6H0246201F204054612203216254301G30453001306G743002300C3246302E30405361210920615340302F3046310C3003607360025i61200C2050605h6003750230605f61100E1020605f60500250760230615d60210F1050605d61023078300130506Y53602010200F1160536Y503002507B60345a11200F1120605Y3450607G6002504T5320112002305020091260524T5030027L0250605W20120351200720125X6002507L6002615V1320002001305121032013205V603001307N600250625S15220020522314205R633001307Q50300031516N5317235330201420536N51300130607V300130504K5412273056211120534L5002607Z500130605P305L205O6050027a50013050605O2M305N6150027a50013051615M201L5N615030027a60013040516J533017251620536J5240027b024130532E5060524016210221163053602E54413001307b0245301E20605330152103211420405260501E20453001307b0246201E615240201420042114305360201E30453001507b30013045201E2060534020132004211330405260501F4602607b50013045301F506053402012210321112030405360201E2046027c6002461G61534030201124122030405360201F30453001307d02462018201520605440312730405460501G30453001507d30013045301620502016206154413540556050152050182046027e60024620142050201820615G6150163010203016304530027f0246301320501C50615D6120175022301420463001507f300130462013301350182050615862201A50201030143046027h02463017502010201820506850201820501220301420463001307h30013046201550201030201B261A223018304602607i0247142110302011201R203020311630463001307j300130463014205020123010201N20112050102114204702607k024720195030201L2010211120301520473001307l30013047201620511231201E201121105020183047027n02304720142311203010201021192031201150113017304702507n60024820152111205020113050102050112031112110501120302116304730027p300248201850102011203010305011301021102030103020112116304730027r0230482017302012241120503020115010211820304802507s023048301720122150211122301120302018204902307t6002304830201A2311205030201C304902307v6002304930201T204A037x5002304A30201P20304A037z6002304B30201K21304B02307_6002304C31201E21304C3002307_7160034F3128324E3002307_743002304f03507_7650034c30037_7A3002304Y3003507_7C5003314T3003307_7G5004304O310330607_7J5005314H310430607_7N6030063344330630507_7T60300K30507_7a605031093150607_7_7_7_7_7_7X"}} }
};
var REGL_DEF = { icao: 'ELLX', rwy: 0, icao2: '', rwy2: 0, icao3: '', rwy3: 0, gps: true, xwLim: 15, pUnit: 0, wUnit: 0, magVar: 0, dateFmt: 0 };
var STATUTS = ['beta', 'gratuit', 'premium'];
// Pays où l'altimètre est donné en inHg (METAR « A2992 ») : États-Unis et territoires, Canada, Mexique, Japon.
// Les États-Unis écrivent aussi la date mois-jour.
function regionInHg_(icao) { return /^(K|P[A-Z]|TJ|TI|C[YZ]|MM|RJ|RO)/.test(String(icao || '')); }
function regionUS_(icao) { return /^(K|P[A-Z]|TJ|TI)/.test(String(icao || '')); }
// Réglages par défaut d'une montre jamais réglée : son aéroport le plus proche, et les unités de son pays.
function reglagesParDefaut_(proche) {
  var rg = JSON.parse(JSON.stringify(REGL_DEF));
  if (/^[A-Z0-9]{4}$/.test(String(proche || ''))) {
    rg.icao = proche; rg.rwy = 0;
    if (regionInHg_(proche)) rg.pUnit = 1;
    if (regionUS_(proche)) rg.dateFmt = 1;
  }
  return rg;
}

function montreAppel_(p) {
  var id = String(p.id || ''), k = String(p.k || '');
  if (!/^[A-Za-z0-9]{12,40}$/.test(id) || !/^[A-Za-z0-9]{16,64}$/.test(k)) throw refus_('Identifiant invalide.', 'montre');
  var rev = Number(p.r) || 0, ver = texte_(p.v, 20);
  // Écran tactile (cadran 1.0.3 et suivants) : « non » → la page de réglages ne propose qu'un aéroport
  var tact = p.t === '0' ? 'non' : (p.t === '1' ? 'oui' : '');
  // Aéroport le plus proche d'une montre jamais réglée (cadran 1.0.4+, versions « 1.x »), gardé pour la carte (code OACI
  // seulement, jamais la position). Paramètre « n » (cadran 1.0.5+) ; sinon, pour le 1.0.4, la liste « i » commence par les
  // trois aéroports par défaut du paquet (ELLX, LFSB, LSGS) et le plus proche n'arrive qu'en 4e position, une fois la
  // position connue. Liste de 3 seulement : rien (le plus proche est inconnu, ou fait partie des trois).
  var listeI = String(p.i || '').toUpperCase().split(',').filter(function (x) { return /^[A-Z0-9]{4}$/.test(x); });
  // Diagnostic du cadran 1.0.7+ (aucune donnée personnelle) : modèle (référence Garmin), logiciel, écran affiché
  // (d = cadran avec données, q = page de réglages, v = cadran en attente de données), position connue (1/0), jamais la position.
  var dg = [];
  if (/^[0-9A-Z-]{5,20}$/.test(String(p.m || ''))) dg.push('m=' + p.m);
  if (/^[0-9.]{1,10}$/.test(String(p.fw || ''))) dg.push('fw=' + p.fw);
  if (/^[dqv]$/.test(String(p.e || ''))) dg.push('e=' + p.e);
  if (/^[01]$/.test(String(p.p || ''))) dg.push('p=' + p.p);
  // 1.0.8+ : résultat de la dernière recherche de l'aéroport le plus proche (code de la requête, nombre de stations)
  if (/^-?\d{1,4}$/.test(String(p.nc || ''))) dg.push('nc=' + p.nc);
  if (/^\d{1,3}$/.test(String(p.ns || ''))) dg.push('ns=' + p.ns);
  var diag = dg.join(';');
  var proche = '';
  if (/^[1-9]\d*\./.test(ver)) {
    if (/^[A-Z0-9]{4}$/.test(String(p.n || '').toUpperCase())) proche = String(p.n).toUpperCase();
    else if (listeI.length >= 4 && listeI.slice(0, 3).join(',') === DEFAUTS_PAQUET.join(',')) proche = listeI[3];
  }
  // Appli A1.0.5+ : elle envoie aussi son aéroport le plus proche (« n ») et le même diagnostic
  else if (/^A[1-9]\d*\./.test(ver) && /^[A-Z0-9]{4}$/.test(String(p.n || '').toUpperCase())) proche = String(p.n).toUpperCase();
  var cache = CacheService.getScriptCache();
  var m = verrou_(function () {
    var row = montre_(id), now = String(Date.now());
    if (!row) {
      var n = Number(cache.get('mreg:*') || 0);
      if (n > 200) throw refus_('Trop d’enregistrements. Réessayez plus tard.', 'limite');
      cache.put('mreg:*', String(n + 1), 3600);
      row = { Id: id, Cle: hash_(k + '|' + id), Statut: 'beta', Reglages: '', Rev: '0', Version: ver, Cree: now, Vu: now, Accepte: '', Carte: 'oui', Tactile: tact, Proche: proche, Diag: diag };
      ajouter_('Montres', row);
      return row;
    }
    if (row.Cle !== hash_(k + '|' + id)) throw refus_('Clé invalide.', 'montre');
    // « Vu » mis à jour au plus une fois par heure pour ménager la feuille
    var majT = tact && row.Tactile !== tact, majP = proche && !row.Reglages && row.Proche !== proche, majD = diag && row.Diag !== diag;
    if (Date.now() - Number(row.Vu || 0) > 3600000 || row.Version !== ver || majT || majP || majD) {
      var ch = { Vu: now, Version: ver }; if (majT) { ch.Tactile = tact; row.Tactile = tact; }
      if (majP) { ch.Proche = proche; row.Proche = proche; }
      if (majD) { ch.Diag = diag; row.Diag = diag; }
      majLigne_('Montres', function (r) { return r.Id === id; }, ch);
    }
    // Montre jamais réglée qui a perdu sa position (cadran 1.0.7+, p=0), mais dont on connaît le dernier aéroport le plus
    // proche (code OACI seulement) : on le lui renvoie comme aéroport 1, via les réglages, pour qu'elle garde son terrain.
    // L'aéroport le plus proche reste activé ; l'utilisateur peut tout changer sur la page de réglages.
    if (!row.Reglages && !proche && p.p === '0' && /^[1-9]\d*\./.test(ver) && /^[A-Z0-9]{4}$/.test(String(row.Proche || ''))) {
      var rg = reglagesParDefaut_(row.Proche);
      var nr = String((Number(row.Rev) || 0) + 1);
      majLigne_('Montres', function (r) { return r.Id === id; }, { Reglages: JSON.stringify(rg), Rev: nr });
      row.Reglages = JSON.stringify(rg); row.Rev = nr;
    }
    // Montre jamais réglée dont l'aéroport le plus proche est dans un pays « inHg » (États-Unis, Canada, Mexique, Japon) :
    // on lui envoie une fois ses unités (inHg, et date mois-jour aux États-Unis), avec cet aéroport comme aéroport 1.
    if (!row.Reglages && /^[1-9]\d*\./.test(ver) && /^[A-Z0-9]{4}$/.test(String(row.Proche || '')) && regionInHg_(row.Proche)) {
      var ru = reglagesParDefaut_(row.Proche);
      var nu = String((Number(row.Rev) || 0) + 1);
      majLigne_('Montres', function (r) { return r.Id === id; }, { Reglages: JSON.stringify(ru), Rev: nu });
      row.Reglages = JSON.stringify(ru); row.Rev = nu;
    }
    return row;
  });
  // Veille quotidienne des nouveaux utilisateurs (au plus un e-mail par jour, rien s'il n'y a personne)
  try { veilleUtilisateurs_(); } catch (e) { console.error(e && e.stack || e); }
  var c = codeMontre_(id);
  var out = { ok: true, c: c.code, ce: Math.round((c.exp - Date.now()) / 1000), st: STATUTS.indexOf(m.Statut) > -1 ? m.Statut : 'beta', rv: Number(m.Rev) || 0 };
  if ((Number(m.Rev) || 0) > rev && m.Reglages) { try { out.s = JSON.parse(m.Reglages); } catch (e) { /* réglages illisibles : ignorés */ } }
  // Suivi pour la page de réglages : dernier contact du cadran, et réglages bien reçus (envoyés dans cette réponse, ou déjà à jour)
  if (!/^A/.test(ver)) {
    try {
      cache.put('vu:' + id, String(Date.now()), 21600);
      if (out.s || rev >= (Number(m.Rev) || 0)) cache.put('recu:' + id, String(Number(m.Rev) || 0), 21600);
    } catch (e) { /* suivi facultatif */ }
  }
  // Appli Aviator METAR (version « A… ») : réglages du cadran lié ; débloquée si ce cadran a été vu depuis 60 jours
  if (/^A/.test(ver)) {
    var fid = lienAppli_(id), f = fid ? montre_(fid) : null;
    out.l = f ? 1 : 0;
    // Offre de lancement : l'appli est débloquée pour tous (liée ou non)
    out.u = 1;
    if (f) delete out.s;
    if (f) {
      out.rv = Number(f.Rev) || 0;
      if (out.rv > rev && f.Reglages) { try { out.s = JSON.parse(f.Reglages); } catch (e) { /* ignorés */ } }
      m = f;
    }
  }
  // Cadran Pro (version « P… ») : résumé TAF et rappels pilote, prêts à afficher
  if (/^P/.test(ver)) { try { out.p = proMontre_(m); } catch (e) { console.error(e && e.stack || e); } }
  // Cadran Crosswind Club (version « K… ») : club choisi sur la page web, logo renvoyé seulement s'il a changé
  if (/^K/.test(ver)) {
    var cl = m.Club && CLUBS[m.Club];
    if (cl) {
      var sw = Number(p.sw) || 454, tl = sw <= 280 ? 'p' : (sw <= 420 ? 'm' : 'g'), lv = String(cl.lv) + tl;
      out.k = { id: m.Club, n: cl.nom, ap: cl.ap, lat: cl.lat, lon: cl.lon, c1: cl.c1, c2: cl.c2, c3: cl.c3, lv: lv };
      if (String(p.lv || '') !== lv) out.k.logo = cl.logo[tl];
    }
    return out;
  }
  // Cadran Crosswind Tactical (version « T… ») : indicatif et équipe (heure H, point de ralliement)
  if (/^T/.test(ver)) { try { out.t = tacMontre_(m); } catch (e) { console.error(e && e.stack || e); } return out; }
  // Cadran Boarding (version « B… ») : vols suivis, prêts à afficher
  if (/^B/.test(ver)) { try { out.b = boardingMontre_(m); } catch (e) { console.error(e && e.stack || e); } return out; }
  // Décalage horaire du jour (heure d'été comprise) des aérodromes de la montre : repère « L » sur le cadran
  try {
    var liste = icaosDe_(m).concat(String(p.i || '').toUpperCase().split(',').filter(function (x) { return /^[A-Z0-9]{4}$/.test(x); }).slice(0, 6));
    out.tz = tzDecalages_(liste);
  } catch (e) { console.error(e && e.stack || e); }
  return out;
}

/* ======================= Crosswind Tactical (versions « T… », bêta) =======================
   Indicatif de la montre et équipe. Le chef d'équipe crée l'équipe sur la page (watch.gokyo.lu/tactical) avec le code de
   sa montre, puis partage le code d'équipe (6 caractères). Chaque équipier ouvre la page avec le code de SA montre et
   rejoint l'équipe. Le chef fixe l'heure H (opération) et le point de ralliement (RP) ; chaque montre les reçoit à son
   prochain appel (toutes les 5 min, via le téléphone). La montre calcule elle-même direction et distance jusqu'au RP :
   sa position n'est jamais envoyée. Le serveur ne garde que ce que le chef a saisi. */
var TAC = { ALPHA: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', MAX_MEMBRES: 30, CREATIONS_HEURE: 30 };
function tacEquipe_(code) { return code ? lire_('Equipes').filter(function (e) { return e.Code === code; })[0] || null : null; }
function tacCodeNorm_(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function tacMembres_(code) { return lire_('Montres').filter(function (m) { return m.Equipe === code; }); }
function tacMontreSeule_(jeton) {
  var m = montreDuJeton_(jeton);
  if (!/^T/.test(String(m.Version || ''))) throw refus_('This code is not from a Crosswind Tactical watch face.', 'code');
  return m;
}
function tacEtat_(jeton) {
  var m = tacMontreSeule_(jeton), e = tacEquipe_(m.Equipe), out = { ok: true, indic: m.Indic || '', equipe: null };
  if (e) {
    var cache = CacheService.getScriptCache(), rev = Number(e.Rev) || 0;
    out.equipe = {
      code: e.Code, nom: e.Nom, chef: e.Chef === m.Id, op: e.Op || '', h: e.H ? Number(e.H) : null,
      rp: e.RpLat !== '' && e.RpLat != null ? { lat: Number(e.RpLat), lon: Number(e.RpLon), nom: e.RpNom || '' } : null, rev: rev,
      membres: tacMembres_(e.Code).map(function (x) {
        var vu = Number(cache.get('vu:' + x.Id) || x.Vu || 0), recu = Number(cache.get('trecu:' + x.Id) || -1);
        return { indic: x.Indic || '—', moi: x.Id === m.Id, chef: x.Id === e.Chef, recu: recu >= rev, vuMin: vu ? Math.round((Date.now() - vu) / 60000) : null };
      })
    };
  }
  return out;
}
function tacIndic_(jeton, indic) {
  var m = tacMontreSeule_(jeton);
  indic = String(indic || '').toUpperCase().trim().replace(/\s+/g, ' ');
  if (!/^[A-Z0-9][A-Z0-9 -]{0,11}$/.test(indic)) throw refus_('Callsign: 1 to 12 letters or digits.', 'donnees');
  verrou_(function () { majLigne_('Montres', function (r) { return r.Id === m.Id; }, { Indic: indic }); });
  if (m.Equipe) tacToucher_(m.Equipe);
  return tacEtat_(jeton);
}
// Révision de l'équipe +1 : chaque montre sait qu'il y a du nouveau (indicatifs, heure H, RP)
function tacToucher_(code, champs) {
  verrou_(function () {
    var e = tacEquipe_(code); if (!e) return;
    majLigne_('Equipes', function (r) { return r.Code === code; }, Object.assign({ Rev: String((Number(e.Rev) || 0) + 1), Maj: String(Date.now()) }, champs || {}));
  });
}
function tacCreer_(jeton, nom) {
  var m = tacMontreSeule_(jeton);
  nom = String(nom || '').toUpperCase().trim().replace(/\s+/g, ' ');
  if (!/^[A-Z0-9][A-Z0-9 -]{0,15}$/.test(nom)) throw refus_('Team name: 1 to 16 letters or digits.', 'donnees');
  var cache = CacheService.getScriptCache(), h = 'tcre:' + Math.floor(Date.now() / 3600000), n = Number(cache.get(h) || 0);
  if (n >= TAC.CREATIONS_HEURE) throw refus_('Too many new teams right now. Please try again later.', 'limite');
  cache.put(h, String(n + 1), 7200);
  var code = '', i = 0;
  do {
    var u = Utilities.getUuid().replace(/-/g, ''); code = '';
    for (var j = 0; j < 6; j++) code += TAC.ALPHA.charAt(parseInt(u.substr(j * 2, 2), 16) % TAC.ALPHA.length);
    i++;
  } while (tacEquipe_(code) && i < 10);
  var now = String(Date.now());
  verrou_(function () {
    ajouter_('Equipes', { Code: code, Nom: nom, Chef: m.Id, Op: '', H: '', RpLat: '', RpLon: '', RpNom: '', Rev: '1', Cree: now, Maj: now });
    majLigne_('Montres', function (r) { return r.Id === m.Id; }, { Equipe: code });
  });
  if (m.Equipe) tacToucher_(m.Equipe);
  return tacEtat_(jeton);
}
function tacRejoindre_(jeton, code) {
  var m = tacMontreSeule_(jeton);
  code = tacCodeNorm_(code);
  var cache = CacheService.getScriptCache(), minute = 'ttry:' + Math.floor(Date.now() / 60000), n = Number(cache.get(minute) || 0);
  if (n >= CONFIG.MONTRE_ESSAIS_PAR_MINUTE) throw refus_('Too many attempts. Please wait a minute and try again.', 'limite');
  cache.put(minute, String(n + 1), 120);
  var e = code.length === 6 ? tacEquipe_(code) : null;
  if (!e) throw refus_('Unknown team code. Ask your team leader for the 6-character code.', 'equipe');
  if (m.Equipe === code) return tacEtat_(jeton);
  if (tacMembres_(code).length >= TAC.MAX_MEMBRES) throw refus_('This team is full (' + TAC.MAX_MEMBRES + ' watches).', 'equipe');
  var ancien = m.Equipe;
  verrou_(function () { majLigne_('Montres', function (r) { return r.Id === m.Id; }, { Equipe: code }); });
  tacToucher_(code);
  if (ancien) tacToucher_(ancien);
  return tacEtat_(jeton);
}
function tacQuitter_(jeton) {
  var m = tacMontreSeule_(jeton), code = m.Equipe;
  if (!code) return tacEtat_(jeton);
  verrou_(function () { majLigne_('Montres', function (r) { return r.Id === m.Id; }, { Equipe: '' }); });
  var e = tacEquipe_(code);
  if (e) {
    var reste = tacMembres_(code);
    if (!reste.length) {
      // plus personne : l'équipe (et son point de ralliement) est effacée
      verrou_(function () { supprimerLignes_('Equipes', function (r) { return r.Code === code; }); });
    } else if (e.Chef === m.Id) tacToucher_(code, { Chef: reste[0].Id });
    else tacToucher_(code);
  }
  return tacEtat_(jeton);
}
function tacMaj_(jeton, op, h, rp) {
  var m = tacMontreSeule_(jeton), e = tacEquipe_(m.Equipe);
  if (!e) throw refus_('Join or create a team first.', 'equipe');
  if (e.Chef !== m.Id) throw refus_('Only the team leader can change the operation.', 'chef');
  var ch = {};
  if (op !== undefined) {
    op = String(op || '').toUpperCase().trim().replace(/\s+/g, ' ');
    if (op && !/^[A-Z0-9][A-Z0-9 -]{0,15}$/.test(op)) throw refus_('Operation name: up to 16 letters or digits.', 'donnees');
    ch.Op = op;
  }
  if (h !== undefined) {
    if (h === null || h === '') ch.H = '';
    else {
      h = Number(h);
      if (!isFinite(h) || h < Date.now() - 7 * 86400000 || h > Date.now() + 366 * 86400000) throw refus_('H-hour must be within the next 12 months.', 'donnees');
      ch.H = String(Math.round(h / 60000) * 60000);
    }
  }
  if (rp !== undefined) {
    if (rp === null) { ch.RpLat = ''; ch.RpLon = ''; ch.RpNom = ''; }
    else {
      var la = Number(rp && rp.lat), lo = Number(rp && rp.lon), nm = String(rp && rp.nom || 'RP').toUpperCase().trim();
      if (!isFinite(la) || !isFinite(lo) || la < -80 || la > 84 || lo < -180 || lo > 180) throw refus_('Rally point outside the MGRS area (80°S to 84°N).', 'donnees');
      if (!/^[A-Z0-9][A-Z0-9 -]{0,9}$/.test(nm)) throw refus_('Rally point name: up to 10 letters or digits.', 'donnees');
      ch.RpLat = String(Math.round(la * 1e5) / 1e5); ch.RpLon = String(Math.round(lo * 1e5) / 1e5); ch.RpNom = nm;
    }
  }
  tacToucher_(e.Code, ch);
  return tacEtat_(jeton);
}
// Réponse à la montre (petite : tient dans la mémoire de la tâche de fond des fenix 6)
function tacMontre_(m) {
  var out = { i: m.Indic || '' }, e = tacEquipe_(m.Equipe);
  if (e) {
    var membres = tacMembres_(e.Code);
    out.e = { c: e.Code, n: e.Nom, o: e.Op || '', ch: e.Chef === m.Id ? 1 : 0, rv: Number(e.Rev) || 0, mb: membres.length };
    if (e.H) out.e.h = Math.round(Number(e.H) / 1000);
    if (e.RpLat !== '' && e.RpLat != null) { out.e.la = Number(e.RpLat); out.e.lo = Number(e.RpLon); out.e.rn = e.RpNom || 'RP'; }
    try { CacheService.getScriptCache().put('trecu:' + m.Id, String(out.e.rv), 21600); } catch (x) { /* suivi facultatif */ }
  }
  return out;
}

/* ----- Veille des nouveaux utilisateurs Crosswind METAR -----
   Déclenchée par les appels des montres (aucun déclencheur à installer) : à partir de VEILLE_HEURE (heure de Luxembourg),
   le premier appel du jour regarde les montres enregistrées depuis le résumé précédent. S'il y en a, un seul e-mail
   part vers VEILLE_DEST avec leurs aéroports ; sinon rien n'est envoyé. Au plus un passage par jour (VEILLE_JOUR). */
var VEILLE_DEST = 'jb@niedercorn.com', VEILLE_HEURE = 20;
function veilleUtilisateurs_(maintenant) {
  var d = maintenant || new Date(), t = d.getTime();
  var loc = new Date(t + (tzSecondes_('Europe/Luxembourg', d) || 0) * 1000);
  var jour = loc.toISOString().slice(0, 10), props = PropertiesService.getScriptProperties();
  try { bilanHebdo_(d, loc, jour, props); } catch (e) { console.error(e && e.stack || e); }
  if (loc.getUTCHours() < VEILLE_HEURE || props.getProperty('VEILLE_JOUR') === jour) return '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return '';
  try {
    if (props.getProperty('VEILLE_JOUR') === jour) return '';
    props.setProperty('VEILLE_JOUR', jour);
    var depuis = Number(props.getProperty('VEILLE_DEPUIS') || 0) || (t - 86400000);
    props.setProperty('VEILLE_DEPUIS', String(t));
    // Cadrans et applis Crosswind METAR publiés (versions « 1.x » et « A1.x ») ; bêtas « 0.x », Pro « P » et Boarding « B » exclus
    var nouv = lire_('Montres').filter(function (r) {
      var c = Number(r.Cree || 0);
      return c > depuis && c <= t && /^A?[1-9]\d*\./.test(String(r.Version || ''));
    });
    if (!nouv.length) return 'rien';
    var compte = {}, lignes = nouv.map(function (r, i) {
      var appli = /^A/.test(String(r.Version)), quoi = appli ? 'Application' : 'Cadran', aer;
      var s = {}; try { s = r.Reglages ? JSON.parse(r.Reglages) : {}; } catch (e) { s = {}; }
      var liste = [s.icao, s.icao2, s.icao3].filter(function (x) { return /^[A-Z0-9]{4}$/.test(String(x || '')); });
      if (liste.length) {
        liste.forEach(function (x) { compte[x] = (compte[x] || 0) + 1; });
        aer = liste.join(', ') + (s.gps ? ' + aéroport le plus proche' : '');
      } else if (appli && lienAppli_(r.Id)) {
        aer = 'reliée à un cadran (mêmes aéroports)';
      } else {
        aer = 'pas encore réglé (aéroport le plus proche par défaut à partir du cadran 1.0.4)';
      }
      var quand = new Date(Number(r.Cree) + (tzSecondes_('Europe/Luxembourg', new Date(Number(r.Cree))) || 0) * 1000).toISOString();
      var ecran = r.Tactile === 'non' ? ' · sans écran tactile' : (r.Tactile === 'oui' ? ' · écran tactile' : '');
      return (i + 1) + '. ' + quoi + ' ' + r.Version + ecran + ' · installé le ' + quand.slice(8, 10) + '/' + quand.slice(5, 7) + ' à ' + quand.slice(11, 16) + ' · ' + aer;
    });
    var nbC = nouv.filter(function (r) { return !/^A/.test(String(r.Version)); }).length, nbA = nouv.length - nbC;
    var resume = Object.keys(compte).sort(function (a, b) { return compte[b] - compte[a] || (a < b ? -1 : 1); })
      .map(function (x) { return x + (compte[x] > 1 ? ' ×' + compte[x] : ''); }).join(', ');
    var st = statsCrosswind_(t);
    var corps = 'Nouvelles installations de Crosswind METAR depuis le dernier résumé :\n\n' +
      'Cadrans : ' + nbC + '   ·   Applications : ' + nbA + '\n\n' + lignes.join('\n') + '\n\n' +
      'Aéroports choisis : ' + (resume || 'aucun pour l’instant') + '\n\n' + ligneActifs_(st) + '\n\n' +
      'Les aéroports réglés après ce résumé n’y figurent pas. Message automatique, au plus un par jour, envoyé seulement quand il y a de nouveaux utilisateurs.';
    MailApp.sendEmail({ to: VEILLE_DEST, name: 'Crosswind METAR – veille',
      subject: 'Crosswind METAR : ' + nouv.length + (nouv.length > 1 ? ' nouvelles installations' : ' nouvelle installation'), body: corps });
    return 'envoyé';
  } finally { lock.releaseLock(); }
}

/** Chiffres Crosswind METAR (versions publiées « 1.x » / « A1.x ») à l'instant t. */
function statsCrosswind_(t) {
  var J = 86400000, st = { c: { total: 0, j1: 0, j7: 0, sem: 0, nonTactile: 0 }, a: { total: 0, j1: 0, j7: 0, sem: 0 }, aer: {} };
  lire_('Montres').forEach(function (r) {
    var v = String(r.Version || '');
    if (!/^A?[1-9]\d*\./.test(v)) return;
    var g = /^A/.test(v) ? st.a : st.c, vu = Number(r.Vu || 0), cree = Number(r.Cree || 0);
    g.total++;
    if (t - vu <= J) g.j1++;
    if (t - vu <= 7 * J) g.j7++;
    if (cree <= t && t - cree <= 7 * J) g.sem++;
    if (g === st.c && r.Tactile === 'non') g.nonTactile++;
    if (g === st.c && t - vu <= 7 * J) {
      var s = {}; try { s = r.Reglages ? JSON.parse(r.Reglages) : {}; } catch (e) { s = {}; }
      [s.icao, s.icao2, s.icao3].forEach(function (x) { if (/^[A-Z0-9]{4}$/.test(String(x || ''))) st.aer[x] = (st.aer[x] || 0) + 1; });
    }
  });
  return st;
}
function ligneActifs_(st) {
  return 'Utilisateurs actifs : ' + st.c.j1 + ' cadran' + (st.c.j1 > 1 ? 's' : '') + ' vus ces 24 h, ' + st.c.j7 + ' ces 7 jours' +
    ' · applications : ' + st.a.j1 + ' / ' + st.a.j7 + '.';
}
/* Point hebdomadaire : le dimanche à partir de VEILLE_HEURE, une fois par semaine, envoyé même sans nouvel utilisateur.
   Un premier bilan part aussi au premier appel qui suit sa mise en place (VEILLE_BILAN_INITIAL). */
function bilanHebdo_(d, loc, jour, props) {
  var initial = !props.getProperty('VEILLE_BILAN_INITIAL');
  var dimanche = loc.getUTCDay() === 0 && loc.getUTCHours() >= VEILLE_HEURE && props.getProperty('VEILLE_SEMAINE') !== jour;
  if (!initial && !dimanche) return '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return '';
  try {
    initial = !props.getProperty('VEILLE_BILAN_INITIAL');
    dimanche = loc.getUTCDay() === 0 && loc.getUTCHours() >= VEILLE_HEURE && props.getProperty('VEILLE_SEMAINE') !== jour;
    if (!initial && !dimanche) return '';
    props.setProperty('VEILLE_BILAN_INITIAL', jour);
    if (dimanche) props.setProperty('VEILLE_SEMAINE', jour);
    var st = statsCrosswind_(d.getTime());
    var top = Object.keys(st.aer).sort(function (a, b) { return st.aer[b] - st.aer[a] || (a < b ? -1 : 1); }).slice(0, 15)
      .map(function (x) { return x + (st.aer[x] > 1 ? ' ×' + st.aer[x] : ''); }).join(', ');
    var corps = (initial && !dimanche ? 'Premier bilan (mise en place de la veille).' : 'Point de la semaine.') + '\n\n' +
      'CADRAN\n- Installations enregistrées : ' + st.c.total + ' (dont ' + st.c.nonTactile + ' sur montre sans écran tactile)\n' +
      '- Nouvelles cette semaine : ' + st.c.sem + '\n- Actifs : ' + st.c.j1 + ' vus ces 24 h, ' + st.c.j7 + ' ces 7 jours\n\n' +
      'APPLICATION\n- Installations enregistrées : ' + st.a.total + '\n- Nouvelles cette semaine : ' + st.a.sem + '\n' +
      '- Actives : ' + st.a.j1 + ' vues ces 24 h, ' + st.a.j7 + ' ces 7 jours\n\n' +
      'Aéroports des cadrans actifs : ' + (top || 'aucun réglé pour l’instant') + '\n\n' +
      '« Actif » = la montre a contacté le serveur dans la période (le cadran le fait toutes les 15 minutes tant qu’il est affiché et relié au téléphone). ' +
      'Versions de test et Boarding non comptées.';
    MailApp.sendEmail({ to: VEILLE_DEST, name: 'Crosswind METAR – veille',
      subject: 'Crosswind METAR : ' + (initial && !dimanche ? 'bilan' : 'point de la semaine') + ' – ' + st.c.j7 + ' cadran' + (st.c.j7 > 1 ? 's' : '') + ' actif' + (st.c.j7 > 1 ? 's' : ''), body: corps });
    return 'envoyé';
  } finally { lock.releaseLock(); }
}

/* ----- Fuseau horaire des aérodromes (fichiers aviator/tz/<lettre>.json du site, calculés depuis OurAirports) ----- */
function tzZone_(icao) {
  icao = String(icao || '').toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(icao)) return null;
  var L = icao.charAt(0), cache = CacheService.getScriptCache(), raw = cache.get('tzf:' + L);
  if (!raw) {
    var res = UrlFetchApp.fetch('https://niderlabs.com/aviator/tz/' + L + '.json', { muteHttpExceptions: true });
    raw = res.getResponseCode() === 200 ? res.getContentText() : '{"z":[],"a":{}}';
    try { cache.put('tzf:' + L, raw, 21600); } catch (e) { /* trop gros pour le cache : relu la prochaine fois */ }
  }
  var f = JSON.parse(raw), i = f.a[icao];
  return i == null ? null : f.z[i];
}
/** Décalage UTC en secondes pour un fuseau IANA, à l'instant donné (heure d'été comprise). */
function tzSecondes_(zone, quand) {
  var z = Utilities.formatDate(quand || new Date(), zone, 'Z'), m = /^([+-])(\d\d)(\d\d)$/.exec(z);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60) : null;
}
function tzDecalages_(icaos) {
  var out = {}, now = new Date();
  icaos.forEach(function (ic) {
    ic = String(ic || '').toUpperCase();
    if (!ic || ic in out) return;
    var z = tzZone_(ic);
    if (z) { var s = tzSecondes_(z, now); if (s != null) out[ic] = s; }
  });
  return out;
}

function montre_(id) {
  return lire_('Montres').filter(function (r) { return r.Id === id; })[0] || null;
}

/** Code à 6 chiffres de la montre : le même tant qu'il reste plus de 5 minutes, sinon un nouveau. */
function codeMontre_(id) {
  var cache = CacheService.getScriptCache();
  var raw = cache.get('mc:' + id);
  if (raw) { var o = JSON.parse(raw); if (o.exp - Date.now() > 300000 && cache.get('mcode:' + o.code) === id) return o; }
  var code, essai = 0;
  do { code = String(100000 + parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 12), 16) % 900000); essai++; }
  while (cache.get('mcode:' + code) && essai < 10);
  var exp = Date.now() + CONFIG.MONTRE_CODE_MINUTES * 60000;
  cache.put('mcode:' + code, id, CONFIG.MONTRE_CODE_MINUTES * 60);
  cache.put('mc:' + id, JSON.stringify({ code: code, exp: exp }), CONFIG.MONTRE_CODE_MINUTES * 60);
  return { code: code, exp: exp };
}

function aviatorOuvrir_(code, garder, memo) {
  code = String(code || '').replace(/\D/g, '');
  if (code.length !== 6) throw refus_('Enter the 6-digit code shown on your watch.', 'code');
  var cache = CacheService.getScriptCache();
  var minute = 'mtry:' + Math.floor(Date.now() / 60000), n = Number(cache.get(minute) || 0);
  if (n >= CONFIG.MONTRE_ESSAIS_PAR_MINUTE) throw refus_('Too many attempts. Please wait a minute and try again.', 'limite');
  cache.put(minute, String(n + 1), 120);
  var id = cache.get('mcode:' + code);
  if (!id) throw refus_('Unknown or expired code. Check the code on your watch (it changes every few minutes).', 'code');
  var m = montre_(id);
  if (!m) throw refus_('Unknown watch.', 'code');
  var appli = estAppli_(m);
  if (appli) {
    var fid = lienAppli_(m.Id), f = fid ? montre_(fid) : null;
    // Appli pas encore liée : si ce téléphone est mémorisé pour un cadran, on la lie toute seule ;
    // sinon on ouvre directement ses propres réglages (le QR suffit, comme pour le cadran).
    if (!f && memo) {
      var r = memoLire_(memo), cf = r ? montre_(r.id) : null;
      if (cf && !estAppli_(cf)) { PropertiesService.getScriptProperties().setProperty('mlien:' + m.Id, cf.Id); f = cf; }
    }
    if (f) m = f;
  }
  var o = sessionMontre_(m);
  if (appli) { o.appli = f ? 'liee' : 'seule'; o.tactile = true; }
  // Pour l'encart « avis » de la page : ancienneté (jours) et produit de la montre qui a ouvert la page
  var m0 = montre_(id), cree = Number(m0 && m0.Cree) || Date.now();
  o.jours = Math.max(0, Math.floor((Date.now() - cree) / 86400000));
  o.produit = appli ? 'app' : 'face';
  // Cadran sans écran tactile : il ne peut plus réafficher son QR une fois réglé → téléphone mémorisé par défaut
  if (!appli && m.Tactile === 'non' && !memo) garder = true;
  if (garder) { var mm = memoCreer_(m.Id); o.memo = mm.memo; o.memoExp = mm.exp; }
  return o;
}

/* ----- Appli Aviator METAR : liée à un cadran, elle en reprend les réglages (stockés une seule fois, côté cadran) ----- */
function estAppli_(m) { return /^A/.test(String(m && m.Version || '')); }
function lienAppli_(id) { return PropertiesService.getScriptProperties().getProperty('mlien:' + id) || ''; }
function jetonAppli_(id) {
  var t = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('matok:' + hash_(t), id, CONFIG.MONTRE_SESSION_MINUTES * 60);
  return t;
}
function aviatorLier_(jetonApp, memo, code, garder) {
  var cache = CacheService.getScriptCache();
  var appId = cache.get('matok:' + hash_(String(jetonApp || '')));
  if (!appId) throw refus_('Your session has expired. Scan the QR code shown by the app again.', 'session');
  var fid = null;
  if (memo) { var r = memoLire_(memo); if (r) fid = r.id; }
  if (!fid && code) {
    code = String(code).replace(/\D/g, '');
    var minute = 'mtry:' + Math.floor(Date.now() / 60000), n = Number(cache.get(minute) || 0);
    if (n >= CONFIG.MONTRE_ESSAIS_PAR_MINUTE) throw refus_('Too many attempts. Please wait a minute and try again.', 'limite');
    cache.put(minute, String(n + 1), 120);
    if (code.length === 6) fid = cache.get('mcode:' + code);
  }
  if (!fid) throw refus_('Enter the 6-digit code shown on your watch face (tap the dial twice to reach SETTINGS).', 'code');
  var f = montre_(fid);
  if (!f || /^[AB]/.test(String(f.Version || ''))) throw refus_('This code is not from a Crosswind METAR watch face.', 'code');
  PropertiesService.getScriptProperties().setProperty('mlien:' + appId, fid);
  var o = sessionMontre_(f); o.appli = 'liee'; o.tactile = true;
  if (garder) { var mm = memoCreer_(f.Id); o.memo = mm.memo; o.memoExp = mm.exp; }
  return o;
}

/** Session web (2 h) pour une montre : jeton en cache, réglages renvoyés à la page. */
function sessionMontre_(m) {
  var jeton = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('mtok:' + hash_(jeton), m.Id, CONFIG.MONTRE_SESSION_MINUTES * 60);
  // tactile:false → cadran sans écran tactile : un seul aéroport sur la page (l'appli, elle, en garde toujours trois)
  return { ok: true, jeton: jeton, reglages: reglagesDe_(m), statut: m.Statut || 'beta', accepte: !!m.Accepte, carte: m.Carte !== 'non', tactile: m.Tactile !== 'non' || estAppli_(m) };
}

/* « Remember this phone » : jeton longue durée gardé dans le navigateur, empreinte seule côté serveur.
   Génération par montre : « Forget all phones » l'incrémente et invalide tous les téléphones mémorisés. */
function memoGen_(id) { return Number(PropertiesService.getScriptProperties().getProperty('mgen:' + id) || 0); }
function memoCreer_(id) {
  var memo = 'm' + Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  var exp = Date.now() + CONFIG.MONTRE_MEMO_JOURS * 86400000;
  PropertiesService.getScriptProperties().setProperty('mrem:' + hash_(memo), JSON.stringify({ id: id, exp: exp, g: memoGen_(id) }));
  return { memo: memo, exp: exp };
}
function memoLire_(memo) {
  memo = String(memo || '');
  if (!/^m[0-9a-f]{64}$/.test(memo)) return null;
  var props = PropertiesService.getScriptProperties(), k = 'mrem:' + hash_(memo), raw = props.getProperty(k);
  if (!raw) return null;
  var r; try { r = JSON.parse(raw); } catch (e) { r = null; }
  if (!r || r.exp < Date.now() || r.g !== memoGen_(r.id)) { props.deleteProperty(k); return null; }
  return r;
}
function aviatorReprendre_(memo) {
  var r = memoLire_(memo);
  if (!r) throw refus_('This phone is no longer remembered. Enter the code shown on your watch.', 'memo');
  var m = montre_(r.id);
  if (!m) throw refus_('Unknown watch.', 'memo');
  var o = sessionMontre_(m); o.memoExp = r.exp;
  return o;
}
function aviatorOublier_(memo, jeton, tous) {
  if (tous) {
    var m = montreDuJeton_(jeton);
    PropertiesService.getScriptProperties().setProperty('mgen:' + m.Id, String(memoGen_(m.Id) + 1));
    return { ok: true };
  }
  if (memo) PropertiesService.getScriptProperties().deleteProperty('mrem:' + hash_(String(memo)));
  return { ok: true };
}

function reglagesDe_(m) {
  var r = {}, s = {};
  try { s = m.Reglages ? JSON.parse(m.Reglages) : {}; } catch (e) { s = {}; }
  // jamais réglée : la page propose son aéroport le plus proche et les unités de son pays
  var def = m.Reglages ? REGL_DEF : reglagesParDefaut_(m.Proche);
  Object.keys(REGL_DEF).forEach(function (k) { r[k] = (k in s) ? s[k] : def[k]; });
  return r;
}

function aviatorEnregistrer_(jeton, reg, accepte) {
  var id = CacheService.getScriptCache().get('mtok:' + hash_(String(jeton || '')));
  if (!id) throw refus_('Your session has expired. Enter a new code from your watch.', 'session');
  if (accepte !== true) throw refus_('Please read and accept the terms before saving.', 'accepte');
  if (!reg || typeof reg !== 'object') throw refus_('Invalid settings.', 'donnees');
  var icao = function (v, vide) { v = String(v || '').trim().toUpperCase(); if (!v && vide) return ''; if (!/^[A-Z0-9]{4}$/.test(v)) throw refus_('Invalid ICAO code: ' + texte_(v, 8) + ' (4 letters, e.g. ELLX).', 'donnees'); return v; };
  var ent = function (v, a, b, nom) { v = Number(v); if (!isFinite(v) || Math.round(v) !== v || v < a || v > b) throw refus_('Invalid value: ' + nom + '.', 'donnees'); return v; };
  var s = {
    icao: icao(reg.icao, false), rwy: ent(reg.rwy, 0, 36, 'runway 1'),
    icao2: icao(reg.icao2, true), rwy2: ent(reg.rwy2, 0, 36, 'runway 2'),
    icao3: icao(reg.icao3, true), rwy3: ent(reg.rwy3, 0, 36, 'runway 3'),
    gps: reg.gps === true, xwLim: ent(reg.xwLim, 0, 60, 'crosswind limit'),
    pUnit: ent(reg.pUnit, 0, 1, 'pressure unit'), wUnit: ent(reg.wUnit, 0, 1, 'wind unit'),
    magVar: ent(reg.magVar, -30, 30, 'magnetic variation'), dateFmt: ent(reg.dateFmt, 0, 1, 'date format')
  };
  var carte = reg.carte === false ? 'non' : 'oui';
  var rev = verrou_(function () {
    var m = montre_(id);
    if (!m) throw refus_('Unknown watch.', 'code');
    var r = (Number(m.Rev) || 0) + 1;
    majLigne_('Montres', function (x) { return x.Id === id; }, { Reglages: JSON.stringify(s), Rev: String(r), Accepte: m.Accepte || String(Date.now()), Carte: carte });
    return r;
  });
  try { aeroportsConnus_([s.icao, s.icao2, s.icao3].filter(String)); } catch (e) { /* la carte se complétera plus tard */ }
  return { ok: true, rev: rev, reglages: s };
}

/** Crosswind Club : rattache la montre (session ouverte par son code à 6 chiffres) au club choisi. */
function clubChoisir_(jeton, club) {
  var cache = CacheService.getScriptCache(), id = cache.get('mtok:' + hash_(String(jeton || '')));
  if (!id) throw refus_('Your session has expired. Enter a new code from your watch.', 'session');
  club = String(club || '');
  if (!CLUBS[club]) throw refus_('Unknown club.', 'club');
  verrou_(function () { majLigne_('Montres', function (r) { return r.Id === id; }, { Club: club }); });
  return { ok: true, club: club, nom: CLUBS[club].nom };
}

/** Page de réglages : la montre a-t-elle reçu les derniers réglages ? (dernier contact pour estimer le prochain, toutes les 5 min) */
function aviatorEtat_(jeton) {
  var cache = CacheService.getScriptCache(), id = cache.get('mtok:' + hash_(String(jeton || '')));
  if (!id) throw refus_('Your session has expired. Enter a new code from your watch.', 'session');
  var m = montre_(id);
  if (!m) throw refus_('Unknown watch.', 'code');
  var rev = Number(m.Rev) || 0, recu = Number(cache.get('recu:' + id));
  return { ok: true, rev: rev, recu: isFinite(recu) && cache.get('recu:' + id) !== null && recu >= rev, vu: Number(cache.get('vu:' + id)) || 0, maintenant: Date.now() };
}

/** Coordonnées des aéroports (aviationweather.gov), gardées dans l'onglet Aeroports. */
function aeroportsConnus_(liste) {
  var connus = {};
  lire_('Aeroports').forEach(function (r) { connus[r.Icao] = r; });
  var manquants = liste.filter(function (x, i) { return x && !connus[x] && liste.indexOf(x) === i; });
  if (!manquants.length) return connus;
  // Base des aéroports d'abord ; à défaut, base des stations météo (petits terrains absents de la première : YMMB, LFPT…)
  ['airport', 'stationinfo'].forEach(function (base) {
    var reste = manquants.filter(function (x) { return !connus[x]; });
    if (!reste.length) return;
    var res = UrlFetchApp.fetch('https://aviationweather.gov/api/data/' + base + '?ids=' + reste.join(',') + '&format=json', { muteHttpExceptions: true, headers: { 'User-Agent': 'NiderLabs-Aviator/1.0' } });
    if (res.getResponseCode() !== 200) return;
    var data; try { data = JSON.parse(res.getContentText() || '[]'); } catch (e) { return; }
    if (!Array.isArray(data)) return;
    data.forEach(function (a) {
      var ic = String(a.icaoId || a.id || '').toUpperCase();
      if (!ic || connus[ic] || reste.indexOf(ic) < 0 || !isFinite(a.lat) || !isFinite(a.lon)) return;
      var o = { Icao: ic, Lat: String(a.lat), Lon: String(a.lon), Nom: texte_(a.name || a.site, 80), Maj: String(Date.now()) };
      ajouter_('Aeroports', o); connus[ic] = o;
    });
  });
  return connus;
}


/** Avis laissé depuis une page publique : enregistré dans l'onglet Avis + copie à contact@niderlabs.com.
 *  Anti-abus : champ piège, 5 avis par heure (global par appareil impossible sans IP : plafond global 60/jour). */
function avis_(req) {
  if (req.piege) return { ok: true };                       // robot : on fait comme si
  var msg = texte_(String(req.message || '').replace(/\r/g, ''), 2000);
  if (msg.length < 3) throw refus_('Please write a few words.', 'donnees');
  var type = ({ love: 'Love it', idee: 'Idea', bug: 'Problem' })[req.type] || 'Other';
  var produit = texte_(req.produit || 'Crosswind METAR', 40);
  var email = texte_(req.email, 120);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw refus_('This e-mail address looks wrong.', 'donnees');
  var cache = CacheService.getScriptCache(), jour = 'avis:' + Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  var n = Number(cache.get(jour) || 0);
  if (n >= 60) throw refus_('Too many messages today. Please try again tomorrow.', 'limite');
  cache.put(jour, String(n + 1), 86400);
  ajouter_('Avis', { Date: Utilities.formatDate(new Date(), CONFIG.FUSEAU, 'yyyy-MM-dd HH:mm'), Produit: produit, Type: type, Message: msg, Email: email, Page: texte_(req.page, 120) });
  try {
    var mail = { to: 'contact@niderlabs.com', subject: produit + ' – avis : ' + type, body: msg + (email ? '\n\nRéponse possible à : ' + email : '\n\n(pas d\'adresse laissée)'), name: 'NiderLabs avis' };
    if (email) mail.replyTo = email;
    MailApp.sendEmail(mail);
  } catch (e) { try { journal_('avis', 'mail-erreur', String(e)); } catch (e2) {} }
  return { ok: true };
}

/** Formulaire de contact de l'accueil : une ligne dans l'onglet Messages et un e-mail à contact@niderlabs.com.
 *  Sans session. Garde-fous : champ piège, longueurs bornées, plafond horaire, cellules neutralisées par ajouter_. */
function contact_(req) {
  if (texte_(req.site, 200)) return { ok: true };            // champ piège rempli : robot, rien n'est gardé
  var nom = texte_(req.nom, 120), email = texte_(req.email, 160).toLowerCase();
  var message = String(req.message == null ? '' : req.message).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 4000);
  if (!nom || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || message.length < 3) throw refus_('Le nom, une adresse e-mail valide et le message sont nécessaires.', 'donnees');
  var cache = CacheService.getScriptCache(), cle = 'contact:' + Math.floor(Date.now() / 3600000), nb = Number(cache.get(cle) || 0);
  if (nb >= 20) throw refus_('Trop de messages reçus en peu de temps. Écrire directement à contact@niderlabs.com.', 'limite');
  cache.put(cle, String(nb + 1), 3600);
  var ligne = { Date: Utilities.formatDate(new Date(), CONFIG.FUSEAU, 'yyyy-MM-dd HH:mm'), Nom: nom, Email: email, Organisation: texte_(req.organisation, 160),
    Objet: texte_(req.objet, 160), Message: message, Page: texte_(req.page, 120), Langue: texte_(req.langue, 5) };
  ajouter_('Messages', ligne);
  try {
    MailApp.sendEmail({ to: 'contact@niderlabs.com', replyTo: email, name: 'NiderLabs – site',
      subject: 'niderlabs.com – ' + (ligne.Objet || 'message du site') + ' – ' + nom,
      body: ['Nom : ' + nom, 'E-mail : ' + email].concat(ligne.Organisation ? ['Organisation : ' + ligne.Organisation] : [], ligne.Objet ? ['Objet : ' + ligne.Objet] : []).join('\n') + '\n\n' + message + '\n\n(page ' + ligne.Page + ', langue ' + ligne.Langue + ')' });
  } catch (e) { try { journal_('contact', 'mail-erreur', String(e)); } catch (e2) {} }
  return { ok: true };
}

/** Nom et pistes d'un aéroport pour la page de réglages (gardé 1 jour en cache). */
function aviatorAeroport_(icao) {
  icao = String(icao || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(icao)) throw refus_('Invalid ICAO code (4 letters, e.g. ELLX).', 'donnees');
  var cache = CacheService.getScriptCache(), deja = cache.get('apt:' + icao);
  if (deja) return JSON.parse(deja);
  var res = UrlFetchApp.fetch('https://aviationweather.gov/api/data/airport?ids=' + icao + '&format=json', { muteHttpExceptions: true, headers: { 'User-Agent': 'NiderLabs-Aviator/1.0' } });
  var a = res.getResponseCode() === 200 ? (JSON.parse(res.getContentText() || '[]')[0] || null) : null;
  var out;
  if (!a) out = { ok: true, icao: icao, trouve: false };
  else {
    var bouts = [];
    (a.runways || []).forEach(function (r) {
      String(r.id || '').split('/').forEach(function (b) { var n = parseInt(b, 10); if (n >= 1 && n <= 36 && bouts.indexOf(n) < 0) bouts.push(n); });
    });
    out = { ok: true, icao: icao, trouve: true, nom: texte_(a.name, 80), pistes: bouts };
  }
  cache.put('apt:' + icao, JSON.stringify(out), 86400);
  return out;
}

/** Carte publique : aéroports réglés sur des montres vues ces CARTE_JOURS derniers jours, nombre arrondi en tranches. */
function aviatorCarte_() {
  var cache = CacheService.getScriptCache(), deja = cache.get('carte');
  if (deja) return JSON.parse(deja);
  // Montres inactives depuis 12 mois : supprimées (politique de confidentialité)
  var vieux = Date.now() - 365 * 86400000;
  if (lire_('Montres').some(function (m) { return Number(m.Vu) < vieux; })) verrou_(function () { supprimerLignes_('Montres', function (m) { return Number(m.Vu) < vieux; }); });
  // Correction unique : « Proche » enregistré à tort (dernier des aéroports par défaut, LSGS) avant le 27/11/2026
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PROCHE_RAZ_1')) {
    verrou_(function () { for (var i = 0; i < 1000; i++) { try { majLigne_('Montres', function (m) { return !m.Reglages && m.Proche === 'LSGS'; }, { Proche: '' }); } catch (e) { break; } } });
    props.setProperty('PROCHE_RAZ_1', '1');
  }
  var limite = Date.now() - CONFIG.CARTE_JOURS * 86400000, compte = {};
  lire_('Montres').forEach(function (m) {
    if (m.Carte === 'non' || Number(m.Vu) < limite || /^TEST/.test(m.Id)) return; // TEST… = essais techniques
    var s = {};
    if (m.Reglages) { try { s = JSON.parse(m.Reglages); } catch (e) { return; } }
    else if (/^[A-Z0-9]{4}$/.test(String(m.Proche || ''))) s = { icao: m.Proche }; // jamais réglée : son aéroport le plus proche
    else return;
    var vus = {};
    [s.icao, s.icao2, s.icao3].forEach(function (x) { if (x && !vus[x]) { vus[x] = 1; compte[x] = (compte[x] || 0) + 1; } });
  });
  var connus = aeroportsConnus_(Object.keys(compte));
  var points = Object.keys(compte).filter(function (x) { return connus[x]; }).map(function (x) {
    var n = compte[x];
    return { icao: x, nom: connus[x].Nom, lat: Number(connus[x].Lat), lon: Number(connus[x].Lon), t: n >= 10 ? '10+' : n >= 5 ? '5+' : '1-4' };
  });
  var out = { ok: true, points: points, maj: Date.now() };
  cache.put('carte', JSON.stringify(out), 1800);
  return out;
}

/* ======================= Aviator METAR Pro ======================= */
/* Données Pro par montre (colonne Pro, JSON) :
   { mn: { ceil, vis, wind, xw, gust } minima personnels (ft, m, kt),
     dt: { sep, med, lpe, other } dates d'échéance AAAA-MM-JJ,
     lg: [ { d: AAAA-MM-JJ, h: heures, pic: bool, ldg: n, nl: n atterrissages de nuit, fi: bool vol avec instructeur } ] carnet léger } */
var PRO_DEF = { mn: { ceil: 1500, vis: 5000, wind: 25, xw: 15, gust: 10 }, dt: { sep: '', med: '', lpe: '' }, lg: [] };

function montreDuJeton_(jeton) {
  var id = CacheService.getScriptCache().get('mtok:' + hash_(String(jeton || '')));
  if (!id) throw refus_('Your session has expired. Enter a new code from your watch.', 'session');
  var m = montre_(id);
  if (!m) throw refus_('Unknown watch.', 'code');
  return m;
}
function proDe_(m) {
  var p = {}; try { p = m.Pro ? JSON.parse(m.Pro) : {}; } catch (e) { p = {}; }
  return { mn: Object.assign({}, PRO_DEF.mn, p.mn || {}), dt: Object.assign({}, PRO_DEF.dt, p.dt || {}), lg: Array.isArray(p.lg) ? p.lg : [] };
}
function proCharger_(jeton) {
  var m = montreDuJeton_(jeton);
  return { ok: true, pro: proDe_(m), reglages: reglagesDe_(m), statut: m.Statut || 'beta' };
}
function proEnregistrer_(jeton, pro) {
  var m = montreDuJeton_(jeton);
  if (!pro || typeof pro !== 'object') throw refus_('Invalid data.', 'donnees');
  var n = function (v, a, b, nom) { v = Number(v); if (!isFinite(v) || v < a || v > b) throw refus_('Invalid value: ' + nom + '.', 'donnees'); return Math.round(v * 10) / 10; };
  var d = function (v) { v = String(v || '').trim(); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw refus_('Invalid date (YYYY-MM-DD).', 'donnees'); return v; };
  var mn = pro.mn || {}, dt = pro.dt || {};
  var lg = (Array.isArray(pro.lg) ? pro.lg : []).slice(-300).map(function (e) {
    return { d: d(e.d) || '1970-01-01', h: n(e.h || 0, 0, 24, 'flight time'), pic: e.pic !== false, ldg: n(e.ldg || 0, 0, 99, 'landings'), nl: n(e.nl || 0, 0, 99, 'night landings'), fi: e.fi === true };
  });
  var p = { mn: { ceil: n(mn.ceil, 0, 10000, 'ceiling'), vis: n(mn.vis, 0, 10000, 'visibility'), wind: n(mn.wind, 0, 99, 'wind'), xw: n(mn.xw, 0, 60, 'crosswind'), gust: n(mn.gust, 0, 60, 'gust spread') },
            dt: { sep: d(dt.sep), med: d(dt.med), lpe: d(dt.lpe) }, lg: lg };
  verrou_(function () { majLigne_('Montres', function (x) { return x.Id === m.Id; }, { Pro: JSON.stringify(p) }); });
  return { ok: true, pro: p };
}

/** Données publiques aviationweather.gov (NOAA), en cache 10 min par aérodrome. */
function awc_(type, icaos, extra) {
  var cache = CacheService.getScriptCache(), out = {}, manque = [];
  icaos.forEach(function (i) { var c = cache.get('awc:' + type + ':' + i); if (c) out[i] = JSON.parse(c); else manque.push(i); });
  if (manque.length) {
    var res = UrlFetchApp.fetch('https://aviationweather.gov/api/data/' + type + '?ids=' + manque.join(',') + '&format=json' + (extra || ''),
      { muteHttpExceptions: true, headers: { 'User-Agent': 'NiderLabs-Aviator/1.0' } });
    var data = []; if (res.getResponseCode() === 200) { try { data = JSON.parse(res.getContentText() || '[]'); } catch (e) { data = []; } }
    manque.forEach(function (i) {
      var lst = data.filter(function (x) { return String(x.icaoId || '').toUpperCase() === i; });
      var v = type === 'metar' ? lst.slice(0, 3) : lst.slice(0, 1);
      v = v.map(function (x) { var c = Object.assign({}, x); delete c.dbPopTime; delete c.rawOb_; return c; });
      out[i] = v;
      try { cache.put('awc:' + type + ':' + i, JSON.stringify(v), 600); } catch (e) { /* trop gros pour le cache : ignoré */ }
    });
  }
  return out;
}
function icaosDe_(m) { var r = reglagesDe_(m); return [r.icao, r.icao2, r.icao3].filter(function (x, i, a) { return x && a.indexOf(x) === i; }); }

function proBriefing_(jeton) {
  var m = montreDuJeton_(jeton), ic = icaosDe_(m);
  var apt = {};
  ic.forEach(function (i) { try { apt[i] = aviatorAeroportComplet_(i); } catch (e) { apt[i] = null; } });
  var tz = {}; try { tz = tzDecalages_(ic); } catch (e) { console.error(e && e.stack || e); }
  return { ok: true, icaos: ic, metar: awc_('metar', ic, '&hours=3'), taf: awc_('taf', ic), apt: apt, tz: tz, pro: proDe_(m), reglages: reglagesDe_(m), maj: Date.now() };
}
/** Aérodrome avec pistes (extrémités + orientation vraie) et coordonnées, 1 jour en cache. */
function aviatorAeroportComplet_(icao) {
  var cache = CacheService.getScriptCache(), deja = cache.get('aptc:' + icao);
  if (deja) return JSON.parse(deja);
  var res = UrlFetchApp.fetch('https://aviationweather.gov/api/data/airport?ids=' + icao + '&format=json', { muteHttpExceptions: true, headers: { 'User-Agent': 'NiderLabs-Aviator/1.0' } });
  var a = res.getResponseCode() === 200 ? (JSON.parse(res.getContentText() || '[]')[0] || null) : null;
  if (!a) return null;
  var out = { icao: icao, nom: texte_(a.name, 80), lat: a.lat, lon: a.lon, elev: a.elev, rwy: (a.runways || []).map(function (r) { return { id: String(r.id || ''), al: r.alignment, dim: r.dimension, surf: r.surface }; }) };
  cache.put('aptc:' + icao, JSON.stringify(out), 86400);
  return out;
}

/* ----- Résumés pour le cadran Pro (texte court, majuscules, anglais) ----- */
function catDe_(ceil, visSm) {
  if (ceil == null && visSm == null) return '';
  var c = ceil == null ? 99999 : ceil, v = visSm == null ? 99 : visSm;
  if (c < 500 || v < 1) return 'LIFR';
  if (c < 1000 || v < 3) return 'IFR';
  if (c <= 3000 || v <= 5) return 'MVFR';
  return 'VFR';
}
function visSm_(v) { if (v == null || v === '') return null; if (/\+/.test(String(v))) return 10; var n = parseFloat(v); return isFinite(n) ? n : null; }
function plafond_(clouds, vv) {
  var c = null;
  (clouds || []).forEach(function (x) { if ((x.cover === 'BKN' || x.cover === 'OVC' || x.cover === 'OVX') && isFinite(x.base) && (c == null || x.base < c)) c = x.base; });
  if (isFinite(vv) && vv != null && (c == null || vv * 100 < c)) c = vv * 100;
  return c;
}
function hz_(t) { return Utilities.formatDate(new Date(t * 1000), 'UTC', 'HH') + 'Z'; }
function tafLignes_(taf) {
  if (!taf || !taf.fcsts) return [];
  var now = Date.now() / 1000, rows = [];
  taf.fcsts.forEach(function (f) {
    if (f.timeTo && f.timeTo < now) return;
    var ch = f.fcstChange || '', pr = f.probability ? 'PROB' + f.probability + ' ' : '';
    var hdr = ch === 'FM' ? 'FM ' + hz_(f.timeFrom) : ch === 'BECMG' ? 'BECMG ' + hz_(f.timeFrom) : (ch === 'TEMPO' || pr) ? pr + (ch === 'TEMPO' ? 'TEMPO ' : '') + hz_(f.timeFrom) + '-' + hz_(f.timeTo) : (f.timeFrom <= now ? 'NOW' : 'FROM ' + hz_(f.timeFrom));
    var cat = catDe_(plafond_(f.clouds, f.vertVis), visSm_(f.visib));
    var w = isFinite(f.wspd) && f.wspd != null ? (isFinite(f.wdir) && f.wdir != null ? ('00' + f.wdir).slice(-3) : 'VRB') + ('0' + f.wspd).slice(-2) + (f.wgst ? 'G' + f.wgst : '') + 'KT' : '';
    var det = [cat, w, f.wxString || ''].filter(String).join(' ');
    if (!det) return;
    rows.push([hdr.trim(), det.slice(0, 22), cat]);
  });
  return rows.slice(0, 3);
}
function jours_(dateStr) { if (!dateStr) return null; var t = Date.parse(dateStr + 'T23:59:59Z'); return isFinite(t) ? Math.floor((t - Date.now()) / 86400000) : null; }
var MOIS_ = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
function jjmm_(t) { var d = new Date(t); return ('0' + d.getUTCDate()).slice(-2) + ' ' + MOIS_[d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2); }
/** Validité passagers / nuit (FCL.060 : 3 décollages et atterrissages en 90 jours ; nuit : 1 en 90 jours). */
function recence_(lg) {
  var ev = []; (lg || []).forEach(function (e) { for (var k = 0; k < (e.ldg || 0); k++) ev.push(Date.parse(e.d + 'T12:00:00Z')); });
  ev.sort(function (a, b) { return b - a; });
  var nuit = (lg || []).filter(function (e) { return (e.nl || 0) > 0; }).map(function (e) { return Date.parse(e.d + 'T12:00:00Z'); }).sort(function (a, b) { return b - a; });
  return { pax: ev.length >= 3 ? ev[2] + 90 * 86400000 : null, night: nuit.length ? nuit[0] + 90 * 86400000 : null };
}
/** Prorogation SEP par expérience (FCL.740.A) dans les 12 mois avant l'échéance. */
function sepProgres_(pro) {
  var fin = pro.dt.sep ? Date.parse(pro.dt.sep + 'T23:59:59Z') : null;
  if (!fin) return null;
  var deb = fin - 365 * 86400000, h = 0, pic = 0, ldg = 0, fi = false;
  pro.lg.forEach(function (e) { var t = Date.parse(e.d + 'T12:00:00Z'); if (t >= deb && t <= fin) { h += e.h || 0; if (e.pic) pic += e.h || 0; ldg += e.ldg || 0; if (e.fi && (e.h || 0) >= 1) fi = true; } });
  return { h: Math.round(h * 10) / 10, pic: Math.round(pic * 10) / 10, ldg: ldg, fi: fi, ok: h >= 12 && pic >= 6 && ldg >= 12 && fi };
}
function proMontre_(m) {
  var pro = proDe_(m), ic = icaosDe_(m), taf = awc_('taf', ic), tf = {};
  ic.forEach(function (i) { var t = (taf[i] || [])[0]; if (t) tf[i] = tafLignes_(t); });
  var cu = [], now = Date.now(), rc = recence_(pro.lg);
  var niv = function (t) { return t == null ? 2 : t < now ? 2 : t - now < 30 * 86400000 ? 1 : 0; };
  if (pro.lg.length) {
    cu.push(['PAX', rc.pax && rc.pax >= now ? 'TO ' + jjmm_(rc.pax) : 'NOT CURRENT', niv(rc.pax)]);
    cu.push(['NIGHT', rc.night && rc.night >= now ? 'TO ' + jjmm_(rc.night) : 'NOT CURRENT', rc.night && rc.night >= now ? niv(rc.night) : 1]);
  }
  [['SEP', pro.dt.sep], ['MEDICAL', pro.dt.med], ['ENGLISH', pro.dt.lpe]].forEach(function (x) {
    if (!x[1]) return; var t = Date.parse(x[1] + 'T23:59:59Z'); cu.push([x[0], t < now ? 'EXPIRED' : jjmm_(t), niv(t)]);
  });
  var sp = sepProgres_(pro);
  if (sp && !sp.ok && pro.dt.sep) cu.push(['SEP REVAL', sp.h + '/12H ' + sp.ldg + '/12 LDG', 1]);
  return { tf: tf, cu: cu.slice(0, 4) };
}

/* ======================= Feuille : utilitaires ======================= */
function classeur_(creerSiAbsent) {
  var actif = null;
  try { actif = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { actif = null; }
  if (actif) return actif;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  if (!creerSiAbsent) throw refus_("La feuille n'est pas installée. Lancez « installer ».", 'installation');
  var ss = SpreadsheetApp.create(nomSite_() + ' – Base (privée)');
  props.setProperty('SHEET_ID', ss.getId());
  return ss;
}
function feuille_(nom) {
  var ss = classeur_(false), sh = ss.getSheetByName(nom);
  // Onglets ajoutés après l'installation (Aviator METAR) : créés au premier besoin, sans relancer « installer »
  if (!sh && (nom === 'Montres' || nom === 'Aeroports' || nom === 'Comptes' || nom === 'Avis' || nom === 'Messages' || nom === 'Visites' || nom === 'Provenances' || nom === 'Equipes')) {
    sh = ss.insertSheet(nom);
    sh.getRange(1, 1, 1, ONGLETS[nom].length).setValues([ONGLETS[nom]]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, Math.max(sh.getMaxRows(), 2), ONGLETS[nom].length).setNumberFormat('@');
  }
  if (!sh) throw refus_("La feuille n'est pas installée (onglet " + nom + ' manquant). Lancez « installer ».', 'installation');
  // Colonnes ajoutées plus tard (ex. Pro) : en-tête complété au premier besoin
  if (ONGLETS[nom] && sh.getLastColumn() < ONGLETS[nom].length) sh.getRange(1, 1, 1, ONGLETS[nom].length).setValues([ONGLETS[nom]]);
  return sh;
}
function lire_(nom) {
  var sh = feuille_(nom), vals = sh.getDataRange().getValues();
  if (vals.length < 2) return [];
  var head = vals[0];
  return vals.slice(1).map(function (row, i) {
    var o = { _ligne: i + 2 };
    head.forEach(function (h, j) {
      var v = row[j];
      if (v === null || v === undefined) v = '';
      else if (!(v instanceof Date)) v = String(v).replace(/^'(?=[=+\-@])/, '');
      o[h] = v;
    });
    return o;
  });
}
function ajouter_(nom, obj) {
  var sh = feuille_(nom), head = ONGLETS[nom];
  var r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, head.length).setNumberFormat('@').setValues([head.map(function (h) { return sur_(obj[h]); })]);
}
function majLigne_(nom, pred, champs) {
  var sh = feuille_(nom), head = ONGLETS[nom], rows = lire_(nom);
  for (var i = 0; i < rows.length; i++) {
    if (!pred(rows[i])) continue;
    var cur = head.map(function (h) { return h in champs ? sur_(champs[h]) : sur_(rows[i][h]); });
    sh.getRange(rows[i]._ligne, 1, 1, head.length).setNumberFormat('@').setValues([cur]);
    return true;
  }
  throw refus_('Ligne introuvable.', 'introuvable');
}
function supprimerLignes_(nom, pred) {
  var sh = feuille_(nom), rows = lire_(nom);
  for (var i = rows.length - 1; i >= 0; i--) if (pred(rows[i])) sh.deleteRow(rows[i]._ligne);
}
function verrou_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw refus_('Le serveur est occupé. Réessayez dans un instant.', 'occupe');
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ======================= Compteur de visites ======================= */
/* Anonyme : on garde seulement le jour, la page, « téléphone » ou « ordinateur » et le site d'où l'on vient
   (nom de domaine seul). Ni cookie, ni adresse IP, ni identifiant. Les vues sont d'abord regroupées en mémoire
   (cache), puis ajoutées à la feuille toutes les 10 minutes par le passage régulier. */
var VISITES_SITES = { aviator: 'aviator', boarding: 'boarding' };
var VISITES_MAX_JOUR = 20000;
function visite_(req) {
  var p = String(req.p || '').split(/[?#]/)[0].toLowerCase().replace(/\/index\.html$/, '/');
  if (!/^\/[a-z0-9\/._-]{0,100}$/.test(p) || /\.\./.test(p)) throw refus_('Invalid.', 'donnees');
  if (!/\.[a-z0-9]+$/.test(p) && !/\/$/.test(p)) p += '/';
  var seg = p.split('/')[1] || '';
  if (seg === 'espace') return { ok: true };
  var site = VISITES_SITES[seg] || 'niderlabs';
  var tel = req.m === 't';
  var src = String(req.s || '').toLowerCase().replace(/^www\./, '');
  if (!/^[a-z0-9.-]{3,80}$/.test(src) || /(^|\.)niderlabs\.com$/.test(src)) src = '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return { ok: true };
  try {
    var c = CacheService.getScriptCache(), b = visitesTampon_(c), j = Utilities.formatDate(new Date(), 'Europe/Luxembourg', 'yyyy-MM-dd');
    var jour = b[j] || (b[j] = { n: 0, pg: {}, src: {} });
    if (jour.n >= VISITES_MAX_JOUR) return { ok: true };
    jour.n++;
    var k = site + '|' + p, v = jour.pg[k] || (jour.pg[k] = [0, 0, 0]);
    v[0]++; v[tel ? 1 : 2]++;
    if (src) jour.src[src] = (jour.src[src] || 0) + 1;
    c.put('vis:buf', JSON.stringify(b), 21600);
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function visitesTampon_(c) {
  try { return JSON.parse(c.get('vis:buf') || '{}') || {}; } catch (e) { return {}; }
}
/** Ajoute à la feuille les vues gardées en mémoire, puis vide la mémoire. */
function visitesVider_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return 0;
  var b;
  try {
    var c = CacheService.getScriptCache();
    b = visitesTampon_(c);
    if (!Object.keys(b).length) return 0;
    c.remove('vis:buf');
  } finally { lock.releaseLock(); }
  var n = 0;
  verrou_(function () {
    var shV = feuille_('Visites'), shP = feuille_('Provenances');
    var rv = lire_('Visites'), rp = lire_('Provenances'), iv = {}, ip = {}, nouvV = [], nouvP = [];
    rv.forEach(function (r) { iv[r.Date + '|' + r.Site + '|' + r.Page] = r; });
    rp.forEach(function (r) { ip[r.Date + '|' + r.Source] = r; });
    Object.keys(b).forEach(function (j) {
      Object.keys(b[j].pg).forEach(function (k) {
        var v = b[j].pg[k], cle = j + '|' + k, r = iv[cle], parts = k.split('|');
        n += v[0];
        if (r) {
          shV.getRange(r._ligne, 4, 1, 3).setNumberFormat('@').setValues([[String((Number(r.Vues) || 0) + v[0]), String((Number(r.Telephone) || 0) + v[1]), String((Number(r.Ordinateur) || 0) + v[2])]]);
        } else nouvV.push([j, parts[0], parts.slice(1).join('|'), String(v[0]), String(v[1]), String(v[2])]);
      });
      Object.keys(b[j].src).forEach(function (s) {
        var r = ip[j + '|' + s];
        if (r) shP.getRange(r._ligne, 3).setNumberFormat('@').setValue(String((Number(r.Vues) || 0) + b[j].src[s]));
        else nouvP.push([j, s, String(b[j].src[s])]);
      });
    });
    if (nouvV.length) shV.getRange(shV.getLastRow() + 1, 1, nouvV.length, 6).setNumberFormat('@').setValues(nouvV);
    if (nouvP.length) shP.getRange(shP.getLastRow() + 1, 1, nouvP.length, 3).setNumberFormat('@').setValues(nouvP);
    // une fois par jour : on efface les chiffres de plus de 25 mois (durée annoncée dans les politiques de confidentialité)
    var c2 = CacheService.getScriptCache();
    if (!c2.get('vis:menage')) {
      c2.put('vis:menage', '1', 86400);
      var limite = Utilities.formatDate(new Date(Date.now() - 761 * 86400000), 'Europe/Luxembourg', 'yyyy-MM-dd');
      supprimerLignes_('Visites', function (r) { return String(r.Date) < limite; });
      supprimerLignes_('Provenances', function (r) { return String(r.Date) < limite; });
    }
  });
  return n;
}
/** Installations Crosswind (cadran 1.x et appli A…) depuis le lancement public du 26/11/2026, pour l'espace
 *  d'administration (administrateurs seulement). Rien d'identifiant : code OACI, produit, dates de création et de dernier contact. */
function statsInstallations_(u) {
  exigerAdmin_(u);
  var debut = Date.UTC(2026, 10, 25, 23, 0, 0); // 26/11/2026 00:00, heure de Luxembourg
  var out = [];
  lire_('Montres').forEach(function (m) {
    var v = String(m.Version || ''), cree = Number(m.Cree) || 0;
    if (!/^(\d|A)/.test(v) || cree < debut) return;
    var code = String(m.Proche || '');
    if (!/^[A-Z0-9]{4}$/.test(code)) { try { var rg = JSON.parse(m.Reglages || '{}'); code = /^[A-Z0-9]{4}$/.test(String(rg.icao || '')) ? rg.icao : ''; } catch (e) { code = ''; } }
    out.push([code, /^A/.test(v) ? 'app' : 'face', cree, Number(m.Vu) || cree]);
  });
  return { ok: true, maintenant: Date.now(), debut: debut, montres: out };
}

/** Statistiques de visites pour l'espace d'administration (administrateurs seulement). */
function statsVisites_(u, jours) {
  exigerAdmin_(u);
  try { visitesVider_(); } catch (e) { console.error(e && e.stack || e); }
  jours = Math.max(1, Math.min(400, Number(jours) || 30));
  var depuis = Utilities.formatDate(new Date(Date.now() - (jours - 1) * 86400000), 'Europe/Luxembourg', 'yyyy-MM-dd');
  var parJour = {}, parPage = {}, parSite = {}, tel = 0, ordi = 0, src = {};
  lire_('Visites').forEach(function (r) {
    var d = String(r.Date); if (d < depuis) return;
    var v = Number(r.Vues) || 0;
    (parJour[d] = parJour[d] || {})[r.Site] = ((parJour[d] || {})[r.Site] || 0) + v;
    parPage[r.Site + '|' + r.Page] = (parPage[r.Site + '|' + r.Page] || 0) + v;
    parSite[r.Site] = (parSite[r.Site] || 0) + v;
    tel += Number(r.Telephone) || 0; ordi += Number(r.Ordinateur) || 0;
  });
  lire_('Provenances').forEach(function (r) { if (String(r.Date) >= depuis) src[r.Source] = (src[r.Source] || 0) + (Number(r.Vues) || 0); });
  var tri = function (o, max) { return Object.keys(o).map(function (k) { return [k, o[k]]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, max); };
  return { ok: true, jours: jours, depuis: depuis, parJour: parJour, parSite: parSite, pages: tri(parPage, 40), sources: tri(src, 20), telephone: tel, ordinateur: ordi };
}

/* ======================= Divers ======================= */
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function nomSite_() { return texte_(prop_('SITE_NOM'), 80) || CONFIG.NOM_SITE_DEFAUT; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function refus_(msg, code) { var e = new Error(msg); e.public = true; e.code = code; return e; }
function norm_(s) { return String(s || '').trim().toLowerCase(); }
function oui_(v) { v = String(v || '').trim().toLowerCase(); return v === 'oui' || v === 'x' || v === 'true' || v === '1' || v === 'yes'; }
function texte_(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max); }
/** Neutralise les saisies que Sheets prendrait pour une formule (=, +, -, @). */
function sur_(v) { v = v instanceof Date ? Utilities.formatDate(v, CONFIG.FUSEAU, 'yyyy-MM-dd') : String(v == null ? '' : v); return /^[=+\-@]/.test(v) ? "'" + v : v; }
function hash_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

/* ======================= Cadran vol (passagers) : données AeroDataBox ======================= */
// Clé lue dans l'onglet « config » (A: nom, B: valeur) ou, à défaut, dans les propriétés du script.
// Elle n'est jamais renvoyée ni journalisée.
/** Clé lue dans les propriétés du script, sinon dans l'onglet config (nom en A, valeur en B). Jamais renvoyée au navigateur. */
function cfgCle_(nom) {
  var k = PropertiesService.getScriptProperties().getProperty(nom);
  if (k) return String(k).trim();
  var sh = null;
  try { sh = classeur_(false).getSheetByName('config'); } catch (e) { sh = null; }
  if (!sh) return '';
  var v = sh.getDataRange().getValues();
  for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim().toUpperCase() === nom) return String(v[i][1] || '').replace(/[\s\u200B-\u200D\uFEFF"'“”]/g, '');
  return '';
}
/** Diagnostic des sources d'immatriculation (AirLabs, FlightAware AeroAPI) pour un vol : champs utiles seulement. */
function xDiag_(n) {
  var out = { ok: true, airlabs: null, aeroapi: null };
  var c = CacheService.getScriptCache(), kc = 'xdiag:' + n, prev = c.get(kc);
  if (prev) { var o = JSON.parse(prev); o.cache = true; return o; }
  var al = cfgCle_('AIRLABS_KEY'), fa = cfgCle_('AEROAPI_KEY');
  if (al) {
    try {
      var r = UrlFetchApp.fetch('https://airlabs.co/api/v9/flight?flight_iata=' + encodeURIComponent(n) + '&api_key=' + encodeURIComponent(al), { muteHttpExceptions: true });
      var j = null; try { j = JSON.parse(r.getContentText()); } catch (e) {}
      var d = j && j.response;
      out.airlabs = { http: r.getResponseCode(), err: j && j.error ? (j.error.message || j.error.code || 'erreur') : null,
        f: d ? { reg: d.reg_number || null, hex: d.hex || null, ac: d.aircraft_icao || null, st: d.status || null, dep: d.dep_iata, arr: d.arr_iata,
          gate: d.dep_gate || null, term: d.dep_terminal || null, dep_time: d.dep_time || null, dep_est: d.dep_estimated || null, model: d.model || null, built: d.built || null } : null };
    } catch (e) { out.airlabs = { erreur: String(e && e.message || e).slice(0, 120) }; }
  }
  if (fa) {
    try {
      var r2 = UrlFetchApp.fetch('https://aeroapi.flightaware.com/aeroapi/flights/' + encodeURIComponent(n) + '?max_pages=1', { muteHttpExceptions: true, headers: { 'x-apikey': fa } });
      var j2 = null; try { j2 = JSON.parse(r2.getContentText()); } catch (e) {}
      out.aeroapi = { http: r2.getResponseCode(), err: j2 && (j2.title || j2.detail) || null,
        vols: j2 && Array.isArray(j2.flights) ? j2.flights.slice(0, 4).map(function (f) { return { ident: f.ident, reg: f.registration || null, type: f.aircraft_type || null, st: f.status || null,
          o: f.origin && f.origin.code_iata, d: f.destination && f.destination.code_iata, out: f.scheduled_out || null, gate: f.gate_origin || null, term: f.terminal_origin || null, inb: f.inbound_fa_flight_id || null }; }) : null };
    } catch (e) { out.aeroapi = { erreur: String(e && e.message || e).slice(0, 120) }; }
  }
  // forme des clés (jamais leur valeur) : longueur, caractères inattendus, lignes en double
  function forme(nom, k) {
    var lignes = 0; try { classeur_(false).getSheetByName('config').getDataRange().getValues().forEach(function (r) { if (String(r[0]).trim().toUpperCase() === nom) lignes++; }); } catch (e) {}
    return { long: k.length, propre: /^[A-Za-z0-9_-]+$/.test(k), lignes: lignes, prop: !!PropertiesService.getScriptProperties().getProperty(nom) };
  }
  out.cles = { airlabs: al ? forme('AIRLABS_KEY', al) : false, aeroapi: fa ? forme('AEROAPI_KEY', fa) : false };
  c.put(kc, JSON.stringify(out), 20);
  return out;
}
/** Test : indicatif (AeroDataBox) -> avion qui l'émet (OpenSky) -> immatriculation (adsbdb). */
function csDiag_(n, d) {
  var c = CacheService.getScriptCache(), kc = 'csdiag:' + n + d, prev = c.get(kc);
  if (prev) { var o0 = JSON.parse(prev); o0.cache = true; return o0; }
  var out = { ok: true };
  if (!budgetAdb_()) return { ok: false, code: 'budget' };
  var r = volAppel_('/flights/number/' + n + '/' + d + '?withAircraftImage=false&withLocation=false');
  var l = r.code === 200 ? volChoisir_(r.data, '') : null;
  out.adb = { http: r.code, callSign: l && l.callSign || null, reg: l && l.aircraft && l.aircraft.reg || null, modeS: l && l.aircraft && l.aircraft.modeS || null, st: l && l.status };
  var cs = String(out.adb.callSign || '').toUpperCase().replace(/\s/g, '');
  if (cs) {
    var o = UrlFetchApp.fetch('https://opensky-network.org/api/states/all', { muteHttpExceptions: true });
    out.opensky = { http: o.getResponseCode() };
    if (o.getResponseCode() === 200) {
      var j = JSON.parse(o.getContentText()), st = (j.states || []).filter(function (x) { return String(x[1] || '').trim().toUpperCase() === cs; })[0];
      out.opensky.total = (j.states || []).length;
      out.opensky.trouve = st ? { hex: st[0], cs: String(st[1]).trim(), sol: st[8], lat: st[6], lon: st[5], vu: st[4] } : null;
      if (st) {
        var a = UrlFetchApp.fetch('https://api.adsbdb.com/v0/aircraft/' + encodeURIComponent(st[0]), { muteHttpExceptions: true });
        out.adsbdb = { http: a.getResponseCode() };
        try { var ad = JSON.parse(a.getContentText()).response.aircraft; out.adsbdb.reg = ad.registration; out.adsbdb.type = ad.type; out.adsbdb.owner = ad.registered_owner; } catch (e) {}
      }
    } else out.opensky.txt = o.getContentText().slice(0, 150);
  }
  c.put(kc, JSON.stringify(out), 60);
  return out;
}
/** ADS-B en direct (adsb.lol, sinon adsb.fi) : au sol ?, vitesse, altitude, position. Gardé 30 s. */
function adsLive_(hx) {
  hx = String(hx || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  if (!hx) return null;
  var c = CacheService.getScriptCache(), k = 'ads:' + hx, m = c.get(k);
  if (m) return JSON.parse(m);
  var a = null;
  ['https://api.adsb.lol/v2/hex/', 'https://opendata.adsb.fi/api/v2/hex/'].some(function (u) {
    try {
      compter_('radar'); var r = UrlFetchApp.fetch(u + hx, { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) return false;
      var j = JSON.parse(r.getContentText()), x = j.ac && j.ac[0];
      if (!x) return false;
      var lp = x.lastPosition || {};
      a = { gr: x.alt_baro === 'ground', alt: x.alt_baro === 'ground' ? 0 : Number(x.alt_baro) || null, gs: isFinite(Number(x.gs)) ? Math.round(Number(x.gs)) : null,
        la: x.lat != null ? x.lat : lp.lat, lo: x.lon != null ? x.lon : lp.lon, vu: Math.round(Number(x.seen) || 0), cs: String(x.flight || '').trim(), rg: x.r || '', tr: isFinite(Number(x.track)) ? Math.round(Number(x.track)) : isFinite(Number(x.true_heading)) ? Math.round(Number(x.true_heading)) : null };
      return true;
    } catch (e) { return false; }
  });
  c.put(k, JSON.stringify(a), 30);
  return a;
}
/** Code radar (Mode S) d'un avion d'après son immatriculation, s'il émet (adsb.lol, sinon adsb.fi). Gardé 6 h, échec 10 min. */
function adsParImmat_(rg) {
  rg = String(rg || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!rg) return '';
  var c = CacheService.getScriptCache(), k = 'adsrg:' + rg, m = c.get(k);
  if (m !== null) return m;
  var hx = '';
  ['https://api.adsb.lol/v2/registration/', 'https://opendata.adsb.fi/api/v2/registration/'].some(function (u) {
    try { compter_('radar_immat'); var r = UrlFetchApp.fetch(u + encodeURIComponent(rg), { muteHttpExceptions: true }); if (r.getResponseCode() !== 200) return false;
      var a = (JSON.parse(r.getContentText()).ac || [])[0]; if (a && a.hex) { hx = String(a.hex).toLowerCase(); return true; } } catch (e) {}
    return false;
  });
  c.put(k, hx, hx ? 21600 : 600);
  return hx;
}
/** Avions autour d'un point (rayon en milles nautiques) : adsb.lol, sinon adsb.fi. */
/** AirLabs (quota gratuit plus large) : porte, terminal et tapis aux moments où ils changent. Résultat dans rec.alx. */
function alBudget_() {
  var c = CacheService.getScriptCache(), k = 'al:' + Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd'), n = Number(c.get(k) || 0);
  if (n >= BOARDING.AIRLABS_JOUR) return false;
  c.put(k, String(n + 1), 90000); return true;
}
/** AirLabs : une requête (null si pas de réponse exploitable, [] si le vol est inconnu). */
function alAppel_(q) {
  var k = cfgCle_('AIRLABS_KEY'); if (!k || !alBudget_()) return null;
  compter_('airlabs');
  try {
    var r = UrlFetchApp.fetch('https://airlabs.co/api/v9/' + q + '&api_key=' + encodeURIComponent(k), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return null;
    var j = JSON.parse(r.getContentText() || '{}');
    if (j.error) return /not.?found/i.test(String(j.error.code || '') + ' ' + String(j.error.message || '')) ? [] : null;
    return j.response == null ? [] : j.response;
  } catch (e) { console.error(e); return null; }
}
/** Décalage horaire (secondes) entre l'heure locale et l'heure UTC données par AirLabs. */
function alZ_(loc, utc) {
  loc = String(loc || ''); utc = String(utc || '');
  if (/^\d{4}-\d\d-\d\d \d{1,2}:\d\d$/.test(loc) && /^\d{4}-\d\d-\d\d \d{1,2}:\d\d$/.test(utc))
    return (Date.parse(loc.replace(' ', 'T').replace(/T(\d):/, 'T0$1:') + ':00Z') - Date.parse(utc.replace(' ', 'T').replace(/T(\d):/, 'T0$1:') + ':00Z')) / 1000;
  var hm = function (x) { var m = x.match(/(\d{1,2}):(\d\d)$/); return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : null; };
  var a = hm(loc), b = hm(utc); if (a == null || b == null) return 0;
  var z = a - b; if (z > 14 * 3600) z -= 86400; if (z < -12 * 3600) z += 86400;
  return z;
}
/** Aéroport (position, ville) : demandé une seule fois à AirLabs puis gardé. */
function alAeroport_(iata, ville) {
  if (!/^[A-Z]{3}$/.test(iata || '')) return null;
  var props = PropertiesService.getScriptProperties(), k = 'apl:' + iata, a = null;
  try { a = JSON.parse(props.getProperty(k) || 'null'); } catch (e) {}
  if (a && (a.v || !ville)) return a;
  if (!a) {
    var r = alAppel_('airports?iata_code=' + iata), x = Array.isArray(r) ? r[0] : r;
    if (!x || x.lat == null) return null;
    a = { la: Math.round(Number(x.lat) * 10000) / 10000, lo: Math.round(Number(x.lng) * 10000) / 10000, i: String(x.icao_code || '').toUpperCase(), nm: String(x.name || ''), v: '' };
  }
  if (ville) a.v = String(ville);
  try { props.setProperty(k, JSON.stringify(a)); } catch (e) {}
  return a;
}
function alVille_(a, ville) { return ville || (a && (a.v || a.nm.replace(/\b(International|Intl\.?|Airport|Aeroporto|Aéroport|Flughafen)\b/gi, '').replace(/\s+/g, ' ').trim())) || ''; }
/** Vol du jour vu par AirLabs, au même format que volNorme_. */
function alNorme_(n, x) {
  var ts = function (v) { return v ? Number(v) : null; };
  var st = { scheduled: 'Expected', active: 'EnRoute', 'en-route': 'EnRoute', landed: 'Arrived', cancelled: 'Canceled', diverted: 'Diverted' }[String(x.status || '')] || 'Unknown';
  var sd = ts(x.dep_time_ts), sa = ts(x.arr_time_ts), parti = /EnRoute|Arrived|Diverted/.test(st);
  var p1 = alAeroport_(x.dep_iata, x.dep_city), p2 = alAeroport_(x.arr_iata, x.arr_city);
  var ed0 = ts(x.dep_actual_ts) || ts(x.dep_estimated_ts) || (sd && x.dep_delayed ? sd + Number(x.dep_delayed) * 60 : sd);
  var ea0 = ts(x.arr_actual_ts) || ts(x.arr_estimated_ts) || (sa && x.arr_delayed ? sa + Number(x.arr_delayed) * 60 : sa);
  if (sa && ea0 === sa && ed0 && sd && ed0 > sd) ea0 = sa + (ed0 - sd);   // départ retardé, arrivée pas encore recalculée
  return {
    n: n, al: String(x.airline_name || ''), ali: String(x.airline_icao || '').toUpperCase(),
    o: String(x.dep_iata || ''), oi: String(x.dep_icao || (p1 && p1.i) || ''), oc: alVille_(p1, x.dep_city),
    a: String(x.arr_iata || ''), ai: String(x.arr_icao || (p2 && p2.i) || ''), ac2: alVille_(p2, x.arr_city),
    st: st, sd: sd, ed: ed0, sa: sa, ea: ea0,
    oz: alZ_(x.dep_time, x.dep_time_utc), az: alZ_(x.arr_time, x.arr_time_utc),
    g: String(x.dep_gate || ''), t: String(x.dep_terminal || ''), ck: '', ta: String(x.arr_terminal || ''), ag: String(x.arr_gate || ''), b: String(x.arr_baggage || ''),
    tk: parti ? ts(x.dep_actual_ts) : null, ln: st === 'Arrived' ? ts(x.arr_actual_ts) : null, pa: ts(x.arr_estimated_ts) || 0,
    ola: p1 ? p1.la : null, olo: p1 ? p1.lo : null, ala: p2 ? p2.la : null, alo: p2 ? p2.lo : null,
    md: String(x.model || ''), rg: String(x.reg_number || ''), src: 'al'
  };
}
/** Vol prévu d'après les horaires réguliers AirLabs (jours à l'avance). */
function alRoute_(n, d, r) {
  var oz = alZ_(r.dep_time, r.dep_time_utc), az = alZ_(r.arr_time, r.arr_time_utc);
  var hh = String(r.dep_time || '').match(/(\d{1,2}):(\d\d)/); if (!hh) return null;
  var sd = Date.parse(d + 'T' + ('0' + hh[1]).slice(-2) + ':' + hh[2] + ':00Z') / 1000 - oz, sa = r.duration ? sd + Number(r.duration) * 60 : null;
  var p1 = alAeroport_(r.dep_iata, ''), p2 = alAeroport_(r.arr_iata, '');
  return {
    n: n, al: '', o: String(r.dep_iata || ''), oi: String(r.dep_icao || (p1 && p1.i) || ''), oc: alVille_(p1, ''),
    a: String(r.arr_iata || ''), ai: String(r.arr_icao || (p2 && p2.i) || ''), ac2: alVille_(p2, ''),
    st: 'Expected', sd: sd, ed: sd, sa: sa, ea: sa, oz: oz, az: az,
    g: '', t: '', ck: '', ta: '', ag: '', b: '', tk: null, ln: null, pa: 0,
    ola: p1 ? p1.la : null, olo: p1 ? p1.lo : null, ala: p2 ? p2.la : null, alo: p2 ? p2.lo : null,
    md: '', rg: '', src: 'alr'
  };
}
/** AirLabs d'abord : { f } si le vol est trouvé, { rien: true } s'il est inconnu, null sans réponse. */
function alVol_(n, d, o) {
  var now = Date.now() / 1000, jour = Date.parse(d + 'T00:00:00Z') / 1000;
  if (!cfgCle_('AIRLABS_KEY')) return null;
  if (jour - now < 36 * 3600 && jour - now > -36 * 3600) {
    var x = alAppel_('flight?flight_iata=' + encodeURIComponent(n));
    if (x && !Array.isArray(x) && String(x.dep_time || '').slice(0, 10) === d && (!o || !x.dep_iata || x.dep_iata === o)) return { f: alNorme_(n, x) };
  }
  var rs = alAppel_('routes?flight_iata=' + encodeURIComponent(n));
  if (rs == null) return null;
  rs = (Array.isArray(rs) ? rs : [rs]).filter(function (r) { return r && r.dep_time; });
  if (o) rs = rs.filter(function (r) { return r.dep_iata === o; });
  if (!rs.length) return { rien: true };
  var jd = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(d + 'T12:00:00Z').getUTCDay()];
  var ce = rs.filter(function (r) { return !Array.isArray(r.days) || !r.days.length || r.days.indexOf(jd) >= 0; });
  if (!ce.length) return o ? { f: null } : { rien: true };
  ce.sort(function (a, b) { return (Number(b.counter) || 0) - (Number(a.counter) || 0); });
  var f = alRoute_(n, d, ce[0]);
  return f ? { f: f } : { f: null };
}
function alSuivre_(rec, v) {
  var f = rec && rec.f, now = Date.now() / 1000;
  if (!f || !f.sd || /^Canceled/.test(f.st)) return;
  var x = rec.alx || {}, dep = f.ed || f.sd, arr = f.ea || f.sa || dep + 3 * 3600, envol = !!(f.tk || f.atk), pose = f.st === 'Arrived' || !!f.ald;
  var porte = x.g || f.g, tapis = x.b || f.b, attente = 0;
  // deux voyageurs ou plus ont confirmé : pas besoin d'appeler AirLabs pour ça
  try { var cw = foule_(v.n, v.d); if (!porte && cw.g && cw.g.n >= 2 && !cw.g.c) porte = cw.g.v; if (!tapis && cw.b && cw.b.n >= 2 && !cw.b.c) { tapis = cw.b.v; x.bc = 1; } } catch (e) {}
  var props = PropertiesService.getScriptProperties(), gl = null;
  try { gl = JSON.parse(props.getProperty('gl:' + f.o) || 'null'); } catch (e) {}
  var avance = Math.max(45, Math.min(150, (gl && gl.m || 80) + 15)) * 60;  // heure habituelle d'annonce de la porte à cet aéroport (+15 min)
  if (!envol && now > dep - avance && now < dep) {
    if (!porte) attente = 900;                                 // porte pas encore connue : toutes les 15 min
    else if (!x.gc && now > dep - 2400) attente = 1;           // porte connue : un seul contrôle vers 40 min avant (changement de porte)
  }
  if ((pose || now > arr - 900) && now < arr + 4500 && !(tapis && x.bc)) attente = 600;    // tapis, puis une confirmation
  if (!attente || now - (x.tc || 0) < attente || !alBudget_()) return;
  var k = cfgCle_('AIRLABS_KEY'); if (!k) return;
  compter_('airlabs');
  try {
    var r = UrlFetchApp.fetch('https://airlabs.co/api/v9/flight?flight_iata=' + encodeURIComponent(v.n) + '&api_key=' + encodeURIComponent(k), { muteHttpExceptions: true });
    x.tc = Math.round(now);
    var j = JSON.parse(r.getContentText() || '{}'), d = j && j.response;
    if (d && (!d.dep_iata || d.dep_iata === f.o) && (!d.dep_time || String(d.dep_time).slice(0, 10) === v.d)) {
      var avant = porte;
      if (d.dep_gate) { x.g = String(d.dep_gate); if (!avant) { var m = Math.round((dep - now) / 60); gl = gl || { n: 0, m: m }; gl.m = Math.round((gl.m * gl.n + m) / (gl.n + 1)); gl.n = Math.min(gl.n + 1, 20); try { props.setProperty('gl:' + f.o, JSON.stringify(gl)); } catch (e) {} } }
      if (d.dep_terminal) x.t = String(d.dep_terminal);
      if (d.arr_baggage) { if (x.b && pose) x.bc = 1; x.b = String(d.arr_baggage); if (pose && !x.bc && tapis === x.b) x.bc = 1; }
      if (d.arr_gate) x.ag = String(d.arr_gate);
      if (d.arr_terminal) x.ta = String(d.arr_terminal);
      if (porte && !envol && now > dep - 2400) x.gc = 1;
      x.t2 = Math.round(now);
      // changement de porte vu par AirLabs : même alerte qu'avec AeroDataBox
      if (avant && x.g && avant !== x.g && f.g !== x.g) { rec.gp = avant; rec.gpt = Math.round(now); try { boardingAlerter_(v.n, v.d, f, [f.n.replace(/^([A-Z0-9]{2})(\d)/, '$1 $2') + ' gate changed to ' + x.g + '.']); } catch (e) {} }
    }
  } catch (e) { console.error(e); }
  // AirLabs n'a pas la porte à 50 min du départ (certains aéroports) : AeroDataBox une seule fois pour ce vol, s'il reste du quota
  if (!x.g && !porte && !envol && !x.ga && now > dep - 3000 && now < dep && budgetAdb_()) {
    x.ga = 1;
    try { var ra = volAppel_('/flights/number/' + v.n + '/' + v.d + '?withAircraftImage=false&withLocation=false'); if (ra.code === 200) { var la = volChoisir_(ra.data, f.o), fa = la ? volNorme_(la) : null; if (fa && fa.g) x.g = fa.g; } } catch (e) { console.error(e); }
  }
  rec.alx = x;
  try { props.setProperty('bv:' + v.n + ':' + v.d, JSON.stringify(rec)); } catch (e) {}
}
/** Suit l'avion reconnu (f.hx) : note décollage (atk), atterrissage (ald) et dernier point vu (lst). */
function adsSuivre_(rec, v) {
  var f = rec && rec.f, now = Date.now() / 1000;
  if (!f || f.st === 'Arrived' || f.ald) return null;
  var dep = f.ed || f.sd, arr = f.ea || f.sa || dep + 3 * 3600;
  if (now < dep - 5400 || now > arr + 3 * 3600) return null;
  // immatriculation connue (AeroDataBox) : on retrouve le code radar de l'avion, sans « I'm on board »
  if (!f.hx && f.rg) { var hx = adsParImmat_(f.rg); if (hx) { f.hx = hx; rec.f = f; try { PropertiesService.getScriptProperties().setProperty('bv:' + v.n + ':' + v.d, JSON.stringify(rec)); } catch (e) {} } }
  if (!f.hx) return null;
  var lv = adsLive_(f.hx), ecrire = false, envol = !!(f.tk || f.atk);
  // le radar montre une autre immatriculation que celle du vol : mauvais avion, on suit le bon par son immatriculation
  var autreCie = lv && lv.cs && !cieOk_(f, lv.cs);
  if (lv && ((lv.rg && f.rg && String(lv.rg).toUpperCase() !== String(f.rg).toUpperCase()) || autreCie)) {
    if (autreCie && f.abm) f.rg = '';   // immatriculation venue du mauvais avion
    delete f.hx; delete f.atk; delete f.lst; rec.f = f;
    var hx2 = adsParImmat_(f.rg); if (hx2) f.hx = hx2;
    try { PropertiesService.getScriptProperties().setProperty('bv:' + v.n + ':' + v.d, JSON.stringify(rec)); } catch (e) {}
    if (!f.hx) return null;
    lv = adsLive_(f.hx); envol = !!(f.tk || f.atk);
  }
  var pres = function (la, lo) { return f.ala != null && la != null && distKm_(la, lo, f.ala, f.alo) < 8; };
  if (lv) {
    var t = Math.round(now - (lv.vu || 0));
    if (!lv.gr && !envol) { f.atk = t; envol = true; ecrire = true; }
    if (lv.gr && envol && pres(lv.la, lv.lo)) { f.ald = t; ecrire = true; }
    f.lst = { t: t, gr: lv.gr, la: lv.la, lo: lv.lo, alt: lv.alt }; ecrire = true;
  } else if (envol && f.lst && pres(f.lst.la, f.lst.lo) && (f.lst.gr || (f.lst.alt || 0) < 1500) && now > arr - 1800) {
    // plus de signal (transpondeur coupé au poste) : dernier point vu au sol, ou en finale, à l'arrivée
    f.ald = f.lst.t; ecrire = true;
  }
  if (ecrire) { rec.f = f; try { PropertiesService.getScriptProperties().setProperty('bv:' + v.n + ':' + v.d, JSON.stringify(rec)); } catch (e) {} }
  return lv;
}
/** Véhicule de piste, obstacle ou balise (pas un avion) : « GND », catégorie C*. */
function vehiculeSol_(x) { return /^GND$|^TWR$|^GRND/i.test(x.rg || '') || /^GND$|^TWR$/i.test(x.t || '') || /^C/i.test(x.ct || ''); }
function adsAutour_(la, lo, nm) {
  var urls = ['https://api.adsb.lol/v2/point/' + la + '/' + lo + '/' + nm, 'https://opendata.adsb.fi/api/v3/lat/' + la + '/lon/' + lo + '/dist/' + nm], out = null;
  urls.some(function (u) {
    try {
      compter_('radar_autour'); var r = UrlFetchApp.fetch(u, { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) return false;
      var j = JSON.parse(r.getContentText());
      out = (j.ac || []).filter(function (x) { return x.hex && (x.lat != null || x.lastPosition); }).map(function (x) {
        var lp = x.lastPosition || {};
        var a0 = { hx: x.hex, rg: x.r || '', t: x.t || '', cs: String(x.flight || '').trim(), la: x.lat != null ? x.lat : lp.lat, lo: x.lon != null ? x.lon : lp.lon, gr: x.alt_baro === 'ground', gs: Number(x.gs) || 0,
          alt: x.alt_baro === 'ground' ? 0 : Number(x.alt_baro) || 0, ct: String(x.category || ''), vu: Number(x.seen) || 0, vp: Number(x.seen_pos != null ? x.seen_pos : lp.seen_pos) || 0, tr: Number(x.track != null ? x.track : x.true_heading) };
        // avion qui roule : position prolongée selon sa vitesse et son cap depuis le dernier point reçu
        if (a0.gs > 2 && isFinite(a0.tr) && a0.vp > 1 && a0.vp < 180) {
          var dkm = a0.gs * 1.852 * a0.vp / 3600, rad = a0.tr * Math.PI / 180;
          a0.la += dkm * Math.cos(rad) / 111.2; a0.lo += dkm * Math.sin(rad) / (111.2 * Math.cos(a0.la * Math.PI / 180));
        }
        return a0;
      });
      return out.length > 0;
    } catch (e) { return false; }
  });
  return out || [];
}
/** « Not my plane » : oublie l'avion reconnu à bord (immatriculation et suivi en direct). */
function boardingPasMonAvion_(jeton, n, d) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  n = n.toUpperCase().replace(/\s/g, '');
  if (!b.v.some(function (x) { return x.n === n && x.d === d; })) throw refus_('Flight not found.', 'introuvable');
  var props = PropertiesService.getScriptProperties(), k = 'bv:' + n + ':' + d, rec = null;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { rec = null; }
  if (rec && rec.f && rec.f.hx) { delete rec.f.hx; delete rec.f.atk; rec.f.rg = ''; rec.t = 0; props.setProperty(k, JSON.stringify(rec)); }
  return { ok: true, vols: boardingListe_(b, false), enregistres: b.v };
}
/* ---------- Signalements des voyageurs (porte, embarquement, tapis, files d'attente) ---------- */
var FILES = ['sec', 'fast', 'eu', 'neu', 'us', 'vis'];
function idVoyageur_(p) { return String(hash_('v:' + p.t + ':' + p.id)).slice(0, 12); }
function listeLire_(k) { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(k) || '[]'); } catch (e) { return []; } }
function listeEcrire_(k, l, garde) {
  var now = Date.now() / 1000; l = l.filter(function (r) { return now - r.t < garde; }).slice(-80);
  if (l.length) PropertiesService.getScriptProperties().setProperty(k, JSON.stringify(l)); else PropertiesService.getScriptProperties().deleteProperty(k);
}
/** Avis des voyageurs sur un vol : valeur la plus confirmée (voyageurs distincts) et contestation récente. */
function foule_(n, d) {
  var l = listeLire_('cw:' + n + ':' + d), now = Date.now() / 1000, out = {};
  ['g', 'b'].forEach(function (k) {
    var par = {};
    l.filter(function (r) { return r.k === k && now - r.t < (k === 'b' ? 3 * 3600 : 5400); }).forEach(function (r) { var o = par[r.v] = par[r.v] || { v: r.v, u: {}, t: 0 }; o.u[r.u] = 1; o.t = Math.max(o.t, r.t); });
    var vals = Object.keys(par).map(function (v) { var o = par[v]; return { v: v, n: Object.keys(o.u).length, t: o.t }; }).sort(function (a, b) { return b.n - a.n || b.t - a.t; });
    if (vals.length) out[k] = { v: vals[0].v, n: vals[0].n, t: vals[0].t, c: vals.length > 1 && vals[1].t > vals[0].t ? vals[1].v : '' };
  });
  var bd = {}, tb = 0; l.filter(function (r) { return r.k === 'bd' && now - r.t < 3600; }).forEach(function (r) { bd[r.u] = 1; tb = Math.max(tb, r.t); });
  if (tb) out.bd = { n: Object.keys(bd).length, t: tb };
  return out;
}
/** Nombre de voyageurs Boarding par vol (carte gardée 10 min), affiché seulement à partir de 3. */
function paxCarte_() {
  var c = CacheService.getScriptCache(), m = c.get('paxmap');
  if (m) return JSON.parse(m);
  var o = {};
  try { proprios_().forEach(function (p) { boardingDe_(p.row).v.forEach(function (v) { var k = v.n + ':' + v.d; o[k] = (o[k] || 0) + 1; }); }); } catch (e) { console.error(e); }
  try { c.put('paxmap', JSON.stringify(o), 600); } catch (e) {}
  return o;
}
function boardingSignaler_(jeton, n, d, k, val) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  n = n.toUpperCase().replace(/\s/g, '');
  if (!b.v.some(function (x) { return x.n === n && x.d === d; })) throw refus_('Flight not found.', 'introuvable');
  if (['g', 'b', 'bd'].indexOf(k) < 0) throw refus_('Unknown report.', 'donnees');
  val = k === 'bd' ? '1' : String(val || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  if (!val) throw refus_(k === 'g' ? 'Type the gate shown on the screens.' : 'Type the belt number.', 'donnees');
  var u = idVoyageur_(p), now = Math.round(Date.now() / 1000), key = 'cw:' + n + ':' + d, lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    var l = listeLire_(key).filter(function (r) { return !(r.u === u && r.k === k); });  // un avis par voyageur et par sujet (le dernier compte)
    l.push({ k: k, v: val, t: now, u: u });
    listeEcrire_(key, l, 6 * 3600);
  } finally { lock.releaseLock(); }
  return { ok: true, vols: boardingListe_(b, false), enregistres: b.v };
}
/** Attente aux files d'un aéroport : médiane des 60 dernières minutes, par file. */
function filesAeroport_(ap) {
  var l = listeLire_('q:' + ap), now = Date.now() / 1000, out = {};
  FILES.forEach(function (q) {
    var r = l.filter(function (x) { return x.q === q && now - x.t < 3600; }).sort(function (a, b) { return a.m - b.m; });
    if (r.length) out[q] = { m: r[Math.floor(r.length / 2)].m, n: r.length, t: Math.max.apply(null, r.map(function (x) { return x.t; })) };
  });
  return out;
}
function boardingFiles_(jeton, ap) {
  proprioDuJeton_(jeton);
  ap = String(ap || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  return { ok: true, ap: ap, files: ap.length === 3 ? filesAeroport_(ap) : {} };
}
function boardingFile_(jeton, ap, q, m) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  ap = String(ap || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3); m = Math.round(Number(m));
  if (FILES.indexOf(q) < 0 || !(m >= 0 && m <= 240)) throw refus_('Unknown queue.', 'donnees');
  // seulement pour un aéroport d'un de ses vols (limite les faux avis)
  var ok = b.v.some(function (v) { var r = null; try { r = JSON.parse(PropertiesService.getScriptProperties().getProperty('bv:' + v.n + ':' + v.d) || 'null'); } catch (e) {} return r && r.f && (r.f.o === ap || r.f.a === ap); });
  if (!ok) throw refus_('Add a flight from or to this airport first.', 'donnees');
  var u = idVoyageur_(p), now = Math.round(Date.now() / 1000), key = 'q:' + ap, lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    var l = listeLire_(key).filter(function (r) { return !(r.u === u && r.q === q && now - r.t < 1800); });
    l.push({ q: q, m: m, t: now, u: u });
    listeEcrire_(key, l, 3 * 3600);
  } finally { lock.releaseLock(); }
  return { ok: true, ap: ap, files: filesAeroport_(ap) };
}
/** Compteur anonyme des essais de position (« Use my location », « I'm on board », départ) : résultat et navigateur, jamais la position. Lisible via ?a=conso. */
function boardingLoc_(w, r, nav) {
  if (['reglage', 'abord', 'ici'].indexOf(w) < 0 || ['ok', 'refus', 'signal', 'delai', 'absent'].indexOf(r) < 0 ||
      ['samsung', 'chrome-android', 'android', 'ios', 'autre'].indexOf(nav) < 0) throw refus_('Invalid.', 'donnees');
  compter_('loc_' + w + '_' + r + '_' + nav);
  return { ok: true };
}
function boardingAbord_(jeton, n, d, la, lo) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  n = n.toUpperCase().replace(/\s/g, '');
  var v = b.v.filter(function (x) { return x.n === n && x.d === d; })[0];
  if (!v) throw refus_('Flight not found.', 'introuvable');
  if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) throw refus_('Your position is not available.', 'donnees');
  la = Math.round(la * 10000) / 10000; lo = Math.round(lo * 10000) / 10000;
  var props = PropertiesService.getScriptProperties(), k = 'bv:' + n + ':' + d, rec = null;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { rec = null; }
  if (!rec || !rec.f) throw refus_('Flight data not loaded yet. Try again in a minute.', 'introuvable');
  // « I'm on board » est noté tout de suite ; l'avion est reconnu maintenant s'il émet déjà, sinon dès que son transpondeur s'allume (roulage)
  rec.f.ab = rec.f.ab || Math.round(Date.now() / 1000);
  var r0 = abordChercher_(rec, la, lo, true);
  if (r0) {
    abordRetenir_(rec, r0, r0.km == null ? 'immatriculation officielle (au clic)' : 'avion tout proche (au clic)'); props.setProperty(k, JSON.stringify(rec));
    return { ok: true, rg: rec.f.rg || '', t: r0.t || '', m: r0.km != null ? Math.round(r0.km * 1000) : null, vols: boardingListe_(b, false), enregistres: b.v };
  }
  // pas encore : on garde la position le temps de la recherche (60 min au plus, effacée dès que l'avion est trouvé)
  var off = String(rec.f.rg || '').toUpperCase();
  rec.f.abp = { t: Math.round(Date.now() / 1000), la: la, lo: lo, x: (rec.abx || []).slice(0, 40) };
  delete rec.abx;
  props.setProperty(k, JSON.stringify(rec));
  abordListe_(n + ':' + d, true);
  return { ok: true, attente: true, rg: off, vols: boardingListe_(b, false), enregistres: b.v };
}
/** Avions candidats autour de la position du voyageur. premier = au moment du clic (avion tout proche), sinon relance (nouvel avion qui émet près de la porte). */
function abordChercher_(rec, la, lo, premier) {
  var f = rec.f, off = String(f.rg || '').toUpperCase();
  // immatriculation officielle connue : cet avion-là seulement, où qu'il soit
  if (off && !/^GND$/.test(off)) { var hx0 = adsParImmat_(off); return hx0 ? { hx: hx0, rg: off, t: '', km: null } : null; }
  if (la == null || lo == null) return null;
  // même famille d'avion que le vol (737, A320…) : départage les avions voisins
  var fam = /737|B3[89]M|B73/i.test(f.md || '') ? /^B3[789]M|^B73/ : /A3[12][019]|A3[12]N|A20N|A21N/i.test(f.md || '') ? /^A3[12]|^A2[01]N/ : null;
  var tous = adsAutour_(la, lo, 3).map(function (x) { x.km = distKm_(la, lo, x.la, x.lo); return x; })
    .filter(function (x) { return isFinite(x.km) && x.vu < 240 && (x.gr || x.km < 2) && !vehiculeSol_(x); });
  var deja = (f.abp && f.abp.x) || [];
  if (!premier) {
    // relance : l'avion a pu quitter la porte (roulage) ou venir de décoller → plus large, mais il faut l'indicatif de la bonne compagnie
    var ali = f.ali || CIE_OACI[String(f.n || '').slice(0, 2)] || '';
    var cap = (f.ala != null && f.ola != null) ? Math.atan2((f.alo - f.olo) * Math.cos(f.ola * Math.PI / 180), f.ala - f.ola) * 180 / Math.PI : null;
    tous = adsAutour_(la, lo, 12).map(function (x) { x.km = distKm_(la, lo, x.la, x.lo); return x; })
      .filter(function (x) { return isFinite(x.km) && x.vu < 120 && !vehiculeSol_(x) && deja.indexOf(x.hx) < 0; });
    var c2 = tous.filter(function (x) {
      if (!ali || !/^[A-Z]{3}\d/.test(x.cs || '') || !cieOk_(f, x.cs)) return false;
      if (fam && x.t && !fam.test(x.t)) return false;
      if (x.gr) return x.km < 5 && x.gs > 2;                                   // roulage
      var alt = Number(x.alt) || 0;
      if (alt > 12000 || x.km > 25) return false;                              // vient de décoller
      if (cap != null && isFinite(x.tr)) { var dc = Math.abs(((x.tr - cap) % 360 + 540) % 360 - 180); if (dc > 70) return false; }
      return true;
    }).sort(function (a, b) { return a.km - b.km; });
    return c2.length === 1 ? c2[0] : null;   // un seul candidat sûr, sinon on attend (preuve par le mouvement)
  }
  // indicatif radio d'une autre compagnie (ex. Vueling à côté d'un Lufthansa) : jamais retenu
  var cand = tous.filter(function (x) { return cieOk_(f, x.cs) && (premier ? x.km < 0.3 : x.km < 0.8 && deja.indexOf(x.hx) < 0); })
    .map(function (x) { x.sc = x.km - (fam && fam.test(x.t) ? 0.4 : 0) + (x.gr ? 0 : 0.5); return x; })
    .sort(function (a, b) { return a.sc - b.sc; });
  if (premier) rec.abx = tous.filter(function (x) { return x.km >= 0.3; }).map(function (x) { return x.hx; });   // avions déjà en émission plus loin : pas le nôtre
  return cand[0] || null;
}
/** Code OACI de la compagnie du vol (indicatif radio : DLH, RYR…) et familles qui volent sous le même numéro. */
var CIE_OACI = { LH: 'DLH', LG: 'LGL', FR: 'RYR', U2: 'EZY', VY: 'VLG', LX: 'SWR', AF: 'AFR', KL: 'KLM', BA: 'BAW', EW: 'EWG', OS: 'AUA', SN: 'BEL', TP: 'TAP', IB: 'IBE', W6: 'WZZ', EN: 'DLA', A3: 'AEE', TK: 'THY', EK: 'UAE', QR: 'QTR', DL: 'DAL', UA: 'UAL', AA: 'AAL', SK: 'SAS', AY: 'FIN', LO: 'LOT', AZ: 'ITY', UX: 'AEA', V7: 'VOE', HV: 'TRA', TO: 'TVF', DY: 'NOZ', D8: 'NSZ', WK: 'EDW', '4Y': 'OCN', I2: 'IBS', BT: 'BTI', OU: 'CTN', JU: 'ASL' };
var CIE_FAMILLES = [['RYR', 'MAY', 'RYS', 'LDM', 'RUK'], ['DLH', 'CLH', 'DLA', 'OCN'], ['EZY', 'EJU', 'EZS'], ['IBE', 'IBS', 'ANE'], ['AFR', 'HOP'], ['KLM', 'KLC'], ['WZZ', 'WMT', 'WUK'], ['SWR', 'EDW'], ['AUA'], ['NOZ', 'NSZ']];
function cieOk_(f, cs) {
  var pref = (String(cs || '').toUpperCase().match(/^([A-Z]{3})\d/) || [])[1];
  if (!pref) return true;   // pas d'indicatif radio : on ne peut pas trancher
  var ali = f.ali || CIE_OACI[String(f.n || '').slice(0, 2)] || '';
  if (!ali) return true;
  if (pref === ali) return true;
  return CIE_FAMILLES.some(function (g) { return g.indexOf(pref) >= 0 && g.indexOf(ali) >= 0; });
}
function abordRetenir_(rec, c0, methode) {
  rec.f.hx = c0.hx; if (c0.rg) rec.f.rg = c0.rg; rec.f.abm = Math.round(Date.now() / 1000);
  // pour vérifier après coup : comment l'avion a été reconnu
  rec.f.abq = methode || (c0.km == null ? 'immatriculation officielle' : 'compagnie + position');
  delete rec.f.abp; delete rec.abx;
  try { CacheService.getScriptCache().remove('ads:' + c0.hx); } catch (e) {}
}
function abordListe_(cle, ajouter) {
  var props = PropertiesService.getScriptProperties(), l = [];
  try { l = JSON.parse(props.getProperty('abp:liste') || '[]'); } catch (e) { l = []; }
  var i = l.indexOf(cle);
  if (ajouter && i < 0) l.push(cle); else if (!ajouter && i >= 0) l.splice(i, 1); else return l;
  props.setProperty('abp:liste', JSON.stringify(l.slice(-50)));
  return l;
}
/** Relance de la recherche pour un vol en attente ; true si la recherche est terminée (trouvé ou abandonnée). */
function abordReessayer_(cle) {
  var props = PropertiesService.getScriptProperties(), rec = null, k = 'bv:' + cle;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) {}
  if (!rec || !rec.f || !rec.f.abp || rec.f.hx) { abordListe_(cle, false); return true; }
  var f = rec.f, now = Date.now() / 1000, envol = !!(f.tk || f.atk);
  var c0 = null;
  try { c0 = abordChercher_(rec, f.abp.la, f.abp.lo, false); } catch (e) { console.error(e); }
  if (c0) { abordRetenir_(rec, c0, c0.km == null ? 'immatriculation officielle (relance)' : (c0.gr ? 'compagnie, roulage (relance)' : 'compagnie, après décollage (relance)')); props.setProperty(k, JSON.stringify(rec)); abordListe_(cle, false); return true; }
  if (now - f.abp.t > 3600 || (envol && now - (f.tk || f.atk) > 1200 && !f.rg)) { delete f.abp; props.setProperty(k, JSON.stringify(rec)); abordListe_(cle, false); return true; }
  return false;
}
/** Preuve par le mouvement : pendant le roulage, l'avion qui reste collé à la position du téléphone (3 mesures) est le bon. Positions jamais gardées. */
function boardingRoule_(jeton, n, d, la, lo) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  n = n.toUpperCase().replace(/\s/g, '');
  var v = b.v.filter(function (x) { return x.n === n && x.d === d; })[0];
  if (!v || !isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return { ok: true, fin: true };
  var props = PropertiesService.getScriptProperties(), k = 'bv:' + n + ':' + d, rec = null;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) {}
  if (!rec || !rec.f) return { ok: true, fin: true };
  var f = rec.f;
  if (f.abc || f.tk || f.atk) return { ok: true, fin: true, confirme: !!f.abc, rg: f.rg || '' };
  var c = CacheService.getScriptCache(), ck = 'rl:' + n + ':' + d, cpt = {};
  if (c.get(ck + ':t')) return { ok: true };
  c.put(ck + ':t', '1', 4);
  try { cpt = JSON.parse(c.get(ck) || '{}'); } catch (e) { cpt = {}; }
  var off = String(f.rg || '').toUpperCase();
  var pres = adsAutour_(Math.round(la * 10000) / 10000, Math.round(lo * 10000) / 10000, 1).filter(function (x) {
    return x.gs > 2 && !vehiculeSol_(x) && cieOk_(f, x.cs) && (!off || f.abm || String(x.rg || '').toUpperCase() === off) && distKm_(la, lo, x.la, x.lo) < 0.08;
  });
  Object.keys(cpt).forEach(function (h) { if (!pres.some(function (x) { return x.hx === h; })) cpt[h].r = 0; });   // il faut des mesures d'affilée
  pres.forEach(function (x) { var o = cpt[x.hx] || { n: 0, r: 0, rg: x.rg || '', t: x.t || '' }; o.n++; o.r++; cpt[x.hx] = o; });
  c.put(ck, JSON.stringify(cpt), 1800);
  var ok3 = Object.keys(cpt).filter(function (h) { return cpt[h].r >= 3; });
  if (ok3.length === 1) {
    var h = ok3[0];
    abordRetenir_(rec, { hx: h, rg: cpt[h].rg }, 'mouvement avec le téléphone');
    rec.f.abc = Math.round(Date.now() / 1000);
    props.setProperty(k, JSON.stringify(rec)); abordListe_(n + ':' + d, false); c.remove(ck);
    return { ok: true, fin: true, confirme: true, rg: rec.f.rg || '', t: cpt[h].t };
  }
  return { ok: true, suivi: pres.length };
}
function abordTick_() {
  var c = CacheService.getScriptCache();
  if (c.get('abtick')) return { ok: true, attente: -1 };
  c.put('abtick', '1', 50);
  var l = abordListe_('', false).slice(), reste = 0;
  l.forEach(function (cle) { try { if (!abordReessayer_(cle)) reste++; } catch (e) { console.error(e); } });
  return { ok: true, attente: reste };
}
function volCle_() {
  var k = PropertiesService.getScriptProperties().getProperty('AERODATABOX_KEY');
  if (k) return String(k).trim();
  var sh = null;
  try { sh = classeur_(false).getSheetByName('config'); } catch (e) { sh = null; }
  if (!sh) return '';
  var v = sh.getDataRange().getValues();
  for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim().toUpperCase() === 'AERODATABOX_KEY') return String(v[i][1] || '').trim();
  return '';
}
/** Compteur d'appels par source et par jour (« qui consomme quoi »), gardé 3 jours. */
function compter_(src) {
  try {
    var c = CacheService.getScriptCache(), k = 'cnt:' + Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd'), o = JSON.parse(c.get(k) || '{}');
    o[src] = (o[src] || 0) + 1; c.put(k, JSON.stringify(o), 3 * 86400);
  } catch (e) {}
}
function consoJours_() {
  var c = CacheService.getScriptCache(), out = {};
  for (var i = 0; i < 3; i++) { var j = Utilities.formatDate(new Date(Date.now() - i * 86400000), 'UTC', 'yyyy-MM-dd'); out[j] = JSON.parse(c.get('cnt:' + j) || '{}'); }
  var jj = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  return { ok: true, jours: out, plafonds: { aerodatabox_jour: BOARDING.APPELS_JOUR, airlabs_jour: BOARDING.AIRLABS_JOUR }, compteurs_plafond: { airlabs: Number(c.get('al:' + jj) || 0), aerodatabox: Number(c.get('adb:' + jj) || 0) } };
}
function volAppel_(chemin) {
  var cle = volCle_();
  if (!cle) return { code: 0, data: null };
  compter_(/^\/aircrafts\//.test(chemin) ? 'adb_fiche_avion' : /^\/flights\/reg\//.test(chemin) ? 'adb_avion_precedent' : 'adb_statut_vol');
  var r = UrlFetchApp.fetch('https://aerodatabox.p.rapidapi.com' + chemin, {
    headers: { 'X-RapidAPI-Key': cle, 'X-RapidAPI-Host': 'aerodatabox.p.rapidapi.com' },
    muteHttpExceptions: true
  });
  var code = r.getResponseCode(), data = null;
  if (code === 200) { try { data = JSON.parse(r.getContentText()); } catch (e) { data = null; } }
  return { code: code, data: data };
}
// Diagnostic : présence de la clé et un seul appel test (résultat gardé 10 min pour ne pas consommer d'unités)
function volDiag_() {
  var cache = CacheService.getScriptCache(), c = cache.get('vdiag4');
  if (c) { var o = JSON.parse(c); o.cache = true; return o; }
  var cle = volCle_();
  var out = { ok: true, cle: !!cle, onglet: false };
  try { out.onglet = !!classeur_(false).getSheetByName('config'); } catch (e) { out.onglet = false; }
  if (cle) {
    var jour = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
    var r = volAppel_('/flights/number/LH400/' + jour);
    out.http = r.code;
    out.vols = Array.isArray(r.data) ? r.data.length : 0;
    if (Array.isArray(r.data) && r.data[0]) {
      var f = r.data[0];
      out.exemple = { vol: f.number, statut: f.status, de: f.departure && f.departure.airport && f.departure.airport.iata,
        vers: f.arrival && f.arrival.airport && f.arrival.airport.iata, porte: f.departure && f.departure.gate || null,
        terminal: f.departure && f.departure.terminal || null, avion: f.aircraft && f.aircraft.model || null,
        immat: f.aircraft && f.aircraft.reg || null, norme: volNorme_(volChoisir_(r.data, '')), brut_dep: f.departure && f.departure.scheduledTime || null, cs: f.codeshareStatus || null };
      // Rotations du même avion aujourd'hui : c'est ce qui dit si l'avion est déjà arrivé
      if (out.exemple.immat) {
        var r2 = volAppel_('/flights/reg/' + encodeURIComponent(out.exemple.immat) + '/' + jour);
        out.http_immat = r2.code;
        out.rotations = (Array.isArray(r2.data) ? r2.data : []).map(function (g) {
          return { vol: g.number, de: g.departure && g.departure.airport && g.departure.airport.iata,
            vers: g.arrival && g.arrival.airport && g.arrival.airport.iata, statut: g.status };
        });
      }
    }
  }
  cache.put('vdiag4', JSON.stringify(out), 21600);
  return out;
}

/* ======================= Boarding : cadran vol pour passagers ======================= */
/* Vols par montre (colonne Vols, JSON) : { h: fuseau maison IANA, v: [ { n: 'LG8803', d: 'AAAA-MM-JJ' (date locale de départ), s: siège, o: IATA départ } ] }
   Statut d'un vol : AeroDataBox, gardé dans les propriétés du script ('bv:<n>:<d>') et rafraîchi d'autant plus souvent
   que le départ approche (une seule requête par vol, quel que soit le nombre de montres qui le suivent). */
// AirLabs (1 000 requêtes/mois gratuites) fait l'essentiel ; AeroDataBox (400 unités/mois, 2 par appel) reste en secours
var BOARDING = { VOLS_MAX: 6, APPELS_JOUR: 5, AIRLABS_JOUR: 32 };

function boardingDe_(m) {
  var b = {}; try { b = m.Vols ? JSON.parse(m.Vols) : {}; } catch (e) { b = {}; }
  var o = { h: typeof b.h === 'string' ? b.h : CONFIG.FUSEAU, v: Array.isArray(b.v) ? b.v : [] };
  if (Array.isArray(b.ps)) o.ps = b.ps;
  if (b.tr && typeof b.tr === 'object') o.tr = b.tr;
  if (b.rp && typeof b.rp === 'object') o.rp = b.rp;
  return o;
}
function boardingNumero_(s) {
  s = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  var r = /^([A-Z0-9]{2})0*(\d{1,4}[A-Z]?)$/.exec(s);
  if (!r || /^\d\d$/.test(r[1])) return null;
  return r[1] + r[2];
}
function boardingDate_(s) {
  s = String(s || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  var t = Date.parse(s + 'T12:00:00Z');
  if (!isFinite(t) || t < Date.now() - 2 * 86400000 || t > Date.now() + 330 * 86400000) return null;
  return s;
}
// « 2026-11-06 10:25Z » / « 2026-11-06 11:25+01:00 » -> secondes UTC ; décalage local en secondes
function adbT_(x) {
  if (!x) return null;
  var u = String(x.utc || '').trim().replace(' ', 'T');
  if (u && !/(Z|[+-]\d\d:?\d\d)$/.test(u)) u += 'Z';
  var t = Date.parse(u);
  return isFinite(t) ? Math.round(t / 1000) : null;
}
function adbZ_(x) {
  var m = /([+-])(\d\d):?(\d\d)$/.exec(String((x && x.local) || '').trim());
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60) : null;
}
function adbMeilleur_(mv) {
  if (!mv) return null;
  // heure réelle ou annoncée seulement : la prévision statistique d'AeroDataBox (predictedTime) n'est pas un retard annoncé
  return adbT_(mv.runwayTime) || adbT_(mv.revisedTime) || adbT_(mv.scheduledTime);
}
function adbLoc_(ap, k) { var v = ap && ap.location && Number(ap.location[k]); return isFinite(v) && v !== 0 ? Math.round(v * 10000) / 10000 : null; }
function iataDe_(ap) { return ap ? String(ap.iata || ap.icao || '').toUpperCase() : ''; }
function volNorme_(l) {
  var dp = l.departure || {}, ar = l.arrival || {}, ac = l.aircraft || {};
  return {
    n: String(l.number || '').toUpperCase(), al: (l.airline && l.airline.name) || '', ali: String((l.airline && l.airline.icao) || '').toUpperCase(),
    o: iataDe_(dp.airport), oi: String((dp.airport && dp.airport.icao) || '').toUpperCase(), oc: String((dp.airport && (dp.airport.municipalityName || dp.airport.shortName)) || ''),
    a: iataDe_(ar.airport), ai: String((ar.airport && ar.airport.icao) || '').toUpperCase(), ac2: String((ar.airport && (ar.airport.municipalityName || ar.airport.shortName)) || ''),
    st: String(l.status || 'Unknown'),
    sd: adbT_(dp.scheduledTime), ed: adbMeilleur_(dp), sa: adbT_(ar.scheduledTime), ea: adbMeilleur_(ar),
    oz: adbZ_(dp.scheduledTime), az: adbZ_(ar.scheduledTime),
    g: dp.gate || '', t: dp.terminal || '', ck: dp.checkInDesk || '', ta: ar.terminal || '', ag: ar.gate || '', b: ar.baggageBelt || '',
    tk: adbT_(dp.runwayTime), ln: adbT_(ar.runwayTime), pa: adbT_(ar.predictedTime) || 0,
    ola: adbLoc_(dp.airport, 'lat'), olo: adbLoc_(dp.airport, 'lon'), ala: adbLoc_(ar.airport, 'lat'), alo: adbLoc_(ar.airport, 'lon'),
    md: ac.model || '', rg: ac.reg || ''
  };
}
// Garde le vol réellement opéré (pas les numéros de partage de code), et le bon départ si on le connaît
function volChoisir_(legs, o) {
  if (!Array.isArray(legs) || !legs.length) return null;
  var l = legs.filter(function (x) { return x && x.codeshareStatus !== 'IsCodeshared'; });
  if (!l.length) l = legs;
  if (o) { var m = l.filter(function (x) { return iataDe_(x.departure && x.departure.airport) === o; }); if (m.length) l = m; }
  return l[0];
}
function budgetAdb_() {
  var c = CacheService.getScriptCache(), k = 'adb:' + Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd'), n = Number(c.get(k) || 0);
  if (n >= BOARDING.APPELS_JOUR) return false;
  c.put(k, String(n + 1), 90000);
  return true;
}
/** Intervalle de rafraîchissement (secondes) selon l'état du vol. */
function volFraicheur_(f) {
  var now = Date.now() / 1000;
  if (!f || !f.sd) return 6 * 3600;
  var dep = f.ed || f.sd, arr = f.ea || f.sa || dep + 3 * 3600;
  if (/^Canceled/.test(f.st)) return 24 * 3600;
  if (now > arr + 2 * 3600) return 1e9;                                   // vol terminé : plus de requête
  if (f.st === 'Arrived' || f.ald) return f.b ? 1e9 : 1800;              // posé : tapis (AirLabs d'abord), AeroDataBox au plus 2 fois
  if (now > arr - 1800) return 1800;                                      // approche
  if (f.tk || f.atk) return f.hx ? 6 * 3600 : 3600;                       // en vol : le radar suit, AeroDataBox presque plus
  if (now > dep - 3 * 3600) return 3600;                                  // 3 h avant : horaires/retards ; la porte vient d'AirLabs
  if (dep - now < 12 * 3600) return 3 * 3600;                             // jour du départ
  if (dep - now < 48 * 3600) return 6 * 3600;
  return 24 * 3600;
}
function volStatut_(n, d, o, forcer) {
  var props = PropertiesService.getScriptProperties(), k = 'bv:' + n + ':' + d, rec = null;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { rec = null; }
  var now = Math.round(Date.now() / 1000);
  if (rec && rec.f && rec.f.hx && vehiculeSol_({ rg: rec.f.rg })) { delete rec.f.hx; delete rec.f.atk; rec.f.rg = ''; rec.t = 0; }
  var ancien = rec && rec.f && (rec.f.ola === undefined || (rec.f.pa === undefined && Date.now() / 1000 < (rec.f.sd || 0))); // ancien format (avant 0.2, ou retard « prévu » mêlé au retard annoncé)
  if (rec && !forcer && !ancien && now - rec.t < volFraicheur_(rec.f)) return rec;
  // AirLabs d'abord (quota plus large), AeroDataBox seulement s'il ne trouve rien d'exploitable
  var al = null, f = null, trouve = false;
  try { al = alVol_(n, d, o); } catch (e) { console.error(e && e.stack || e); }
  // horaires réguliers seulement : ne remplacent jamais un vol déjà suivi en direct (posé, retardé…)
  if (al && al.f && al.f.src === 'alr' && rec && rec.f && rec.f.src !== 'alr') { rec.t = now; try { props.setProperty(k, JSON.stringify(rec)); } catch (e) {} return rec; }
  if (al && al.f) { f = al.f; trouve = true; }
  else if (budgetAdb_()) {
    var r = volAppel_('/flights/number/' + n + '/' + d + '?withAircraftImage=false&withLocation=false');
    if (r.code === 200 || r.code === 204) { var l = volChoisir_(r.data, o); f = l ? volNorme_(l) : null; trouve = true; }
  }
  if (!trouve) return rec || (al && al.rien ? { t: now, f: null, rien: 1 } : null);
  {
    // avion reconnu à bord (ADS-B) : gardé même si AeroDataBox ne donne pas d'immatriculation
    if (f && rec && rec.f) {
      // l'avion reconnu à bord n'est gardé que s'il correspond à l'immatriculation officielle du vol (sinon on suit le bon avion par son immatriculation)
      var autreAvion = f.rg && rec.f.rg && f.rg.toUpperCase() !== String(rec.f.rg).toUpperCase();
      if (!f.rg && rec.f.rg) f.rg = rec.f.rg; if (!autreAvion) { if (rec.f.hx) f.hx = rec.f.hx; if (rec.f.atk && !f.tk) f.atk = rec.f.atk; if (rec.f.ald && f.st !== 'Arrived') f.ald = rec.f.ald; if (rec.f.lst) f.lst = rec.f.lst; } }
    var nv = { t: now, f: f, gp: rec && rec.gp || '', gpt: rec && rec.gpt || 0 };
    if (rec && rec.alx) nv.alx = rec.alx;
    // le vol du jour AirLabs donne déjà porte, terminal et tapis : pas de second appel tout de suite
    if (f && f.src === 'al') { var ax = Object.assign({}, nv.alx || {}); ['g', 't', 'b', 'ag', 'ta'].forEach(function (c) { if (f[c]) ax[c] = f[c]; }); ax.tc = now; ax.t2 = now; nv.alx = ax; }
    if (f && rec && rec.f && rec.f.g && f.g && rec.f.g !== f.g) { nv.gp = rec.f.g; nv.gpt = now; }
    nv.al = (rec && rec.al) || {};
    var ev = rec && rec.f && f ? volEvenements_(rec.f, f, nv.al) : [];
    try { props.setProperty(k, JSON.stringify(nv)); } catch (e) { console.error(e); }
    if (ev.length) { try { boardingAlerter_(n, d, f, ev); } catch (e) { console.error(e && e.stack || e); } }
    return nv;
  }
  return rec;
}
/** Avion qui assure le vol : son vol précédent du jour (en vol, au sol…). */
function volEntrant_(f) {
  if (!f || !f.rg || !f.sd) return null;
  var now = Date.now() / 1000, dep = f.ed || f.sd;
  if (now < dep - 5 * 3600 || now > dep) return null;
  var jour = Utilities.formatDate(new Date((f.sd + (f.oz || 0)) * 1000), 'UTC', 'yyyy-MM-dd');
  var props = PropertiesService.getScriptProperties(), k = 'bi:' + f.rg + ':' + jour, rec = null;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { rec = null; }
  var age = rec ? now - rec.t : 1e9, frais = rec && rec.i && rec.i.st === 'Arrived' ? 4 * 3600 : 2700;
  if (!rec || age > frais) {
    if (budgetAdb_()) {
      var r = volAppel_('/flights/reg/' + encodeURIComponent(f.rg) + '/' + jour + '?withAircraftImage=false&withLocation=false');
      if (r.code === 200 || r.code === 204) {
        var vu = {}, legs = (Array.isArray(r.data) ? r.data : []).filter(function (x) { return x && x.codeshareStatus !== 'IsCodeshared'; }).map(volNorme_)
          .filter(function (x) { var c = x.o + x.sd; if (vu[c]) return false; vu[c] = 1; return true; })
          .sort(function (a, b) { return (a.sd || 0) - (b.sd || 0); });
        var avant = legs.filter(function (x) { return x.a === f.o && x.sd && x.sd < f.sd; }).pop();
        var i = avant ? { o: avant.o, oc: avant.oc, st: avant.st, ea: avant.ea, sa: avant.sa }
          : (legs.length && legs[0].n === f.n ? { ici: true } : null);
        rec = { t: Math.round(now), i: i };
        try { props.setProperty(k, JSON.stringify(rec)); } catch (e) { console.error(e); }
      }
    }
  }
  return rec ? rec.i : null;
}
/** Météo simple à l'arrivée (METAR) : température et un mot. */
function meteoSimple_(icao) {
  if (!/^[A-Z]{4}$/.test(icao || '')) return null;
  var m = (awc_('metar', [icao])[icao] || [])[0];
  if (!m) return null;
  var raw = ' ' + String(m.rawOb || '') + ' ', w = 'CLEAR';
  if (/ [-+]?(VC)?TS/.test(raw)) w = 'STORM';
  else if (/ [-+]?\w*SN /.test(raw)) w = 'SNOW';
  else if (/ [-+]?\w*(RA|SH) /.test(raw)) w = 'RAIN';
  else if (/ [-+]?DZ /.test(raw)) w = 'DRIZZLE';
  else if (/ (FG|BR) /.test(raw)) w = 'FOG';
  else if (/ (BKN|OVC)\d{3}/.test(raw)) w = 'CLOUDY';
  else if (/ (FEW|SCT)\d{3}/.test(raw)) w = 'FAIR';
  return { t: isFinite(Number(m.temp)) ? Math.round(Number(m.temp)) : null, w: w };
}
function villeDe_(tz) { var p = String(tz || '').split('/'); return p[p.length - 1].replace(/_/g, ' ').toUpperCase(); }

/** Liste prête à afficher (montre et page web) : vols à venir ou en cours, triés. */
function boardingListe_(b, pourMontre) {
  var now = Date.now() / 1000, out = [];
  b.v.forEach(function (v) {
    var rec = volStatut_(v.n, v.d, v.o, false), f = rec && rec.f;
    if (!f) { out.push({ n: v.n, d: v.d, s: v.s || '', o: v.o || '', a: v.a || '', inconnu: true, sd: Date.parse(v.d + 'T12:00:00Z') / 1000 }); return; }
    var arr = f.ea || f.sa || (f.ed || f.sd) + 3 * 3600;
    if (now > arr + 3 * 3600) return; // terminé depuis plus de 3 h
    var x = Object.assign({}, f, { s: v.s || '', d: v.d });
    if (v.bp) x.bp = 1;
    var dep0 = f.ed || f.sd;
    if (!v.bp && !/^Canceled/.test(f.st) && dep0 - now < 30 * 3600 && dep0 - now > 2 * 3600) x.ci = 1; // « CHECK IN ONLINE »
    x.dl = f.ed && f.sd ? Math.round((f.ed - f.sd) / 60) : 0;
    if (rec.gp && now - rec.gpt < 2700) x.gp = rec.gp;
    // avis des voyageurs (porte, embarquement, tapis) et nombre de voyageurs Boarding sur ce vol
    try { var cw = foule_(v.n, v.d), pax = paxCarte_()[v.n + ':' + v.d] || 0; if (pax >= 3) cw.pax = pax; if (Object.keys(cw).length) x.cw = cw; } catch (e) { console.error(e); }
    // porte, terminal, tapis : AirLabs aux moments utiles (AeroDataBox reste la référence quand il les a et qu'il est plus récent)
    try { alSuivre_(rec, v); } catch (e) { console.error(e); }
    if (f.abp && !f.hx) { try { if (abordReessayer_(v.n + ':' + v.d)) { var r2 = JSON.parse(PropertiesService.getScriptProperties().getProperty('bv:' + v.n + ':' + v.d) || 'null'); if (r2 && r2.f) { rec = r2; f = r2.f; ['hx', 'rg', 'abm'].forEach(function (c) { if (f[c] != null) x[c] = f[c]; }); delete x.abp; } } } catch (e) { console.error(e); } }
    if (f.abp && !f.hx) x.abp = 1;
    var ax = rec.alx;
    if (ax) {
      var axRecent = (ax.t2 || 0) > (rec.t || 0);
      ['g', 't', 'b', 'ag', 'ta'].forEach(function (c) { if (ax[c] && (!x[c] || axRecent)) x[c] = ax[c]; });
    }
    // avion suivi en direct (ADS-B) : au sol / roulage / en vol, décollage et atterrissage réels
    try { var lv = adsSuivre_(rec, v); if (lv) x.ads = lv; } catch (e) { console.error(e); }
    if (f.atk && !f.tk) x.atk = f.atk;
    if (f.ald && f.st !== 'Arrived') x.ald = f.ald;
    if (now > (f.ed || f.sd) - 10 * 3600 && now < (f.ed || f.sd)) { try { x.in = volEntrant_(f); } catch (e) { console.error(e); } }
    if (now > (f.ed || f.sd) - 6 * 3600) { try { x.wx = meteoSimple_(f.ai); } catch (e) { x.wx = null; } }
    if (!pourMontre) {
      // page web : prévision à l'heure d'arrivée, et l'avion (immatriculation, âge, photo) quand il est connu
      var arrT = f.ea || f.sa;
      if (arrT && arrT > now && arrT - now < 30 * 3600) { try { x.fc = meteoTaf_(f.ai, arrT); } catch (e) { console.error(e); } }
      if (f.rg && (f.ed || f.sd) - now < 4 * 86400) { try { x.avion = avionInfo_(f.rg); } catch (e) { console.error(e); } }
    }
    // retard probable : l'avion qui arrive se pose trop tard pour repartir à l'heure (escale minimale)
    if (x.in && !x.in.ici && x.in.st !== 'Arrived' && x.in.ea) {
      var esc = /A33|A34|A35|A38|B74|B76|B77|B78|787|777|767|747|A350|A330|A380/i.test(f.md || '') ? 60 : 35;
      var ld = Math.round((x.in.ea + esc * 60 - (f.ed || f.sd)) / 60);
      if (ld >= 10 && ld > x.dl + 5) x.ld = ld;
    }
    if (b.tr && now < (f.ed || f.sd) && (!pourMontre || (f.ed || f.sd) - now < 30 * 3600)) {
      if (f.ola == null) x.tw = 'noairport';
      else if (distKm_(b.tr.la, b.tr.lo, f.ola, f.olo) > 250) x.tw = 'far';
      else {
        var tm = trajetMinutes_(b.tr, f);
        if (tm) { x.tm = tm; x.av = b.tr.av; x.lv = (f.ed || f.sd) - (b.tr.av + tm) * 60; } else x.tw = 'route';
      }
    }
    out.push(x);
  });
  out.sort(function (a, b) { return (a.sd || 0) - (b.sd || 0); });
  if (pourMontre) out = out.slice(0, 3).map(function (x) {
    var o = { n: x.n.replace(/^([A-Z0-9]{2})(\d)/, '$1 $2'), o: x.o, a: x.a, ac: x.ac2 ? x.ac2.toUpperCase().slice(0, 14) : '', st: x.st, sd: x.sd, ed: x.ed, sa: x.sa, ea: x.ea,
      oz: x.oz, az: x.az, g: x.g, t: x.t, b: x.b, s: x.s, dl: x.dl };
    if (x.gp) o.gp = x.gp;
    if (x.ld) o.ld = x.ld;
    if (x.lv) o.lv = x.lv;
    if (x.tk) o.tk = x.tk;
    if (x.ag) o.ag = x.ag;
    if (x.ta) o.ta = x.ta;
    if (x.ci) o.ci = 1;
    if (x.md) o.md = String(x.md).toUpperCase().replace(/^(AIRBUS|BOEING|EMBRAER|BOMBARDIER|ATR) /, '').slice(0, 12);
    if (x.in) o.in = x.in.ici ? { h: 1 } : { o: x.in.o, st: x.in.st, ea: x.in.ea };
    if (x.wx) o.wx = x.wx;
    if (x.inconnu) o.u = 1;
    return o;
  });
  return out;
}
function boardingMontre_(m) {
  var u = m.Compte ? compte_(m.Compte) : null;
  var b = boardingDe_(u || m);
  return { h: tzSecondes_(b.h, new Date()), hn: villeDe_(b.h), f: boardingListe_(b, true) };
}
/* ----- Boarding : l'avion (AeroDataBox /aircrafts/reg) — gardé 60 jours par immatriculation, une requête par avion ----- */
function avionInfo_(reg) {
  reg = String(reg || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (reg.length < 3) return null;
  var props = PropertiesService.getScriptProperties(), k = 'ac:' + reg, rec = null;
  try { rec = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { rec = null; }
  var now = Math.round(Date.now() / 1000);
  // fiche de secours (AirLabs/Planespotters) : redemandée à AeroDataBox après 2 jours ; âge 0 sans année = inconnu (ancienne fiche corrigée)
  if (rec && rec.a && rec.a.src === 'al' && rec.a.age === 0 && !rec.a.ff) rec.a.age = null;
  if (rec && now - rec.t < (rec.a ? (rec.a.src === 'al' ? 2 : 60) : 7) * 86400) return rec.a;
  var r = budgetAdb_() ? volAppel_('/aircrafts/reg/' + encodeURIComponent(reg) + '?withImage=true&withRegistrations=false') : { code: 'budget' };
  if (r.code !== 200 && r.code !== 204 && r.code !== 404) {
    CacheService.getScriptCache().put('acerr:' + reg, String(r.code), 3600);
    // AeroDataBox indisponible (quota) : AirLabs pour le modèle et l'âge, Planespotters pour la photo (avec le nom du photographe)
    var b = avionSecours_(reg);
    if (b) { props.setProperty(k, JSON.stringify({ t: now, a: b })); return b; }
    return rec ? rec.a : null;
  }
  var d = r.code === 200 && r.data ? r.data : null, a = null;
  if (d) {
    a = { rg: d.reg || reg, md: d.typeName || d.model || '', age: isFinite(Number(d.ageYears)) ? Math.round(Number(d.ageYears) * 10) / 10 : null,
      ff: String(d.firstFlightDate || '').slice(0, 10), dv: String(d.deliveryDate || '').slice(0, 10), se: Number(d.numSeats) || null,
      en: d.numEngines && d.engineType ? d.numEngines + ' × ' + String(d.engineType).toLowerCase() : '', al: d.airlineName || '' };
    var im = d.image;
    // photo seulement avec une licence et un auteur (Wikimedia Commons en général) : affichée avec son crédit
    if (im && im.url && /^https:\/\//.test(im.url) && im.license) a.ph = { u: im.url, w: /^https:\/\//.test(im.webUrl || '') ? im.webUrl : '', by: String(im.author || '').slice(0, 80), l: String(im.license).slice(0, 60) };
  }
  props.setProperty(k, JSON.stringify({ t: now, a: a }));
  return a;
}

function avionSecours_(reg) {
  var a = { rg: reg, md: '', age: null, ff: '', dv: '', se: null, en: '', al: '', src: 'al' };
  var x = alAppel_('fleets?reg_number=' + encodeURIComponent(reg));
  x = Array.isArray(x) ? x[0] : x;
  if (x) {
    a.md = String(x.model || '') || [x.manufacturer, x.type].filter(Boolean).join(' ');
    var built = Number(x.built), age = Number(x.age);
    a.age = isFinite(built) && built > 1950 ? Math.max(0, new Date().getUTCFullYear() - built) : isFinite(age) && age > 0 ? age : null;
    if (isFinite(built) && built > 1950) a.ff = String(built);
    if (x.engine_count && x.engine) a.en = x.engine_count + ' × ' + String(x.engine).toLowerCase();
  }
  try {
    var r = UrlFetchApp.fetch('https://api.planespotters.net/pub/photos/reg/' + encodeURIComponent(reg), { muteHttpExceptions: true, headers: { 'User-Agent': 'NiderLabs-Boarding/1.0 (+https://niderlabs.com/boarding)' } });
    compter_('planespotters');
    if (r.getResponseCode() === 200) {
      var ph = (JSON.parse(r.getContentText() || '{}').photos || [])[0], im = ph && (ph.thumbnail_large || ph.thumbnail);
      if (im && /^https:\/\//.test(im.src || '')) a.ph = { u: im.src, w: /^https:\/\//.test(ph.link || '') ? ph.link : '', by: String(ph.photographer || '').slice(0, 80), l: 'Planespotters.net' };
    }
  } catch (e) { console.error(e); }
  return a.md || a.ph || a.age != null ? a : null;
}

/* ----- Boarding : prévision météo à l'heure d'arrivée (Open-Meteo, sans clé) ----- */
/** Météo à l'arrivée par le TAF (prévision officielle de l'aéroport, ~24-30 h, gratuite) + température actuelle du METAR. */
function meteoTaf_(icao, t) {
  if (!/^[A-Z]{4}$/.test(icao || '')) return null;
  var taf = (awc_('taf', [icao])[icao] || [])[0];
  if (!taf || !Array.isArray(taf.fcsts)) return null;
  var base = null, poss = null;
  taf.fcsts.forEach(function (p) {
    var a = Number(p.timeFrom), b = Number(p.timeTo);
    if (!(a <= t && t < b)) return;
    var ch = String(p.fcstChange || '');
    if (ch === 'TEMPO' || ch === 'PROB' || p.probability) poss = p; else base = Object.assign({}, base || {}, p);
  });
  if (!base) return null;
  var mot = function (p) {
    var wx = ' ' + String(p.wxString || '') + ' ', cl = (p.clouds || []).map(function (c) { return c.cover; }).join(' ');
    if (/TS/.test(wx)) return 'Thunderstorm'; if (/SN/.test(wx)) return 'Snow'; if (/SH/.test(wx)) return 'Showers'; if (/RA/.test(wx)) return 'Rain';
    if (/DZ/.test(wx)) return 'Drizzle'; if (/FG/.test(wx)) return 'Fog'; if (/BR|HZ/.test(wx)) return 'Mist';
    if (/OVC|BKN/.test(cl)) return 'Cloudy'; if (/SCT|FEW/.test(cl)) return 'Partly cloudy'; return cl || p.wxString ? '' : 'Clear';
  };
  var w = mot(base) || 'Clear', pw = poss && poss.wxString ? mot(poss) : '';
  var m = meteoSimple_(icao);
  return { src: 'TAF', w: w, v: base.wspd != null ? Math.round(Number(base.wspd) * 1.852) : null, gu: base.wgst ? Math.round(Number(base.wgst) * 1.852) : null,
    poss: pw && pw !== w ? pw : '', tn: m && m.t != null ? m.t : null };
}
function meteoPrevue_(lat, lon, t) {
  var cache = CacheService.getScriptCache(), k = 'om:' + Number(lat).toFixed(2) + ',' + Number(lon).toFixed(2), raw = cache.get(k), h = null;
  if (raw) { try { h = JSON.parse(raw); } catch (e) { h = null; } }
  if (!h) {
    compter_('meteo'); var r = UrlFetchApp.fetch('https://api.open-meteo.com/v1/forecast?latitude=' + Number(lat).toFixed(3) + '&longitude=' + Number(lon).toFixed(3) +
      '&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m&timezone=GMT&forecast_days=8&timeformat=unixtime', { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return null;
    var j = JSON.parse(r.getContentText()), hh = j.hourly || {};
    h = { t: hh.time || [], c: hh.temperature_2m || [], p: hh.precipitation_probability || [], w: hh.weather_code || [], v: hh.wind_speed_10m || [] };
    try { cache.put(k, JSON.stringify(h), 3 * 3600); } catch (e) { /* trop grand : pas de cache */ }
  }
  var i = -1;
  for (var n = 0; n < h.t.length; n++) { if (h.t[n] <= t) i = n; else break; }
  if (i < 0) return null;
  var code = Number(h.w[i]), mot = code === 0 ? 'Clear' : code <= 2 ? 'Partly cloudy' : code === 3 ? 'Cloudy' : code <= 48 ? 'Fog' : code <= 57 ? 'Drizzle' :
    code <= 67 ? 'Rain' : code <= 77 ? 'Snow' : code <= 82 ? 'Showers' : code <= 86 ? 'Snow showers' : 'Thunderstorm';
  return { t: Math.round(Number(h.c[i])), p: h.p[i] == null ? null : Math.round(Number(h.p[i])), v: Math.round(Number(h.v[i])), w: mot };
}

/* ----- Boarding : partage d'un vol (lien public, lecture seule, expire 1 jour après l'arrivée) ----- */
function prenomPartage_(x) { return String(x == null ? '' : x).replace(/[<>&"'\u0000-\u001f]/g, '').trim().split(/\s+/)[0].slice(0, 20); }
function boardingPartager_(jeton, n, d, prenom) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  n = n.toUpperCase().replace(/\s/g, '');
  var v = b.v.filter(function (x) { return x.n === n && x.d === d; })[0];
  if (!v) throw refus_('Flight not found.', 'introuvable');
  var props = PropertiesService.getScriptProperties(), pr = prenomPartage_(prenom);
  if (v.sh) { var ex = props.getProperty('shr:' + v.sh); if (ex) { if (pr) { var o0 = JSON.parse(ex); o0.p = pr; props.setProperty('shr:' + v.sh, JSON.stringify(o0)); } return { ok: true, s: v.sh }; } }
  var s = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  var exp = Date.parse(d + 'T00:00:00Z') / 1000 + 4 * 86400;
  var et = { n: v.n, d: v.d, o: v.o || '', exp: exp }; if (pr) et.p = pr;
  props.setProperty('shr:' + s, JSON.stringify(et));
  v.sh = s;
  proprioEcrire_(p, b);
  return { ok: true, s: s };
}
/** Étapes du voyageur (1 aéroport, 2 sécurité passée, 3 porte/embarquement, 4 à bord) envoyées au lien de partage — rien sans partage, jamais la position. */
function boardingEtape_(jeton, n, d, e, m) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  n = n.toUpperCase().replace(/\s/g, '');
  var v = b.v.filter(function (x) { return x.n === n && x.d === d; })[0];
  if (!v || !v.sh || !(e >= 0 && e <= 4)) return { ok: true, partage: false };
  var props = PropertiesService.getScriptProperties(), raw = props.getProperty('shr:' + v.sh);
  if (!raw) return { ok: true, partage: false };
  var sh = JSON.parse(raw), et = sh.et || {}, now = Math.round(Date.now() / 1000);
  for (var i = 1; i <= 4; i++) { if (i > e) delete et[i]; else if (i === e && !et[i]) et[i] = now; }
  if (e >= 2 && Number(m) > 0 && Number(m) <= 180) sh.m = Math.round(Number(m)); else if (e < 2) delete sh.m;
  sh.et = et; props.setProperty('shr:' + v.sh, JSON.stringify(sh));
  return { ok: true, partage: true };
}
function boardingVoir_(s) {
  if (!/^[0-9a-f]{16}$/.test(s)) throw refus_('This link is not valid.', 'lien');
  var cache = CacheService.getScriptCache(), minute = 'shv:' + Math.floor(Date.now() / 60000), n0 = Number(cache.get(minute) || 0);
  if (n0 >= 300) throw refus_('Too many requests. Please try again in a minute.', 'limite');
  cache.put(minute, String(n0 + 1), 120);
  var raw = PropertiesService.getScriptProperties().getProperty('shr:' + s), sh = raw ? JSON.parse(raw) : null;
  if (!sh || Date.now() / 1000 > sh.exp) throw refus_('This link has expired.', 'lien');
  var rec = volStatut_(sh.n, sh.d, sh.o, false), f = rec && rec.f;
  if (!f) return { ok: true, vol: { n: sh.n, d: sh.d, inconnu: true } };
  var o = {};
  ['n', 'al', 'o', 'oc', 'a', 'ac2', 'st', 'sd', 'ed', 'sa', 'ea', 'oz', 'az', 'tk', 'ln', 'b', 'ta', 'ag', 'md', 'ola', 'olo', 'ala', 'alo'].forEach(function (k) { if (f[k] != null && f[k] !== '') o[k] = f[k]; });
  o.d = sh.d;
  if (f.abp && !f.hx) { try { if (abordReessayer_(sh.n + ':' + sh.d)) { var r3 = JSON.parse(PropertiesService.getScriptProperties().getProperty('bv:' + sh.n + ':' + sh.d) || 'null'); if (r3 && r3.f) { rec = r3; f = r3.f; } } } catch (e) { console.error(e); } }
  o.pr = { p: sh.p || '', et: sh.et || {}, m: sh.m || null, g: f.g || (rec.alx && rec.alx.g) || '', av: f.hx ? (f.rg || '') : '', at: f.abp && !f.hx ? 1 : 0 };
  o.dl = f.ed && f.sd ? Math.round((f.ed - f.sd) / 60) : 0;
  o.al2 = f.ea && f.sa ? Math.round((f.ea - f.sa) / 60) : 0;
  var now = Date.now() / 1000, arrT = f.ea || f.sa;
  if (arrT && arrT > now - 3 * 3600 && arrT - now < 6 * 3600) { try { o.wx = meteoSimple_(f.ai); } catch (e) { o.wx = null; } }
  if (arrT && arrT > now && arrT - now < 30 * 3600) { try { o.fc = meteoTaf_(f.ai, arrT); } catch (e) { o.fc = null; } }
  return { ok: true, vol: o };
}

/* ----- Boarding : propriétaire des vols — un compte (e-mail) ou une montre seule ----- */
// p = { t: 'U' (compte) | 'M' (montre), id, row, montre?: id de la montre quand on est passé par son code }
function compte_(id) { return lire_('Comptes').filter(function (r) { return r.Id === id; })[0] || null; }
function proprioDuJeton_(jeton) {
  var uid = CacheService.getScriptCache().get('utok:' + hash_(String(jeton || '')));
  if (uid) {
    var u = compte_(uid);
    if (!u) throw refus_('Your session has expired. Please sign in again.', 'session');
    return { t: 'U', id: u.Id, row: u };
  }
  var m = montreDuJeton_(jeton);
  // montre liée à un compte : ses vols sont ceux du compte
  if (m.Compte) { var c = compte_(m.Compte); if (c) return { t: 'U', id: c.Id, row: c, montre: m.Id }; }
  return { t: 'M', id: m.Id, row: m };
}
function proprioEcrire_(p, b) {
  var o = { Vols: JSON.stringify(b) };
  try { CacheService.getScriptCache().remove('paxmap'); } catch (e) {}
  verrou_(function () { majLigne_(p.t === 'U' ? 'Comptes' : 'Montres', function (x) { return x.Id === p.id; }, o); });
  p.row.Vols = o.Vols;
}
/** Tous ceux qui suivent des vols : les comptes, et les montres qui ne sont liées à aucun compte. */
function proprios_() {
  var l = [];
  lire_('Comptes').forEach(function (u) { if (u.Vols) l.push({ t: 'U', id: u.Id, row: u }); });
  lire_('Montres').forEach(function (m) { if (m.Vols && !m.Compte) l.push({ t: 'M', id: m.Id, row: m }); });
  return l;
}
function touche_(p) {
  // « Vu » au plus une fois par heure
  if (Date.now() - Number(p.row.Vu || 0) > 3600000) verrou_(function () { majLigne_('Comptes', function (x) { return x.Id === p.id; }, { Vu: String(Date.now()) }); });
}

/* ----- Boarding : comptes par e-mail. Seule l'adresse est gardée ; le code (6 chiffres, 10 min) n'est gardé qu'en empreinte. ----- */
var COMPTE = { SESSION_S: 21600, CODES_HEURE_ADRESSE: 5, CODES_HEURE_TOTAL: 120, MONTRES_MAX: 4 };
function emailValide_(email) {
  email = norm_(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) throw refus_('Please enter a valid e-mail address.', 'email');
  return email;
}
function compteCode_(email) {
  email = emailValide_(email);
  var cache = CacheService.getScriptCache();
  var nAdr = Number(cache.get('botpn:' + email) || 0), nTot = Number(cache.get('botpn:*') || 0);
  if (nAdr >= COMPTE.CODES_HEURE_ADRESSE || nTot >= COMPTE.CODES_HEURE_TOTAL) throw refus_('Too many codes requested. Please try again in an hour.', 'limite');
  if (MailApp.getRemainingDailyQuota() < 5) throw refus_('We cannot send e-mails right now. Please try again tomorrow.', 'limite');
  cache.put('botpn:' + email, String(nAdr + 1), 3600);
  cache.put('botpn:*', String(nTot + 1), 3600);
  var code = String(100000 + parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 12), 16) % 900000);
  cache.put('botp:' + email, JSON.stringify({ h: hash_(code + '|' + email), essais: 0 }), CONFIG.CODE_MINUTES * 60);
  MailApp.sendEmail({ to: email, subject: code + ' is your Boarding code', name: 'Boarding',
    body: 'Your Boarding sign-in code is: ' + code + '\n\nIt is valid for ' + CONFIG.CODE_MINUTES + ' minutes. If you did not ask for it, you can ignore this e-mail.\n\nBoarding · https://niderlabs.com/boarding/' });
  return { ok: true };
}
function compteEntrer_(email, code, garder) {
  email = emailValide_(email);
  code = String(code || '').replace(/\D/g, '');
  var cache = CacheService.getScriptCache();
  verrou_(function () {
    var raw = cache.get('botp:' + email);
    if (!raw) throw refus_('This code has expired. Ask for a new one.', 'code');
    var o = JSON.parse(raw);
    if (o.essais >= CONFIG.CODE_ESSAIS_MAX) { cache.remove('botp:' + email); throw refus_('Too many attempts. Ask for a new code.', 'code'); }
    if (hash_(code + '|' + email) !== o.h) {
      o.essais++;
      cache.put('botp:' + email, JSON.stringify(o), CONFIG.CODE_MINUTES * 60);
      throw refus_('Wrong code. Check the e-mail and try again.', 'code');
    }
    cache.remove('botp:' + email);
  });
  var nouveau = false;
  var u = verrou_(function () {
    var r = lire_('Comptes').filter(function (x) { return x.Email === email; })[0];
    if (r) return r;
    nouveau = true;
    var now = String(Date.now());
    r = { Id: 'U' + Utilities.getUuid().replace(/-/g, '').slice(0, 20), Email: email, Cree: now, Vu: now, Vols: '' };
    ajouter_('Comptes', r);
    return r;
  });
  var o = sessionCompte_(u);
  o.nouveau = nouveau;
  if (garder) { var mm = memoCreer_(u.Id); o.memo = mm.memo; o.memoExp = mm.exp; }
  return o;
}
function sessionCompte_(u) {
  var jeton = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('utok:' + hash_(jeton), u.Id, COMPTE.SESSION_S);
  return { ok: true, jeton: jeton, email: u.Email };
}
/** « Remember this phone » : un compte (U…) ou une montre seule. */
function boardingReprendre_(memo) {
  var r = memoLire_(memo);
  if (!r) throw refus_('Please sign in again.', 'memo');
  if (/^U/.test(r.id)) {
    var u = compte_(r.id);
    if (!u) throw refus_('Please sign in again.', 'memo');
    var o = sessionCompte_(u); o.memoExp = r.exp; return o;
  }
  var m = montre_(r.id);
  if (!m) throw refus_('Please sign in again.', 'memo');
  var s = sessionMontre_(m); s.memoExp = r.exp; s.montre = true;
  return s;
}
function boardingSortir_(memo, jeton) {
  if (memo) PropertiesService.getScriptProperties().deleteProperty('mrem:' + hash_(String(memo)));
  if (jeton) { var c = CacheService.getScriptCache(), h = hash_(String(jeton)); c.remove('utok:' + h); c.remove('mtok:' + h); }
  return { ok: true };
}
function refMontre_(id) { return hash_('ref|' + id).slice(0, 12); }
function montresDuCompte_(uid) {
  return lire_('Montres').filter(function (m) { return m.Compte === uid; }).map(function (m) {
    return { ref: refMontre_(m.Id), fin: String(m.Id).slice(-4).toUpperCase(), v: m.Version || '', vu: Number(m.Vu) || 0 };
  });
}
function compteDuJeton_(jeton) {
  var p = proprioDuJeton_(jeton);
  if (p.t !== 'U' || p.montre) throw refus_('Sign in with your e-mail to manage watches.', 'session');
  return p;
}
/** Lie une montre (code à 6 chiffres affiché dessus) : ses vols, alertes et point de départ rejoignent le compte. */
function compteLier_(jeton, code) {
  var p = compteDuJeton_(jeton);
  code = String(code || '').replace(/\D/g, '');
  if (code.length !== 6) throw refus_('Enter the 6-digit code shown on your watch.', 'code');
  var cache = CacheService.getScriptCache();
  var minute = 'mtry:' + Math.floor(Date.now() / 60000), n = Number(cache.get(minute) || 0);
  if (n >= CONFIG.MONTRE_ESSAIS_PAR_MINUTE) throw refus_('Too many attempts. Please wait a minute and try again.', 'limite');
  cache.put(minute, String(n + 1), 120);
  var id = cache.get('mcode:' + code);
  var m = id ? montre_(id) : null;
  if (!m) throw refus_('Unknown or expired code. Check the code on your watch (it changes every few minutes).', 'code');
  if (m.Compte !== p.id && montresDuCompte_(p.id).length >= COMPTE.MONTRES_MAX) throw refus_('You can link up to ' + COMPTE.MONTRES_MAX + ' watches.', 'limite');
  var b = boardingDe_(p.row), bm = boardingDe_(m);
  if (m.Compte !== p.id) {
    bm.v.forEach(function (v) {
      var d = b.v.filter(function (x) { return x.n === v.n && x.d === v.d; })[0];
      if (!d && b.v.length < BOARDING.VOLS_MAX) b.v.push(v);
      else if (d && v.s) { var l = String(d.s || '').split(' ').filter(String); String(v.s).split(' ').forEach(function (z) { if (z && l.indexOf(z) < 0 && l.length < 4) l.push(z); }); d.s = l.join(' '); }
    });
    b.v.sort(function (x, y) { return x.d < y.d ? -1 : x.d > y.d ? 1 : 0; });
    (bm.ps || []).forEach(function (s) { b.ps = (b.ps || []).filter(function (x) { return x.endpoint !== s.endpoint; }); b.ps.push(s); });
    if (b.ps) b.ps = b.ps.slice(-6);
    if (!b.tr && bm.tr) b.tr = bm.tr;
    if (!p.row.Vols && bm.h) b.h = bm.h;
    proprioEcrire_(p, b);
    verrou_(function () { majLigne_('Montres', function (x) { return x.Id === m.Id; }, { Compte: p.id, Vols: '' }); });
  }
  return { ok: true, montres: montresDuCompte_(p.id), vols: boardingListe_(b, false), enregistres: b.v };
}
function compteDelier_(jeton, ref) {
  var p = compteDuJeton_(jeton);
  var m = lire_('Montres').filter(function (x) { return x.Compte === p.id && refMontre_(x.Id) === ref; })[0];
  if (!m) throw refus_('Watch not found.', 'introuvable');
  verrou_(function () { majLigne_('Montres', function (x) { return x.Id === m.Id; }, { Compte: '' }); });
  return { ok: true, montres: montresDuCompte_(p.id) };
}
/** Supprime le compte : adresse et vols effacés, montres déliées, téléphones mémorisés oubliés. */
function compteEffacer_(jeton, confirme) {
  var p = compteDuJeton_(jeton);
  if (!confirme) throw refus_('Please confirm.', 'donnees');
  verrou_(function () {
    lire_('Montres').forEach(function (m) { if (m.Compte === p.id) majLigne_('Montres', function (x) { return x.Id === m.Id; }, { Compte: '' }); });
    supprimerLignes_('Comptes', function (x) { return x.Id === p.id; });
  });
  PropertiesService.getScriptProperties().setProperty('mgen:' + p.id, String(memoGen_(p.id) + 1));
  CacheService.getScriptCache().remove('utok:' + hash_(String(jeton)));
  return { ok: true };
}

/* ----- Boarding : passage régulier (toutes les 10 min, GitHub Actions → relais → a=tick) -----
   1. rafraîchit les vols suivis par quelqu'un qui a activé les alertes (même rythme que pour les montres ; une requête par vol) ;
   2. rappels : « Check in online » la veille (si aucune carte d'embarquement scannée), « Leave in 30 min ». */
function boardingTick_() {
  try { visitesVider_(); } catch (e) { console.error(e && e.stack || e); }
  var cache = CacheService.getScriptCache();
  if (cache.get('btick')) return { ok: true, attente: true };
  cache.put('btick', '1', 240);
  // nettoyage des propriétés une fois par jour (aucun déclencheur horaire dans ce projet)
  if (!cache.get('bclean')) { cache.put('bclean', '1', 21600); try { nettoyerSessions(); } catch (e) { console.error(e); } }
  var vus = {}, nv = 0;
  proprios_().forEach(function (p) {
    var b = boardingDe_(p.row);
    if (!(b.ps || []).length) return;
    b.v.forEach(function (v) { var k = v.n + ':' + v.d; if (!vus[k]) { vus[k] = 1; nv++; try { volStatut_(v.n, v.d, v.o, false); } catch (e) { console.error(e); } } });
  });
  // avions reconnus à bord : décollage / atterrissage suivis même page fermée (ADS-B, gratuit)
  proprios_().forEach(function (p) {
    boardingDe_(p.row).v.forEach(function (v) {
      var k = 'ads|' + v.n + ':' + v.d; if (vus[k]) return; vus[k] = 1;
      try { var rec = JSON.parse(PropertiesService.getScriptProperties().getProperty('bv:' + v.n + ':' + v.d) || 'null'); if (rec && rec.f) { alSuivre_(rec, v); if (rec.f.hx || rec.f.rg) adsSuivre_(rec, v); } } catch (e) { console.error(e); }
    });
  });
  // relu après les rafraîchissements (les alertes ont pu retirer des abonnements)
  var nr = 0, now = Date.now() / 1000;
  proprios_().forEach(function (p) {
    var b = boardingDe_(p.row);
    if (!(b.ps || []).length) return;
    var rp = b.rp || {}, garde = {}, change = false;
    b.v.forEach(function (v) {
      var k = v.n + '|' + v.d; garde[k] = rp[k] || {};
      var rec = volStatut_(v.n, v.d, v.o, false), f = rec && rec.f;
      if (!f || !f.sd || /^Canceled/.test(f.st)) return;
      var dep = f.ed || f.sd, r = garde[k], nom = f.n.replace(/^([A-Z0-9]{2})(\d)/, '$1 $2');
      var hm = function (t) { return Utilities.formatDate(new Date((t + (f.oz || 0)) * 1000), 'UTC', 'EEE HH:mm').toUpperCase(); };
      if (!v.bp && !r.ck && dep - now < 24 * 3600 && dep - now > 2 * 3600) {
        r.ck = 1; change = true; nr++;
        if (pousser_(b, 'Check in online · ' + nom, nom + ' to ' + (f.ac2 || f.a) + ' departs ' + hm(dep) + '. Online check-in is usually open now.')) change = true;
      }
      if (b.tr && !r.lv && now < dep) {
        var tm = trajetMinutes_(b.tr, f);
        if (tm) {
          var lv = dep - (b.tr.av + tm) * 60, reste = Math.round((lv - now) / 60);
          if (reste <= 32 && reste > -5) {
            r.lv = 1; change = true; nr++;
            if (pousser_(b, 'Leave ' + (reste > 1 ? 'in ' + reste + ' min' : 'now') + ' · ' + nom,
              'Leave home at ' + hm(lv).slice(4) + ' (' + tm + ' min to the airport, ' + b.tr.av + ' min before departure).')) change = true;
          }
        }
      }
    });
    if (JSON.stringify(garde) !== JSON.stringify(rp)) change = true;
    if (change) { b.rp = garde; proprioEcrire_(p, b); }
  });
  return { ok: true, vols: nv, rappels: nr };
}
function boardingCharger_(jeton) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  var o = { ok: true, h: b.h, vols: boardingListe_(b, false), enregistres: b.v, tr: b.tr || null, alertes: (b.ps || []).length };
  if (p.t === 'U' && !p.montre) { o.compte = { email: p.row.Email, montres: montresDuCompte_(p.id) }; touche_(p); }
  else {
    o.montre = true;
    // montre liée à un compte : on indique lequel (adresse masquée) pour que la personne sache où sont ses réglages
    if (p.t === 'U') { var e = String(p.row.Email || ''), at = e.indexOf('@'); o.lie = at > 1 ? e[0] + '•••' + e.slice(at) : '•••' + e.slice(at); }
  }
  return o;
}
function boardingAjouter_(jeton, vol) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  vol = vol || {};
  var n = boardingNumero_(vol.n), d = boardingDate_(vol.d);
  if (!n) throw refus_('Invalid flight number (e.g. LG8803).', 'donnees');
  if (!d) throw refus_('Invalid date (from yesterday up to 11 months ahead).', 'donnees');
  var s = texte_(vol.s, 5).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^0+/, '');
  if (s && !/^\d{1,3}[A-Z]$/.test(s)) throw refus_('Invalid seat (e.g. 14A).', 'donnees');
  var o = texte_(vol.o, 3).toUpperCase().replace(/[^A-Z]/g, '');
  var deja = b.v.filter(function (x) { return x.n === n && x.d === d; })[0];
  if (!deja && b.v.length >= BOARDING.VOLS_MAX) throw refus_('You can follow up to ' + BOARDING.VOLS_MAX + ' flights. Remove one first.', 'limite');
  var a = texte_(vol.a, 3).toUpperCase().replace(/[^A-Z]/g, '');
  var rec = (volCle_() || cfgCle_('AIRLABS_KEY')) ? volStatut_(n, d, o, !deja) : null, f = rec && rec.f;
  // carte d'embarquement : toujours acceptée (complétée dès qu'une source répond) ; numéro tapé : refusé seulement si une source dit qu'il n'existe pas
  if (!f && vol.bp !== true && rec) throw refus_('Flight ' + n + ' not found on ' + d + '. Check the number and the local departure date.', 'introuvable');
  // plusieurs cartes d'embarquement pour le même vol (famille) : sièges ajoutés, 4 au plus
  if (deja && vol.bp === true) deja.bp = 1;
  if (deja) { if (s) { var l = String(deja.s || '').split(' ').filter(String); if (l.indexOf(s) < 0 && l.length < 4) l.push(s); deja.s = l.join(' '); } }
  else { var nv = { n: n, d: d, s: s, o: f ? f.o : o }; if (a) nv.a = f && f.a ? f.a : a; if (vol.bp === true) nv.bp = 1; b.v.push(nv); }
  b.v.sort(function (x, y) { return x.d < y.d ? -1 : x.d > y.d ? 1 : 0; });
  proprioEcrire_(p, b);
  return { ok: true, vol: f ? Object.assign({ s: s, d: d }, f) : { n: n, d: d, s: s, o: o, a: a, inconnu: true }, vols: boardingListe_(b, false), enregistres: b.v };
}
function boardingSupprimer_(jeton, n, d) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  b.v = b.v.filter(function (x) { return !(x.n === n && x.d === d); });
  proprioEcrire_(p, b);
  return { ok: true, vols: boardingListe_(b, false), enregistres: b.v };
}
function boardingMaison_(jeton, tz) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  tz = texte_(tz, 60);
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){1,2}$/.test(tz) || tzSecondes_(tz, new Date()) == null) throw refus_('Unknown time zone.', 'donnees');
  b.h = tz;
  proprioEcrire_(p, b);
  return { ok: true, h: tz };
}

/* ----- Boarding : ce qui mérite une alerte entre deux lectures du même vol ----- */
// al : dernières valeurs déjà annoncées (pour ne jamais répéter la même alerte)
function volEvenements_(av, ap, al) {
  var ev = [], hm = function (t, z) { return Utilities.formatDate(new Date((t + (z || 0)) * 1000), 'UTC', 'HH:mm'); };
  var n = ap.n.replace(/^([A-Z0-9]{2})(\d)/, '$1 $2');
  if (/^Canceled/.test(ap.st) && al.c !== 1) { al.c = 1; ev.push(n + ' is CANCELLED. Contact your airline.'); }
  if (ap.g && ap.g !== (al.g || av.g || '')) {
    if (al.g || av.g) ev.push(n + ': GATE CHANGED to ' + ap.g + ' (was ' + (al.g || av.g) + ').');
    else if (Date.now() / 1000 > (ap.ed || ap.sd) - 4 * 3600) ev.push(n + ': gate ' + ap.g + (ap.t ? ', terminal ' + ap.t : '') + '.');
    al.g = ap.g;
  }
  var dl = ap.ed && ap.sd ? Math.round((ap.ed - ap.sd) / 60) : 0, deja = Number(al.d || 0);
  if (Math.abs(dl - deja) >= 15 && !/^Canceled/.test(ap.st) && ap.st !== 'Arrived' && !ap.tk) {
    ev.push(dl > deja ? n + ' DELAYED: departs ' + hm(ap.ed, ap.oz) + ' (+' + dl + ' min).' : n + ': new departure time ' + hm(ap.ed, ap.oz) + '.');
    al.d = dl;
  }
  if (ap.st === 'Boarding' && al.bo !== 1) { al.bo = 1; ev.push(n + ' is BOARDING' + (ap.g ? ' at gate ' + ap.g : '') + '.'); }
  if (ap.b && ap.b !== al.b) { al.b = ap.b; ev.push(n + ' landed. Baggage belt ' + ap.b + '.'); }
  return ev;
}

/* ----- Boarding : notifications sur le téléphone (Web Push), la montre les relaie ----- */
// Le chiffrement Web Push (courbes elliptiques) est fait par boarding/push.php sur niderlabs.com ;
// les clés VAPID restent dans les propriétés du script et sont envoyées au relais à chaque envoi.
var PUSH_URL = 'https://niderlabs.com/boarding/push.php';
function pushCles_() {
  var props = PropertiesService.getScriptProperties(), raw = props.getProperty('BOARDING_VAPID');
  if (raw) { try { return JSON.parse(raw); } catch (e) { /* régénérées */ } }
  var r = UrlFetchApp.fetch(PUSH_URL + '?a=gen', { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw refus_('Notifications are not available right now.', 'config');
  var k = JSON.parse(r.getContentText());
  if (!k.pub || !k.priv) throw refus_('Notifications are not available right now.', 'config');
  props.setProperty('BOARDING_VAPID', JSON.stringify({ pub: k.pub, priv: k.priv }));
  return { pub: k.pub, priv: k.priv };
}
function boardingCle_() { return { ok: true, cle: pushCles_().pub }; }
function abonnementValide_(s) {
  if (!s || typeof s !== 'object' || !s.keys) return null;
  var ep = String(s.endpoint || ''), p = String(s.keys.p256dh || ''), a = String(s.keys.auth || '');
  if (!/^https:\/\/[A-Za-z0-9.\-]+(:\d+)?\/\S{8,800}$/.test(ep) || !/^[A-Za-z0-9_\-]{80,100}$/.test(p) || !/^[A-Za-z0-9_\-]{16,30}$/.test(a)) return null;
  return { endpoint: ep, keys: { p256dh: p, auth: a } };
}
function boardingAbonner_(jeton, sub, oui) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  var s = abonnementValide_(sub);
  if (oui !== false && !s) throw refus_('This browser could not turn on alerts.', 'donnees');
  b.ps = (b.ps || []).filter(function (x) { return !s || x.endpoint !== s.endpoint; });
  if (oui !== false) { b.ps.push(s); b.ps = b.ps.slice(-4); }
  proprioEcrire_(p, b);
  if (oui !== false) { try { pushEnvoyer_([s], 'Boarding', 'Alerts are on. You will be told about gate changes, delays and your baggage belt.'); } catch (e) { console.error(e); } }
  return { ok: true, alertes: (b.ps || []).length };
}
function pushEnvoyer_(subs, titre, texte) {
  if (!subs.length) return [];
  var k = pushCles_();
  var r = UrlFetchApp.fetch(PUSH_URL + '?a=send', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ vapid: k, subject: 'mailto:contact@niderlabs.com', subs: subs,
      payload: JSON.stringify({ title: titre, body: texte, url: 'https://niderlabs.com/boarding/' }) })
  });
  if (r.getResponseCode() !== 200) { console.error('push ' + r.getResponseCode()); return []; }
  try { return JSON.parse(r.getContentText()).res || []; } catch (e) { return []; }
}
function boardingAlerter_(n, d, f, ev) {
  proprios_().forEach(function (p) {
    var b = boardingDe_(p.row);
    if (!(b.ps || []).length || !b.v.some(function (x) { return x.n === n && x.d === d; })) return;
    if (pousser_(b, 'Boarding · ' + f.n, ev.join(' '))) proprioEcrire_(p, b);
  });
}
/** Envoie une notification à tous les téléphones abonnés ; retire les abonnements expirés (404/410). Vrai si b a changé. */
function pousser_(b, titre, texte) {
  var res = pushEnvoyer_(b.ps || [], titre, texte);
  var morts = res.filter(function (x) { return x.code === 404 || x.code === 410; }).map(function (x) { return x.endpoint; });
  if (!morts.length) return false;
  b.ps = b.ps.filter(function (x) { return morts.indexOf(x.endpoint) < 0; });
  return true;
}

/* ----- Boarding : heure de départ de la maison ----- */
// tr : { la, lo, lab, mode: 'car' | 'min', min, av: minutes d'avance à l'aéroport }
function distKm_(a, b, c, d) {
  var r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}
function trajetMinutes_(tr, f) {
  if (!tr || f.ola == null) return null;
  if (distKm_(tr.la, tr.lo, f.ola, f.olo) > 250) return null; // départ d'un autre endroit : pas de conseil
  if (tr.mode === 'min') return Number(tr.min) || null;
  var cache = CacheService.getScriptCache(), k = 'osrm:' + [tr.la, tr.lo, f.ola, f.olo].join(','), c = cache.get(k);
  if (c) return Number(c);
  try {
    var r = UrlFetchApp.fetch('https://router.project-osrm.org/route/v1/driving/' + tr.lo + ',' + tr.la + ';' + f.olo + ',' + f.ola + '?overview=false',
      { muteHttpExceptions: true, headers: { 'User-Agent': 'NiderLabs-Boarding/0.2' } });
    var j = JSON.parse(r.getContentText()), sec = j.routes && j.routes[0] && j.routes[0].duration;
    if (!sec) return null;
    var m = Math.round(sec / 60 * 1.15 + 5); // marge circulation et stationnement
    cache.put(k, String(m), 21600);
    return m;
  } catch (e) { return null; }
}
function boardingTrajet_(jeton, tr) {
  var p = proprioDuJeton_(jeton), b = boardingDe_(p.row);
  if (tr === null) { delete b.tr; proprioEcrire_(p, b); return { ok: true, tr: null }; }
  tr = tr || {};
  var la = Number(tr.la), lo = Number(tr.lo), av = Number(tr.av || 90), mn = Number(tr.min || 0);
  if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) throw refus_('Invalid starting point.', 'donnees');
  if (!isFinite(av) || av < 30 || av > 240) throw refus_('Arrival before departure: 30 to 240 min.', 'donnees');
  var mode = tr.mode === 'min' ? 'min' : 'car';
  if (mode === 'min' && (!isFinite(mn) || mn < 5 || mn > 600)) throw refus_('Travel time: 5 to 600 min.', 'donnees');
  b.tr = { la: Math.round(la * 1000) / 1000, lo: Math.round(lo * 1000) / 1000, lab: texte_(tr.lab, 80), mode: mode, min: mode === 'min' ? Math.round(mn) : 0, av: Math.round(av) };
  proprioEcrire_(p, b);
  return { ok: true, tr: b.tr, vols: boardingListe_(b, false) };
}
