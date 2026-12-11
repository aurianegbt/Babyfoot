// ---------- Réglages ----------
const URL_SAISIE = "https://script.google.com/macros/s/AKfycbyZRgqa1QJEIRhuKK77Mrb6mSKQPLpkT1WVbR-Ujo7k-3RQhbftNFkpLjgVNy_KV47nCw/exec"
const SHEET_ID = "1BdMOySaPi2kZnB3HPWuy1UGv0ZUM-aS0ZCFBIZdrlfo";
const ONGLET = "matchs";
// Photos affichées quand la personne n'est pas dans photos.json (une au hasard, stable par joueur)
const PHOTOS_PAR_DEFAUT = ["cr7.png","mbappe.png","haaland.png","messi.png"];

// ---------- État ----------
let calcul = null;          // fonction Python calculer()
let photos = []           // { "Prénom": "fichier.png" }
let data = null;
let poste = "att";
let selection = null;       // null = tous les joueurs, sinon Set de noms
let predire = null;         // fonction Python predire()
let equilibrer = null;      // fonction Python equilibrer()

const $ = (s) => document.querySelector(s);
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const fmt = (x) => x.toFixed(1).replace(".", ",");
const fmtN = (x) => String(x).replace(".", ",");
const SEUIL_SERIE = 3;   

// ---------- Chargement ----------
async function initPython() {
  const py = await loadPyodide();
  await py.loadPackage("micropip");
  await py.runPythonAsync(`import micropip\nawait micropip.install("openskill")`);
  const code = await (await fetch("calcul.py", { cache: "no-cache" })).text();
  py.runPython(code);
  calcul = py.globals.get("calculer");
  predire = py.globals.get("predire");
  equilibrer = py.globals.get("equilibrer");
}

async function lireSheet() {
  const t = Date.now();
  const urls = [
    `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(ONGLET)}&t=${t}`,
    `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&t=${t}`,
  ];
  for (const u of urls) {
    try {
      const r = await fetch(u, { cache: "no-store" });
      if (!r.ok) continue;
      const txt = await r.text();
      if (txt.includes("att_a")) return txt;   // on vérifie qu'on a bien le bon onglet
    } catch (e) { /* on essaie l'URL suivante */ }
  }
  throw new Error("Impossible de lire le Sheet (partage « toute personne disposant du lien » ?)");
}

async function lirePhotos() {
  try {
    const j = await (await fetch("photos.json", { cache: "no-cache" })).json();
    photos = Array.isArray(j) ? j : Object.keys(j);
  } catch (e) { photos = []; }
}

async function actualiser() {
  $("#etat").textContent = "Mise à jour…";
  try {
    const csv = await lireSheet();
    data = JSON.parse(calcul(csv));
    $("#courbe").hidden = false;
    $("#etat").textContent = `${data.nb_parties} matchs pris en compte`;
    $("#podiums").hidden = false;
    $("#classement").hidden = false;
    $("#mentions").hidden = false;
    $("#seuil-matchs").textContent = data.min_matchs;
    $("#filtre-fiables").hidden = false;
    const ul = $("#avertissements");
    ul.replaceChildren(...data.avertissements.map((a) => Object.assign(document.createElement("li"), { textContent: a })));
    construireFiltre();
    construireFiltreCourbe();
    remplirSuggestions();
    remplirChoixJoueur();
    afficher();
    afficherMentions();
    afficherRecents();
  } catch (e) {
    $("#etat").textContent = "Erreur : " + e.message;
  }
    if (!$("#vue-joueur").hidden) afficherFiche();
}

// ---------- Photos ----------
function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

function urlPhoto(nom) {
  if (photos.some((k) => norm(k) === norm(nom))) return "photos/" + slug(nom) + ".png";
  return "photos/" + PHOTOS_PAR_DEFAUT[hash(nom) % PHOTOS_PAR_DEFAUT.length];
}

