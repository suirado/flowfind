<div align="center">

# FlowFind

**Trafic en direct, itinéraires et lieux ouverts, pour n'importe quelle ville.**

[Site en ligne](https://flowfind.vercel.app) · [English](README.en.md)

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-3-000000?logo=flask&logoColor=white)
![MapLibre](https://img.shields.io/badge/MapLibre_GL-5-396CB2)
![Vercel](https://img.shields.io/badge/D%C3%A9ploy%C3%A9_sur-Vercel-000000?logo=vercel&logoColor=white)

</div>

![Onglet Trafic](docs/traffic.jpg)

## Sommaire

1. [Présentation](#présentation)
2. [Fonctionnalités](#fonctionnalités)
3. [Architecture](#architecture)
4. [Points techniques en Python](#points-techniques-en-python)
5. [Installation](#installation)
6. [Configuration](#configuration)
7. [Sources des données](#sources-des-données)

## Présentation

FlowFind est une application web qui rassemble, sur une carte en 3D, l'état de la circulation, les différentes façons de se déplacer et les lieux ouverts autour de l'utilisateur. Elle fonctionne dans n'importe quelle ville : il suffit de déplacer la carte.

Le serveur est entièrement écrit en **Python** avec Flask. L'interface utilise JavaScript, HTML et CSS, avec la bibliothèque cartographique MapLibre GL.

## Fonctionnalités

| Onglet | Contenu |
|---|---|
| **Trafic** | Part des routes ralenties, longueur des bouchons, accidents et fermetures classés par gravité, prévision sur 90 minutes, état des routes selon la météo, services les plus proches en voiture. |
| **Itinéraires** | Comparaison de la voiture, du vélo, de la marche, du bus, du train, du métro et du taxi ; trois trajets routiers (recommandé, alternatif, plus court) ; meilleure heure de départ ; prix officiel du billet lorsque l'exploitant le publie. |
| **Explorer** | Restaurants, cafés, bars et lieux à visiter avec leurs horaires du jour, des photos choisies pour leur qualité et une recherche en langage naturel. Un lieu n'est affiché que s'il est confirmé par une source indépendante. |

![Onglet Itinéraires](docs/routes.jpg)

## Architecture

```
Navigateur (JavaScript, MapLibre GL)
        │  requêtes JSON
        ▼
Serveur Flask (Python)  ──►  TomTom · OpenStreetMap · Overture Maps
        │                    Transitous · Open-Meteo · Wikidata · Gemini
        ▼
Cache sur disque (réponses, tuiles, photos)
```

| Module | Rôle |
|---|---|
| `app.py` | Routes Flask : pages et API JSON (`/api/traffic`, `/api/route`, `/api/transit`, `/api/explore/...`). |
| `traffic.py`, `flowstats.py`, `insights.py` | Trafic d'une zone entière, mesuré à partir des tuiles de trafic, et indicateurs dérivés. |
| `routes.py`, `transit.py` | Itinéraires routiers et transports en commun, comparés et ajustés selon la météo et les incidents. |
| `explore.py`, `genuine.py`, `overture.py`, `view.py` | Recherche des lieux, vérification de leur existence et répartition sur toute la zone visible. |
| `pictures.py` | Choix d'une photo représentative pour chaque lieu. |
| `weather.py`, `airquality.py`, `clock.py` | Météo, état des routes, qualité de l'air et fuseau horaire. |
| `search.py`, `town.py`, `nearby.py` | Recherche d'adresses, informations sur la ville, services les plus proches. |
| `tomtom.py`, `tilecache.py`, `config.py` | Client TomTom, cache des tuiles de relief, réglages. |

## Points techniques en Python

Le serveur compte 20 modules et environ 4 100 lignes, soit 40 % du code du dépôt. **Flask est la seule dépendance externe** : tout le reste repose sur la bibliothèque standard (`urllib`, `json`, `struct`, `threading`, `concurrent.futures`, `zoneinfo`).

- **Décodage binaire.** Les tuiles de trafic TomTom sont au format Protocol Buffers. `flowstats.py` les décode sans bibliothèque externe, puis mesure les kilomètres de route à chaque niveau de congestion.
- **Lecture partielle de fichiers volumineux.** `overture.py` lit uniquement les octets nécessaires de l'archive PMTiles d'Overture Maps grâce aux requêtes HTTP `Range`, au lieu de télécharger le fichier entier.
- **Vérification croisée des données.** `genuine.py` n'affiche un lieu que si une deuxième source le confirme : OpenStreetMap, Wikidata, Overture Maps, Wikimedia Commons, le site du lieu ou ses horaires.
- **Analyse d'images.** `pictures.py` lit l'en-tête des fichiers JPEG, PNG et WebP pour connaître leurs dimensions sans les télécharger en entier, puis écarte logos et bannières.
- **Calcul d'itinéraires.** `routes.py` corrige les temps de trajet selon la météo et le risque d'incident ; `transit.py` combine les horaires ouverts de Transitous et les temps de TomTom.
- **Concurrence et quotas.** Les requêtes vers plusieurs services partent en parallèle (`ThreadPoolExecutor`). Un cache sur disque et des plafonds mensuels maintiennent l'application dans les limites gratuites des API.
- **Déploiement serverless.** Sur Vercel, une fonction ne s'exécute que pendant une requête ; les résultats longs à préparer sont donc transmis par *long polling*.

![Onglet Explorer](docs/explore.jpg)

## Installation

Python 3.12 ou plus récent.

```bash
git clone https://github.com/suirado/flowfind.git
cd flowfind
python -m pip install -r requirements.txt
python app.py
```

L'application est ensuite disponible sur http://127.0.0.1:5000.

## Configuration

Copier `.env.example` en `.env`, puis renseigner les clés :

| Variable | Rôle | Obligatoire |
|---|---|---|
| `TOMTOM_API_KEY` | Trafic, itinéraires et recherche en direct ([clé gratuite](https://developer.tomtom.com)). Sans clé, le trafic est simulé. | Non |
| `GEMINI_API_KEY` | Recherche en langage naturel et choix des photos dans l'onglet Explorer. | Non |

## Sources des données

| Donnée | Source |
|---|---|
| Fond de carte | © contributeurs [OpenStreetMap](https://www.openstreetmap.org/copyright), via [OpenFreeMap](https://openfreemap.org) |
| Trafic, itinéraires, recherche | [TomTom](https://developer.tomtom.com) |
| Lieux | OpenStreetMap, [Overture Maps](https://overturemaps.org), Wikidata, Wikipédia |
| Transports en commun | [Transitous](https://transitous.org) |
| Météo et qualité de l'air | [Open-Meteo](https://open-meteo.com) |
