<div align="right">

[🇬🇧 English](../docs/GUIDE.md) | 🇫🇷 Français

</div>

# Guide T2U : de Three.js à Unity

Tu donnes à T2U le dossier d'un projet Three.js, il te donne une map dans Unity. Cette page t'y amène pas à pas. Pour savoir ce qui se passe à l'intérieur, lis [Comment fonctionne T2U](../docs/COMMENT_CA_MARCHE.md).

**Choisis ta façon de faire :**

- [Tout seul](#tout-seul) : quelques étapes, une commande à taper.
- [Avec une IA](#avec-une-ia) : tu colles un message, l'assistant fait les étapes.

La map est la même dans les deux cas. T2U lui-même n'appelle jamais d'IA.

---

## Avant de commencer

- [Node.js 20+](https://nodejs.org/), [Git](https://git-scm.com/downloads), et Chrome ou Edge
- Un projet **Unity 6** créé avec le modèle **Universal 3D** (URP)
- Un projet Three.js que tu as fait, ou dont la licence te permet de le réutiliser

---

## Tout seul

### 1. Installe T2U (une seule fois)

```bash
git clone https://github.com/DevLiamDb/T2U.git
cd T2U
npm install
node ./bin/three2unity.js doctor
```

La dernière ligne doit dire `READY`. Sinon, elle indique ce qui manque.

### 2. Ajoute T2U à ton projet Unity (une fois par projet)

Dans Unity, ouvre *Window → Package Manager*, clique sur **`+` → Install package from git URL...** et colle :

```
https://github.com/DevLiamDb/T2U.git?path=/unity-package/com.three2unity.importer
```

Unity installe aussi glTFast, dont T2U a besoin. Un menu **Tools → Three2Unity** apparaît.

### 3. Exporte ta map

Depuis le dossier de T2U :

```bash
node ./bin/three2unity.js export "C:/chemin/vers/mon-projet" --out ./dist/ma-map.t2u
```

Rien à préparer dans ton projet : T2U trouve la page.

| Si... | Ajoute |
|---|---|
| c'est un projet Vite ou React pas encore compilé | `--build` |
| la page commence par un bouton « START » | `--click-start` |
| la page charge des fichiers venus d'Internet | `--allow-network` |

Lis les dernières lignes : elles disent où est la map, et ce qui n'a pas pu être gardé.

### 4. Importe-la dans Unity

1. Ouvre la scène qui va recevoir la map.
2. Ouvre **Tools → Three2Unity → Import .t2u Map**.
3. Clique sur **Browse...** et choisis le fichier `T2U/dist/ma-map.t2u`, ou glisse-le sur la fenêtre. C'est le seul fichier dont Unity a besoin.
4. Clique sur **Import Map into Scene**.

### 5. Vérifie-la

Lance **Tools → Three2Unity → Check the Map with the Drone**. Il compare Unity avec la page et ouvre un rapport. Marche ensuite dans la map : le drone ne vérifie ni les colliders ni les animations.

---

## Avec une IA

Ça marche avec un assistant capable de lancer des commandes sur ton ordinateur : Claude Code, Codex, Cursor et d'autres. Pourquoi c'est pratique :

- l'assistant **lance un outil au lieu de réécrire ta scène à la main** : il ne traduit pas les shaders et ne place pas les objets lui-même, ce qui économise du temps et des tokens
- `--json` lui donne des résultats qu'il sait lire, et des erreurs qui disent quoi changer
- chaque map contient `ai-handoff.md`, un résumé de la scène (noms, positions, points de départ, zones de déclenchement) pour écrire le C# de ton jeu

Ferme Unity, ou connecte ton assistant à Unity, puis colle ce message avec tes deux dossiers :

```text
Utilise T2U pour mettre ma map Three.js dans mon projet Unity.
Clone https://github.com/DevLiamDb/T2U et suis son fichier AGENTS.md.

Mon projet Three.js : C:/chemin/vers/mon-projet
Mon projet Unity 6 URP : C:/chemin/vers/mon-projet-unity

Ne modifie pas mon projet Three.js. À la fin, dis-moi ce que T2U n'a pas pu garder.
```

Une fois la map en place, demande le jeu :

```text
Lis Assets/Three2UnityImports/<map>/ai-handoff.md, puis écris le C# pour [ce que fait le joueur].
```

T2U n'envoie rien en ligne. Ton assistant, lui, peut envoyer ce qu'il lit à son fournisseur : regarde ses réglages si ton projet est privé.

---

## Les bonnes habitudes

- **Donne toujours le même `--out`** pour une même map. C'est ainsi qu'Unity reconnaît les objets.
- **Fais tes retouches dans Unity, pas dans le fichier `.t2u`.** Elles restent après le prochain import. [Ce qui est gardé](../docs/COMMENT_CA_MARCHE.md#retoucher-la-map-puis-la-réimporter)
- **Beaucoup de lampes ?** Règle le renderer URP sur **Forward+**.
- **Plusieurs scènes dans la page ?** Indique la bonne avec le [hook manuel](README.md#export).
- **Le jeu reste à écrire.** T2U apporte l'environnement, pas le gameplay JavaScript, les menus ni les sons.

## Quelque chose ne va pas

| Tu vois | Fais ceci |
|---|---|
| « has to be built first » | Ajoute `--build` |
| L'export ne trouve pas de scène | Lis la raison dans l'erreur. Souvent `--allow-network` ou `--click-start` |
| La page a besoin de son propre serveur | Lance-le et exporte son adresse : `export http://localhost:5173/` |
| Il manque une partie du monde | La page ne l'avait pas encore chargée. Essaie `--wait 10000` |
| Des surfaces roses dans Unity | Vérifie que le projet utilise URP, puis lis la Console et le rapport du drone |
| Pas de flammes ni de fumée | Elles sont cachées exprès. La fenêtre d'import les réaffiche, figées |
| Autre chose | [Ouvre une issue](https://github.com/DevLiamDb/T2U/issues) avec la commande et son message |

## Ce que tu as le droit d'en faire

T2U est gratuit pour les projets personnels, l'apprentissage, la recherche et tout ce qui ne rapporte pas d'argent, avec ou sans IA. Tu peux publier et montrer ces projets. **Tout ce qui rapporte de l'argent demande une licence commerciale.** Voir [LICENSE](../LICENSE).