function avatar(nom, extra = "") {
  const d = document.createElement("div");
  d.className = "avatar " + extra;
  d.textContent = (nom[0] || "?").toUpperCase();      // initiale tant que la photo n'est pas chargée
  const img = new Image();
  img.alt = nom;
  img.onload = () => { d.textContent = ""; d.appendChild(img); };
  img.src = urlPhoto(nom);                            // si le fichier manque, l'initiale reste
  return d;
}

// ---------- Affichage ----------
function lignes(p) {
  const exclure = $("#exclure-novices").checked;
  return data.classement[p].filter((l) =>
    (!selection || selection.has(l.joueur)) && (!exclure || l.matchs >= data.min_matchs));
}

function afficherPodium(p) {
  const conteneur = $("#podium-" + p);
  const top = lignes(p).slice(0, 3);
  conteneur.replaceChildren();
  if (!top.length) {
    conteneur.append(Object.assign(document.createElement("div"), { className: "vide", textContent: "Pas encore de joueurs" }));
    return;
  }
  // ordre visuel : 2e, 1er, 3e
  [[1, "p2"], [0, "p1"], [2, "p3"]].forEach(([i, cls]) => {
    const l = top[i];
    if (!l) return;
    const m = document.createElement("div");
    m.className = "marche " + cls;
    const nom = Object.assign(document.createElement("div"), { className: "nom", textContent: l.joueur });
    const pts = Object.assign(document.createElement("div"), { className: "pts", textContent: fmt(l.score) + " pts" });
    const bloc = Object.assign(document.createElement("div"), { className: "bloc", textContent: String(i + 1) });
    m.append(avatar(l.joueur), nom, pts, bloc);
    conteneur.append(m);
  });
}

function afficherTable() {
  const corps = $("#corps");
  corps.replaceChildren();
  lignes(poste).forEach((l, i) => {
    const tr = document.createElement("tr");
    const cell = (txt, cls) => Object.assign(document.createElement("td"), { textContent: txt, className: cls || "" });

    const tdJoueur = document.createElement("td");
    tdJoueur.className = "joueur";
    tdJoueur.append(avatar(l.joueur, "mini"), document.createTextNode(l.joueur));
    if (l.serie >= SEUIL_SERIE) {
      const b = document.createElement("span");
      b.className = "serie";
      b.textContent = "🔥 " + l.serie;
      b.title = l.serie + " victoires d'affilée";
      tdJoueur.append(b);
    }
    tdJoueur.title = "Voir la fiche";
    tdJoueur.addEventListener("click", () => ouvrirFiche(l.joueur));
    tr.append(
      cell(i + 1),
      tdJoueur,
      cell(fmt(l.score), "score"),
      cell(fmt(l.niveau)),
      cell(fmt(l.sigma)),
      cell(l.matchs),
      cell(Math.round(l.taux * 100) + " %"),
    );
    corps.append(tr);
  });
}

function afficher() {
  afficherPodium("att");
  afficherPodium("def");
  afficherTable();
  afficherCourbe();
}

// ---------- Courbe (statique) ----------
const COULEURS = ["#e63946", "#1d3557", "#f4a261", "#2a9d8f", "#9b5de5", "#ff006e", "#06d6a0", "#fb8500", "#3a86ff", "#6a994e"];
let courbe = null;
const MIN_MATCHS_COURBE = 5;

let selectionCourbe = null;   // null = automatique (joueurs avec 5 matchs min. à ce poste)
let posteCourbe = "att";

function nomsCourbe() {
  const base = data.classement[posteCourbe];
  if (!selectionCourbe) return base.filter((x) => x.matchs >= MIN_MATCHS_COURBE).map((x) => x.joueur);
  return base.filter((x) => selectionCourbe.has(x.joueur)).map((x) => x.joueur);
}

function construireFiltreCourbe() {
  const zone = $("#liste-courbe");
  zone.replaceChildren();
  const auto = new Set(data.classement[posteCourbe].filter((x) => x.matchs >= MIN_MATCHS_COURBE).map((x) => x.joueur));
  data.joueurs.forEach((nom) => {
    const label = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = nom;
    cb.checked = selectionCourbe ? selectionCourbe.has(nom) : auto.has(nom);
    cb.addEventListener("change", majSelectionCourbe);
    label.append(cb, document.createTextNode(nom));
    zone.append(label);
  });
}

