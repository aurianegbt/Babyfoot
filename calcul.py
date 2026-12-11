import csv
import io
import json

from openskill.models import PlackettLuce

MODELE = PlackettLuce()  # mu initial 25, sigma initial 8,33

POSTES = ("att", "def")
# Fiabilité d'une note : en dessous, le score est jugé peu fiable
MIN_MATCHS_FIABLE = 5   # matchs minimum à ce poste
SIGMA_MAX = 6.5         # incertitude max (départ à 8,33) — à ajuster en regardant la colonne ±
DERNIER = None  # dernier classement calculé, utilisé par predire()


def facteur_ecart(score_a: int, score_b: int) -> float:
    """Amplifie la mise à jour selon l'écart de buts.
    10-9 -> x0,6   10-5 -> x1,0   10-0 -> x1,5"""
    return 0.5 + abs(score_a - score_b) / 10


class Classement:
    def __init__(self):
        self.notes = {}   # (joueur, poste) -> rating OpenSkill
        self.matchs = {}  # (joueur, poste) -> nombre de lignes jouées à ce poste
        self.victoires = {}
        self.nb_parties = 0   # nombre de lignes (sert à l'axe de la courbe)
        self.historique = []  # note après chaque ligne

        # --- stats par MATCH (lignes à postes échangés fusionnées) ---
        self.nb_matchs = 0
        self.total = {}        # joueur -> matchs joués
        self.vic = {}          # joueur -> victoires
        self.serie = {}        # joueur -> victoires d'affilée en cours
        self.serie_max = {}
        self.pertes = {}
        self.pertes_max = {}
        self.duos = {}         # (joueur1, joueur2) trié -> [matchs, victoires]
        self.record_ecart = None
        self.record_upset = None
        self.liste_matchs = []

        # --- stats par LIGNE (variations de score) ---
        self.bond = None
        self.chute = None

    def note(self, joueur, poste):
        cle = (joueur, poste)
        if cle not in self.notes:
            autre = (joueur, "def" if poste == "att" else "att")
            if autre in self.notes:
                self.notes[cle] = MODELE.rating(mu=self.notes[autre].mu, name=f"{joueur}_{poste}")
            else:
                self.notes[cle] = MODELE.rating(name=f"{joueur}_{poste}")
            self.matchs[cle] = 0
            self.victoires[cle] = 0
        return self.notes[cle]

    def equipe(self, att, def_):
        return [self.note(att, "att"), self.note(def_, "def")]

    def _bond(self, cle, gain):
        info = {"joueur": cle[0], "poste": cle[1], "valeur": round(gain, 1), "partie": self.nb_parties}
        if self.bond is None or gain > self.bond["valeur"]:
            self.bond = info
        if self.chute is None or gain < self.chute["valeur"]:
            self.chute = info

    def jouer(self, att_a, def_a, att_b, def_b, score_a, score_b):
        """Met à jour les notes pour UNE ligne. Renvoie les chances de victoire avant la ligne."""
        cles = [[(att_a, "att"), (def_a, "def")], [(att_b, "att"), (def_b, "def")]]
        avant = [self.equipe(att_a, def_a), self.equipe(att_b, def_b)]
        proba = MODELE.predict_win(avant)
        apres = MODELE.rate(avant, scores=[score_a, score_b])
        f = facteur_ecart(score_a, score_b)
        self.nb_parties += 1
        for i_eq, equipe in enumerate(cles):
            gagne = 0.5 if score_a == score_b else float((score_a > score_b) == (i_eq == 0))
            for i_j, cle in enumerate(equipe):
                ancien, nouveau = avant[i_eq][i_j], apres[i_eq][i_j]
                nouveau.mu = ancien.mu + (nouveau.mu - ancien.mu) * f
                nouveau.name = ancien.name
                self.notes[cle] = nouveau
                # on ignore les 5 premiers matchs (l'incertitude gonfle les variations)
                if self.matchs[cle] >= 5:
                    self._bond(cle, nouveau.ordinal() - ancien.ordinal())
                self.matchs[cle] += 1
                self.victoires[cle] += gagne
                self.historique.append({
                    "partie": self.nb_parties, "joueur": cle[0], "poste": cle[1],
                    "score": round(nouveau.ordinal(), 2),
                })
        return proba

    # ----- stats par match (groupe = lignes d'un même match) -----
    def _series(self, joueurs, gagne):
        for j in joueurs:
            if gagne == 1:
                self.serie[j] = self.serie.get(j, 0) + 1
                self.pertes[j] = 0
            elif gagne == 0:
                self.pertes[j] = self.pertes.get(j, 0) + 1
                self.serie[j] = 0
            else:  # nul : casse les deux séries
                self.serie[j] = 0
                self.pertes[j] = 0
            self.serie_max[j] = max(self.serie_max.get(j, 0), self.serie[j])
            self.pertes_max[j] = max(self.pertes_max.get(j, 0), self.pertes[j])

    def clore_match(self, groupe, proba0):
        """groupe : liste de (joueurs[4], score_a, score_b). proba0 : chances avant la 1re ligne."""
        eq_a, eq_b = list(groupe[0][0][:2]), list(groupe[0][0][2:])
        ref = frozenset(eq_a)
        ta = tb = 0
        for joueurs, sa, sb in groupe:
            if frozenset(joueurs[:2]) == ref:
                ta += sa; tb += sb
            else:  # équipes inversées (A/B) dans cette ligne
                ta += sb; tb += sa
        gagne_a = 0.5 if ta == tb else float(ta > tb)

        self.nb_matchs += 1
        self.liste_matchs.append({
            "n": self.nb_matchs, "a": eq_a, "b": eq_b,
            "sa": ta, "sb": tb, "manches": len(groupe),
        })
        for equipe, gagne in ((eq_a, gagne_a), (eq_b, 1 - gagne_a)):
            self._series(equipe, gagne)
            for j in equipe:
                self.total[j] = self.total.get(j, 0) + 1
                self.vic[j] = self.vic.get(j, 0) + gagne
            duo = self.duos.setdefault(tuple(sorted(equipe)), [0, 0.0])
            duo[0] += 1
            duo[1] += gagne

        if ta == tb:
            return
        a_gagne = ta > tb
        info = {
            "gagnants": eq_a if a_gagne else eq_b,
            "perdants": eq_b if a_gagne else eq_a,
            "score": f"{max(ta, tb)}-{min(ta, tb)}",
            "partie": self.nb_parties,
        }
        ecart = abs(ta - tb)
        if self.record_ecart is None or ecart > self.record_ecart["ecart"]:
            self.record_ecart = {**info, "ecart": ecart}
        p = proba0[0] if a_gagne else proba0[1]
        if self.record_upset is None or p < self.record_upset["proba"]:
            self.record_upset = {**info, "proba": p}


