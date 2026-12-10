import csv
import io
import json

from openskill.models import PlackettLuce

MODELE = PlackettLuce()  # mu initial 25, sigma initial 8,33

POSTES = ("att", "def")
DERNIER = None

def facteur_ecart(score_a: int, score_b: int) -> float:
    """Amplifie la mise à jour selon l'écart de buts.
    10-9 -> x0,6   10-5 -> x1,0   10-0 -> x1,5"""
    return 0.5 + abs(score_a - score_b) / 10


class Classement:
    def __init__(self):
        self.notes = {}   # (joueur, poste) -> rating OpenSkill
        self.matchs = {}  # (joueur, poste) -> nombre de matchs joués
        self.victoires = {}
        self.nb_parties = 0
        self.historique = []  # note après chaque partie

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

    def jouer(self, att_a, def_a, att_b, def_b, score_a, score_b):
        cles = [[(att_a, "att"), (def_a, "def")], [(att_b, "att"), (def_b, "def")]]
        avant = [self.equipe(att_a, def_a), self.equipe(att_b, def_b)]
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
                self.matchs[cle] += 1
                self.victoires[cle] += gagne
                self.historique.append({
                    "partie": self.nb_parties, "joueur": cle[0], "poste": cle[1],
                    "score": round(nouveau.ordinal(), 2),
                })


def calculer(texte_csv: str) -> str:
    """Prend le texte du CSV, renvoie un JSON (classements, historique, avertissements)."""
    c = Classement()
    avertissements = []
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
        c.jouer(*joueurs, sa, sb)
    global DERNIER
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
            }
            for j, r in lignes
        ]

    joueurs_tous = sorted({j for (j, _p) in c.notes}, key=str.lower)
    return json.dumps({
        "classement": classement,
        "joueurs": joueurs_tous,
        "nb_parties": c.nb_parties,
        "historique": c.historique,
        "avertissements": avertissements,
    }, ensure_ascii=False)

def predire(att_a: str, def_a: str, att_b: str, def_b: str) -> str:
    """Probabilité de victoire de chaque équipe + score probable (indicatif)."""
    c = DERNIER

    def rating(joueur, poste):
        # ne modifie pas le classement : un inconnu prend le niveau par défaut
        cle = (joueur, poste)
        if cle in c.notes:
            return c.notes[cle]
        autre = (joueur, "def" if poste == "att" else "att")
        if autre in c.notes:
            return MODELE.rating(mu=c.notes[autre].mu)
        return MODELE.rating()

    equipes = [
        [rating(att_a, "att"), rating(def_a, "def")],
        [rating(att_b, "att"), rating(def_b, "def")],
    ]
    pa, pb = MODELE.predict_win(equipes)

    # Score probable : le favori marque 10, l'autre équipe en proportion de ses chances
    fav, p = (pa, "a") if pa >= pb else (pb, "b")
    perdant = min(9, round(10 * (1 - fav) / fav * 0.9))
    score_a, score_b = (10, perdant) if p == "a" else (perdant, 10)

    return json.dumps({"pa": pa, "pb": pb, "score_a": score_a, "score_b": score_b})