function majSelectionCourbe() {
  const coches = [...document.querySelectorAll("#liste-courbe input")];
  selectionCourbe = new Set(coches.filter((c) => c.checked).map((c) => c.value));
  afficherCourbe();
}

const couleur = (k) => `hsl(${(k * 137.5) % 360} 70% 42%)`;

function series(noms) {
  const n = data.nb_parties;
  const res = Object.fromEntries(noms.map((j) => [j, new Array(n).fill(null)]));
  const parPartie = Array.from({ length: n }, () => []);
  data.historique.filter((h) => h.poste === posteCourbe).forEach((h) => parPartie[h.partie - 1].push(h));
  const dernier = {};
  for (let i = 0; i < n; i++) {
    parPartie[i].forEach((h) => { dernier[h.joueur] = h.score; });
    noms.forEach((j) => { if (j in dernier) res[j][i] = dernier[j]; });
  }
  return res;
}

function construireLegende(noms) {
   let zone = $("#legende");
  if (!zone) {
    zone = document.createElement("div");
    zone.id = "legende";
    $("#courbe").append(zone);
  }
  zone.replaceChildren();
  noms.forEach((nom, k) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "leg-item";
    const av = avatar(nom);
    av.style.borderColor = couleur(k);       // contour = couleur de la courbe
    item.append(av, document.createTextNode(nom));
    item.addEventListener("click", () => {   // clic = masquer / afficher la courbe
      const visible = courbe.isDatasetVisible(k);
      courbe.setDatasetVisibility(k, !visible);
      item.classList.toggle("masque", visible);
      courbe.update();
    });
    zone.append(item);
  });
}

function afficherCourbe() {
  if (!data || !window.Chart) return;
    $("#titre-courbe").textContent = posteCourbe === "att"
    ? "Évolution des scores des attaquant·es"
    : "Évolution des scores des défenseur·ses";
  const n = data.nb_parties;
  const noms = nomsCourbe();
  const s = series(noms);
  if (courbe) courbe.destroy();
  courbe = new Chart($("#graphique"), {
    type: "line",
    data: {
      labels: Array.from({ length: n }, (_, i) => i + 1),
      datasets: noms.map((j, k) => ({
        label: j,
        data: s[j],
        borderColor: couleur(k),
        backgroundColor: couleur(k),
        borderWidth: 3, pointRadius: 0, tension: 0.25, spanGaps: true,
      })),
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      layout: { padding: { right: 10, top: 10 } },
      interaction: { mode: "nearest", intersect: false },
      scales: {
        x: { title: { display: true, text: "Partie" } },
        y: { title: { display: true, text: "Score" } },
      },
      plugins: { legend: { display: false } },
    },
  });
  construireLegende(noms);
}

// ---------- Affichage d'un match ----------
function elementMatch(m, nom) {
  const d = document.createElement("div");
  d.className = "match";
  const gagnantA = m.sa > m.sb, nul = m.sa === m.sb;
  if (nom) d.classList.add(nul ? "nul" : (m.a.includes(nom) === gagnantA ? "gagne" : "perdu"));
  const eq = (noms, gagnant) => Object.assign(document.createElement("div"), {
    className: "eq" + (gagnant ? " gagnant" : ""), textContent: noms.join(" / "),
  });
  const sc = Object.assign(document.createElement("div"), { className: "sc", textContent: `${m.sa} – ${m.sb}` });
  if (m.manches > 1) {
    const s = document.createElement("small");
    s.textContent = m.manches + " manches";
    sc.append(s);
  }
  d.append(eq(m.a, gagnantA), sc, eq(m.b, !gagnantA && !nul));
  return d;
}

function afficherRecents() {
  const r = data.liste_matchs.slice(-5).reverse();
  $("#recents").hidden = !r.length;
  $("#liste-recents").replaceChildren(...r.map((m) => elementMatch(m)));
}