def _meilleurs(d):
    """{joueur: valeur} -> {"valeur": max, "joueurs": [ex æquo]} (ou None)."""
    if not d:
        return None
    m = max(d.values())
    if m <= 0:
        return None
    return {"valeur": m, "joueurs": sorted(j for j, v in d.items() if v == m)}


def _mentions(c):
    taux = {j: round(100 * c.vic[j] / c.total[j]) for j in c.total if c.total[j] >= 10}
    pic = max(c.historique, key=lambda h: h["score"], default=None)

    duos = [(k, v) for k, v in c.duos.items() if v[0] >= 3]
    duo = max(duos, key=lambda kv: (kv[1][1] / kv[1][0], kv[1][0]), default=None)

    upset = c.record_upset if c.record_upset and c.record_upset["proba"] < 0.5 else None
    if upset:
        upset = {**upset, "proba": round(upset["proba"] * 100)}

    return {
        "serie_max": _meilleurs(c.serie_max),
        "serie_en_cours": _meilleurs(c.serie),
        "defaites_max": _meilleurs(c.pertes_max),
        "plus_actif": _meilleurs(c.total),
        "meilleur_taux": _meilleurs(taux),
        "pic": pic,
        "ecart": c.record_ecart,
        "upset": upset,
        "bond": c.bond if c.bond and c.bond["valeur"] > 0 else None,
        "chute": c.chute if c.chute and c.chute["valeur"] < 0 else None,
        "duo": None if duo is None else {
            "joueurs": list(duo[0]),
            "matchs": duo[1][0], "taux": round(100 * duo[1][1] / duo[1][0]),
            "invaincu": duo[1][1] == duo[1][0],
        },
    }


def _meme_match(prec, joueurs):
    """Mêmes équipes que la ligne précédente, avec au moins un échange de postes ?"""
    eq = lambda j: frozenset({frozenset(j[:2]), frozenset(j[2:])})
    return eq(prec) == eq(joueurs) and tuple(prec) != tuple(joueurs)