// ---------- Fiche joueur ----------
let courbeJoueur = null;

function remplirChoixJoueur() {
  const sel = $("#choix-joueur");
  const actuel = sel.value;
  const vide = Object.assign(document.createElement("option"), { value: "", textContent: "— Choisis un joueur —" });
  sel.replaceChildren(vide, ...data.joueurs.map((j) => Object.assign(document.createElement("option"), { value: j, textContent: j })));
  sel.value = data.joueurs.includes(actuel) ? actuel : "";
}

function ouvrirFiche(nom) {
  $("#choix-joueur").value = nom;
  montrerVue("joueur");
}

function carteStat(titre, valeur, sous) {
  const c = document.createElement("div");
  c.className = "stat";
  c.append(
    Object.assign(document.createElement("div"), { className: "titre", textContent: titre }),
    Object.assign(document.createElement("div"), { className: "valeur", textContent: valeur }),
    Object.assign(document.createElement("div"), { className: "sous", textContent: sous || "" }),
  );
  return c;
}

function listeBilan(zone, map) {
  const lignes = Object.entries(map).sort((x, y) => y[1].m - x[1].m || y[1].v - x[1].v);
  zone.replaceChildren(...lignes.map(([n, b]) => {
    const li = document.createElement("li");
    li.append(
      Object.assign(document.createElement("span"), { textContent: n }),
      Object.assign(document.createElement("span"), { textContent: `${Math.round((100 * b.v) / b.m)} % (${b.m} match${b.m > 1 ? "s" : ""})` }),
    );
    return li;
  }));
}

function afficherFiche() {
  const nom = $("#choix-joueur").value;
  const choisi = !!data && data.joueurs.includes(nom);
  $("#accroche").hidden = choisi;
  $("#fiche").hidden = !choisi;
  if (!choisi) return;

  const st = data.stats_joueurs[nom];
  $("#fiche-entete").replaceChildren(
    avatar(nom, "grand"),
    Object.assign(document.createElement("div"), { className: "fiche-nom", textContent: nom }),
  );

  // Matchs (fusionnés) de ce joueur
  const mj = data.liste_matchs
    .filter((m) => m.a.includes(nom) || m.b.includes(nom))
    .map((m) => {
      const dansA = m.a.includes(nom);
      const equipe = dansA ? m.a : m.b, adv = dansA ? m.b : m.a;
      const pour = dansA ? m.sa : m.sb, contre = dansA ? m.sb : m.sa;
      return { m, adv, copain: equipe.find((x) => x !== nom), res: pour > contre ? 1 : pour === contre ? 0.5 : 0 };
    });
  const parCopain = {}, parAdv = {};
  mj.forEach((x) => {
    const b = (parCopain[x.copain] ||= { m: 0, v: 0 });
    b.m++; b.v += x.res;
    x.adv.forEach((a) => {
      const c = (parAdv[a] ||= { m: 0, v: 0 });
      c.m++; c.v += x.res;
    });
  });
  // meilleur = taux max, sinon taux min ; 3 matchs minimum
  const choix = (map, meilleur) => Object.entries(map)
    .filter(([, b]) => b.m >= 3)
    .sort((x, y) => (meilleur ? 1 : -1) * (y[1].v / y[1].m - x[1].v / x[1].m) || y[1].m - x[1].m)[0];
  const pct = (b) => Math.round((100 * b.v) / b.m);

  const cartePoste = (p, label) => {
    const liste = data.classement[p];
    const i = liste.findIndex((l) => l.joueur === nom);
    if (i < 0) return carteStat(label, "—", "jamais joué");
    const l = liste[i];
    return carteStat(label, `#${i + 1} / ${liste.length}`, `${fmt(l.score)} pts · ${l.matchs} match${l.matchs > 1 ? "s" : ""}`);
  };
  // Carte toujours présente (sinon la grille 3×3 se décale)
  const relation = (titre, e, sous) => e ? carteStat(titre, e[0], sous(e[1])) : carteStat(titre, "—", "3 matchs min.");

  const bp = choix(parCopain, true);
  const vi = choix(parAdv, true);
  const bn = choix(parAdv, false);
  const victime = vi && vi[1].v / vi[1].m > 0.5 ? vi : null;   // on gagne plus d'une fois sur deux
  const bete = bn && bn[1].v / bn[1].m < 0.5 ? bn : null;      // on perd plus d'une fois sur deux

  $("#fiche-stats").replaceChildren(
    // Ligne 1 : bilan
    carteStat("🏆 Victoires", st.matchs ? pct({ v: st.victoires, m: st.matchs }) + " %" : "—",
      `${fmtN(st.victoires)} sur ${st.matchs} match${st.matchs > 1 ? "s" : ""}`),
    cartePoste("att", "⚔️ Attaque"),
    cartePoste("def", "🛡️ Défense"),
    // Ligne 2 : séries
    carteStat("🔥 Série en cours", st.serie, "victoires d'affilée"),
    carteStat("👑 Record de série", st.serie_max, "victoires d'affilée"),
    carteStat("💀 Pire série noire", st.pertes_max, "défaites d'affilée"),
    // Ligne 3 : les autres joueurs
    relation("🤝 Meilleur duo", bp, (b) => `${pct(b)} % sur ${b.m} matchs ensemble`),
    relation("🎯 Victime", victime, (b) => `${pct(b)} % de victoires contre (${b.m} matchs)`),
    relation("😈 Bête noire", bete, (b) => `${pct(b)} % de victoires contre (${b.m} matchs)`),
  );

  $("#fiche-recents").replaceChildren(...mj.slice(-5).reverse().map((x) => elementMatch(x.m, nom)));

  // Courbe personnelle (attaque + défense)
  if (!window.Chart) return;
  const n = data.nb_parties;
  const jeux = [["att", "Attaque", "#e63946"], ["def", "Défense", "#1d3557"]].map(([p, label, col]) => {
    const arr = new Array(n).fill(null);
    data.historique.filter((h) => h.joueur === nom && h.poste === p).forEach((h) => { arr[h.partie - 1] = h.score; });
    return { label, data: arr, borderColor: col, backgroundColor: col, borderWidth: 3, pointRadius: 0, tension: 0.25, spanGaps: true };
  }).filter((d) => d.data.some((v) => v !== null));
  if (courbeJoueur) courbeJoueur.destroy();
  courbeJoueur = new Chart($("#graphique-joueur"), {
    type: "line",
    data: { labels: Array.from({ length: n }, (_, i) => i + 1), datasets: jeux },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: false },
      scales: { x: { title: { display: true, text: "Partie" } }, y: { title: { display: true, text: "Score" } } },
    },
  });
}

// ---------- Filtre de joueurs ----------
function construireFiltre() {
  const zone = $("#liste-joueurs");
  zone.replaceChildren();
  data.joueurs.forEach((nom) => {
    const label = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = nom;
    cb.checked = !selection || selection.has(nom);
    cb.addEventListener("change", majSelection);
    label.append(cb, document.createTextNode(nom));
    zone.append(label);
  });
}

function majSelection() {
  const coches = [...document.querySelectorAll("#liste-joueurs input")];
  const choisis = coches.filter((c) => c.checked).map((c) => c.value);
  selection = choisis.length === coches.length ? null : new Set(choisis);
  afficher();
}

function toutCocher(valeur) {
  document.querySelectorAll("#liste-joueurs input").forEach((c) => (c.checked = valeur));
  majSelection();
}