def calculer(texte_csv: str) -> str:
    """Prend le texte du CSV, renvoie un JSON (classements, historique, avertissements)."""
    global DERNIER
    c = Classement()
    avertissements = []
    lignes_ok = []
    lecteur = csv.DictReader(io.StringIO(texte_csv.lstrip("\ufeff"), newline=""))
    for n, brut in enumerate(lecteur, start=2):
        ligne = {(k or "").strip(): v for k, v in brut.items() if isinstance(v, str) or v is None}
        if not any((v or "").strip() for v in ligne.values()):
            continue  # ligne vide
        try:
            joueurs = [ligne[k].strip() for k in ("att_a", "def_a", "att_b", "def_b")]
            sa, sb = int(ligne["score_a"]), int(ligne["score_b"])
        except (KeyError, ValueError, AttributeError, TypeError):
            avertissements.append(f"Ligne {n} ignorée : illisible.")
            continue
        if len(set(joueurs)) != 4 or "" in joueurs:
            avertissements.append(f"Ligne {n} ignorée : il faut 4 joueurs différents.")
            continue
        lignes_ok.append((joueurs, sa, sb))

    # Regroupement : lignes consécutives = même match si postes échangés
    groupes = []
    for ligne in lignes_ok:
        if groupes and _meme_match(groupes[-1][-1][0], ligne[0]):
            groupes[-1].append(ligne)
        else:
            groupes.append([ligne])

    for groupe in groupes:
        proba0 = None
        for joueurs, sa, sb in groupe:
            p = c.jouer(*joueurs, sa, sb)
            if proba0 is None:
                proba0 = p
        c.clore_match(groupe, proba0)

    DERNIER = c

    classement = {}
    for poste in POSTES:
        lignes = [(j, r) for (j, p), r in c.notes.items() if p == poste]
        # Tri sur le score prudent (mu - 3 sigma)
        lignes.sort(key=lambda x: x[1].ordinal(), reverse=True)
        classement[poste] = [
            {
                "joueur": j,
                "score": round(r.ordinal(), 2),
                "niveau": round(r.mu, 2),
                "sigma": round(r.sigma, 2),
                "matchs": c.matchs[(j, poste)],
                "taux": c.victoires[(j, poste)] / c.matchs[(j, poste)],
                "serie": c.serie.get(j, 0),
            }
            for j, r in lignes
        ]

    joueurs_tous = sorted({j for (j, _p) in c.notes}, key=str.lower)
    return json.dumps({
        "classement": classement,
        "joueurs": joueurs_tous,
        "nb_parties": c.nb_parties,
        "nb_matchs": c.nb_matchs,
        "min_matchs": MIN_MATCHS_FIABLE,
        "historique": c.historique,
        "avertissements": avertissements,
        "mentions": _mentions(c),
        "liste_matchs": c.liste_matchs,
        "stats_joueurs": {
            j: {
                "matchs": c.total.get(j, 0), "victoires": c.vic.get(j, 0),
                "serie": c.serie.get(j, 0), "serie_max": c.serie_max.get(j, 0),
                "pertes_max": c.pertes_max.get(j, 0),
            } for j in joueurs_tous
        },
    }, ensure_ascii=False)


from itertools import permutations


def _rating(c, joueur, poste):
    cle = (joueur, poste)
    if cle in c.notes:
        return c.notes[cle]
    autre = (joueur, "def" if poste == "att" else "att")
    if autre in c.notes:
        return MODELE.rating(mu=c.notes[autre].mu)
    return MODELE.rating()


def _fiabilite(c, joueurs_postes):
    """Liste des joueurs dont la note à ce poste est peu fiable."""
    alertes = []
    for joueur, poste in joueurs_postes:
        cle = (joueur, poste)
        n = c.matchs.get(cle, 0)
        sigma = c.notes[cle].sigma if cle in c.notes else MODELE.rating().sigma
        if n < MIN_MATCHS_FIABLE or sigma > SIGMA_MAX:
            alertes.append({"joueur": joueur, "poste": poste, "matchs": n, "sigma": round(sigma, 2)})
    return alertes


def predire(att_a: str, def_a: str, att_b: str, def_b: str) -> str:
    """Probabilité de victoire de chaque équipe + score probable (indicatif)."""
    c = DERNIER
    equipes = [
        [_rating(c, att_a, "att"), _rating(c, def_a, "def")],
        [_rating(c, att_b, "att"), _rating(c, def_b, "def")],
    ]
    pa, pb = MODELE.predict_win(equipes)

    fav, p = (pa, "a") if pa >= pb else (pb, "b")
    perdant = min(9, round(10 * (1 - fav) / fav * 0.9))
    score_a, score_b = (10, perdant) if p == "a" else (perdant, 10)

    alertes = _fiabilite(c, [(att_a, "att"), (def_a, "def"), (att_b, "att"), (def_b, "def")])
    return json.dumps({"pa": pa, "pb": pb, "score_a": score_a, "score_b": score_b,
                       "alertes": alertes}, ensure_ascii=False)


def equilibrer(j1: str, j2: str, j3: str, j4: str) -> str:
    """Les 3 compositions les plus équilibrées parmi les 12 possibles."""
    c = DERNIER
    vus, options = set(), []
    for att_a, def_a, att_b, def_b in permutations([j1, j2, j3, j4]):
        cle = frozenset({(att_a, def_a), (att_b, def_b)})
        if cle in vus:          # même composition avec A et B échangées
            continue
        vus.add(cle)
        equipes = [
            [_rating(c, att_a, "att"), _rating(c, def_a, "def")],
            [_rating(c, att_b, "att"), _rating(c, def_b, "def")],
        ]
        pa, pb = MODELE.predict_win(equipes)
        options.append({
            "att_a": att_a, "def_a": def_a, "att_b": att_b, "def_b": def_b,
            "pa": pa, "pb": pb, "ecart": abs(pa - pb),
            "alertes": _fiabilite(c, [(att_a, "att"), (def_a, "def"), (att_b, "att"), (def_b, "def")]),
        })
    options.sort(key=lambda o: o["ecart"])
    return json.dumps(options[:3], ensure_ascii=False)