// ---------- Mentions spéciales ----------
function afficherMentions() {
  const m = data.mentions;
  const cartes = [];
  const ajouter = (emoji, titre, texte) => cartes.push([emoji, titre, texte]);
  const qui = (x) => x.joueurs.join(" & ");
  const equipe = (noms) => noms.join(" / ");
  const poste = (p) => (p === "att" ? "attaque" : "défense");

  if (m.serie_max)
    ajouter("👑", "Plus longue série de victoires", `${qui(m.serie_max)} : ${m.serie_max.valeur} d'affilée`);
  if (m.serie_en_cours && m.serie_en_cours.valeur >= 2)
    ajouter("🔥", "Série en cours", `${qui(m.serie_en_cours)} : ${m.serie_en_cours.valeur} d'affilée`);
  if (m.defaites_max)
    ajouter("💀", "Pire série noire", `${qui(m.defaites_max)} : ${m.defaites_max.valeur} défaites d'affilée`);
  if (m.ecart)
    ajouter("💥", "Plus grosse victoire", `${equipe(m.ecart.gagnants)} ont battu ${equipe(m.ecart.perdants)} ${m.ecart.score}`);
  if (m.upset)
    ajouter("😱", "Plus gros exploit", `${equipe(m.upset.gagnants)} ont battu ${equipe(m.upset.perdants)} ${m.upset.score} avec seulement ${m.upset.proba} % de chances`);
/*  if (m.pic)
    ajouter("⭐", "Record de score", `${m.pic.joueur} (${poste(m.pic.poste)}) : ${fmt(m.pic.score)} pts`);*/
/*  if (m.bond)
    ajouter("📈", "Plus gros bond", `${m.bond.joueur} (${poste(m.bond.poste)}) : +${fmt(m.bond.valeur)} pts en un match`);
  if (m.chute)
    ajouter("📉", "Plus grosse chute", `${m.chute.joueur} (${poste(m.chute.poste)}) : ${fmt(m.chute.valeur)} pts en un match`);*/
/*  if (m.meilleur_taux)
    ajouter("🎯", "Meilleur taux de victoire", `${qui(m.meilleur_taux)} : ${m.meilleur_taux.valeur} % (10 matchs min.)`);*/
  if (m.plus_actif)
    ajouter("🏃", "Le plus accro", `${qui(m.plus_actif)} : ${m.plus_actif.valeur} matchs joués`);
  if (m.duo)
    ajouter("🤝", m.duo.invaincu ? "Duo invincible" : "Meilleur duo",
      m.duo.invaincu
        ? `${m.duo.joueurs.join(" & ")} : ${m.duo.matchs} victoires en ${m.duo.matchs} matchs ensemble`
        : `${m.duo.joueurs.join(" & ")} : ${m.duo.taux} % de victoires sur ${m.duo.matchs} matchs ensemble`);
    
  $("#liste-mentions").replaceChildren(...cartes.map(([emoji, titre, texte]) => {
    const c = document.createElement("div");
    c.className = "mention";
    c.append(
      Object.assign(document.createElement("div"), { className: "emoji", textContent: emoji }),
      Object.assign(document.createElement("div"), { className: "titre", textContent: titre }),
      Object.assign(document.createElement("div"), { className: "texte", textContent: texte }),
    );
    return c;
  }));
}

// ---------- Navigation entre les deux vues ----------
const VUES = ["classement", "joueur", "prediction", "matchmaking", "saisie"];
function montrerVue(v) {
  VUES.forEach((x) => { $("#vue-" + x).hidden = x !== v; });
  document.querySelectorAll("#menu button").forEach((b) => b.classList.toggle("actif", b.dataset.vue === v));
  if (v === "joueur" && data) afficherFiche();
  window.scrollTo(0, 0);
}

// ---------- Saisie d'un match ----------
const espaces = (s) => s.split(/\s+/).filter(Boolean).join(" ");
const existant = (nom) => data.joueurs.find((j) => norm(j) === norm(nom));

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function proche(nom) {
  const n = norm(nom);
  const seuil = n.length >= 5 ? 2 : 1;
  return data.joueurs
    .map((j) => [j, distance(norm(j), n)])
    .filter(([, dist]) => dist <= seuil)
    .sort((x, y) => x[1] - y[1])[0]?.[0];
}

function remplirSuggestions() {
  $("#joueurs-liste").replaceChildren(...data.joueurs.map((j) => Object.assign(document.createElement("option"), { value: j })));
}

function message(txt, cls = "") {
  const m = $("#saisie-msg");
  m.textContent = txt;
  m.className = cls;
}

$("#form-saisie").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!data) return message("Patiente, le chargement n'est pas terminé.", "erreur");
  const f = e.target.elements;

  // 1. Noms : espaces nettoyés, orthographe du Sheet reprise, alertes
  const cles = ["att_a", "def_a", "att_b", "def_b"];
  const noms = [];
  for (const k of cles) {
    let nom = espaces(f[k].value);
    if (!nom) return message("Remplis les 4 joueurs.", "erreur");
    const ex = existant(nom);
    if (ex) nom = ex;
    else {
      const p = proche(nom);
      if (p && confirm(`« ${nom} » ressemble à « ${p} ».\n\nOK = c'est ${p}\nAnnuler = non, c'est un autre joueur`)) nom = p;
      else if (!confirm(`« ${nom} » n'existe pas encore.\nCréer ce nouveau joueur ?`)) return message("Saisie annulée.", "erreur");
    }
    noms.push(nom);
  }
  if (new Set(noms.map(norm)).size !== 4) return message("Il faut 4 joueurs différents.", "erreur");

  // 2. Scores
  const sa = Number(f.score_a.value), sb = Number(f.score_b.value);
  if (![sa, sb].every((s) => Number.isInteger(s) && s >= 0 && s <= 10))
    return message("Les scores doivent être des entiers entre 0 et 10.", "erreur");

  // 3. Envoi
  const bouton = $("#envoyer");
  bouton.disabled = true;
  message("Envoi en cours…");
  const avant = data.nb_parties;
  const corps = { att_a: noms[0], def_a: noms[1], att_b: noms[2], def_b: noms[3], score_a: sa, score_b: sb };
  let refus = null;
  try {
    const r = await fetch(URL_SAISIE, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(corps),
    });
    const rep = await r.json();
    if (!rep.ok) refus = rep.erreur || "Refusé par le serveur.";
  } catch (err) {
    // réponse illisible : l'écriture a pu réussir, on vérifie en relisant le Sheet
  }
  if (refus) {
    bouton.disabled = false;
    return message(refus, "erreur");
  }
  await actualiser();
  bouton.disabled = false;
  if (data.nb_parties > avant) {
    e.target.reset();
    message("Match enregistré ✔", "ok");
    montrerVue("classement");
  } else {
    message("Je n'ai pas pu confirmer l'enregistrement. Vérifie le Sheet avant de renvoyer.", "erreur");
  }
});

// ---------- Alerte de fiabilité ----------
function texteAlerte(alertes) {
  const details = alertes.map((a) => {
    const poste = a.poste === "att" ? "attaque" : "défense";
    const matchs = a.matchs ? `${a.matchs} match${a.matchs > 1 ? "s" : ""}` : "jamais joué à ce poste";
    return `${a.joueur} en ${poste} (${matchs}, ± ${fmt(a.sigma)})`;
  });
  return `⚠️ Estimation peu fiable : ${details.join(", ")}.`;
}

// ---------- Prédicteur ----------
$("#form-prediction").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!data) return;
  const f = e.target.elements;
  const noms = ["att_a", "def_a", "att_b", "def_b"].map((k) => {
    const n = espaces(f[k].value);
    return existant(n) || n;
  });
  if (new Set(noms.map(norm)).size !== 4) {
    alert("Il faut 4 joueurs différents.");
    return;
  }
  const r = JSON.parse(predire(...noms));
  const pa = Math.round(r.pa * 100), pb = 100 - pa;
  $("#proba-a").style.width = pa + "%";
  $("#proba-a").textContent = pa + " %";
  $("#proba-b").style.width = pb + "%";
  $("#proba-b").textContent = pb + " %";
  $("#score-probable").textContent =
    `Score probable : ${noms[0]} / ${noms[1]}  ${r.score_a} – ${r.score_b}  ${noms[2]} / ${noms[3]}`;
      // Cote décimale = 1 / probabilité 
  const cote = (p) => (1 / Math.max(p, 0.01)).toFixed(2).replace(".", ",");
  $("#cotes").textContent =
    `Cotes : ${noms[0]} / ${noms[1]} → ${cote(r.pa)}   |   ${noms[2]} / ${noms[3]} → ${cote(r.pb)}`;
      const al = $("#alerte-prediction");
  al.hidden = !r.alertes.length;
  al.textContent = r.alertes.length ? texteAlerte(r.alertes) : "";
  $("#resultat-prediction").hidden = false;
});

// ---------- Matchmaking ----------
$("#form-matchmaking").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!data) return;
  const f = e.target.elements;
  const noms = ["j1", "j2", "j3", "j4"].map((k) => {
    const n = espaces(f[k].value);
    return existant(n) || n;
  });
  if (new Set(noms.map(norm)).size !== 4) {
    alert("Il faut 4 joueurs différents.");
    return;
  }
  const options = JSON.parse(equilibrer(...noms));
  const cote = (p) => (1 / Math.max(p, 0.01)).toFixed(2).replace(".", ",");
  const zone = $("#resultat-matchmaking");
  zone.replaceChildren(...options.map((o, i) => {
    const pa = Math.round(o.pa * 100);
    const d = document.createElement("div");
    d.className = "compo" + (i === 0 ? " meilleure" : "");
    const titre = Object.assign(document.createElement("div"), {
      className: "compo-titre",
      textContent: i === 0 ? "✅ Composition la plus équilibrée" : `Option ${i + 1}`,
    });
    const eq = (att, def, p) => Object.assign(document.createElement("div"), {
      className: "compo-eq",
      textContent: `⚔️ ${att} · 🛡️ ${def} — ${p} % (cote ${cote(p / 100)})`,
    });
    d.append(titre, eq(o.att_a, o.def_a, pa), eq(o.att_b, o.def_b, 100 - pa));
    if (o.alertes.length)
      d.append(Object.assign(document.createElement("div"), { className: "alerte", textContent: texteAlerte(o.alertes) }));
    return d;
  }));
  zone.hidden = false;
});

// ---------- Événements ----------
document.querySelectorAll("#classement .onglets button").forEach((b) =>
  b.addEventListener("click", () => {
    poste = b.dataset.poste;
    document.querySelectorAll("#classement .onglets button").forEach((x) => x.classList.toggle("actif", x === b));
    afficherTable();
  }),
);

document.querySelectorAll("#courbe .onglets button").forEach((b) =>
  b.addEventListener("click", () => {
    posteCourbe = b.dataset.poste;
    document.querySelectorAll("#courbe .onglets button").forEach((x) => x.classList.toggle("actif", x === b));
    construireFiltreCourbe();
    afficherCourbe();
  }),
);

document.querySelectorAll("#menu button").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.vue === "saisie") message("");
    montrerVue(b.dataset.vue);
  }),
);
$("#choix-joueur").addEventListener("change", afficherFiche);

$("#tous").addEventListener("click", () => toutCocher(true));
$("#aucun").addEventListener("click", () => toutCocher(false));
$("#refresh").addEventListener("click", actualiser);
$("#courbe-defaut").addEventListener("click", () => { selectionCourbe = null; construireFiltreCourbe(); afficherCourbe(); });
$("#courbe-tous").addEventListener("click", () => { selectionCourbe = new Set(data.joueurs); construireFiltreCourbe(); afficherCourbe(); });
$("#courbe-aucun").addEventListener("click", () => { selectionCourbe = new Set(); construireFiltreCourbe(); afficherCourbe(); });
$("#exclure-novices").addEventListener("change", () => { afficherPodium("att"); afficherPodium("def"); afficherTable(); });

// ---------- Démarrage ----------
(async () => {
  try {
    $("#etat").textContent = "Chargement du moteur de calcul (quelques secondes)…";
    await Promise.all([initPython(), lirePhotos()]);
    await actualiser();
  } catch (e) {
    $("#etat").textContent = "Erreur au démarrage : " + e.message;
  }
})();