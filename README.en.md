<div align="center">

# FlowFind

**Live traffic, routes and open places, for any town.**

[Live site](https://flowfind.vercel.app) · [Français](README.md)

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-3-000000?logo=flask&logoColor=white)
![MapLibre](https://img.shields.io/badge/MapLibre_GL-5-396CB2)
![Vercel](https://img.shields.io/badge/Deployed_on-Vercel-000000?logo=vercel&logoColor=white)

</div>

![Traffic tab](docs/traffic.jpg)

## Contents

1. [Overview](#overview)
2. [Features](#features)
3. [Architecture](#architecture)
4. [Python highlights](#python-highlights)
5. [Installation](#installation)
6. [Configuration](#configuration)
7. [Data sources](#data-sources)

## Overview

FlowFind is a web application that brings together, on a 3D map, the state of traffic, the different ways to get around and the places open near the user. It works in any town: move the map and everything follows.

The server is written entirely in **Python** with Flask. The interface uses JavaScript, HTML and CSS, with the MapLibre GL mapping library.

## Features

| Tab | Content |
|---|---|
| **Traffic** | Share of slowed roads, length of jams, crashes and closures ranked by severity, a 90-minute forecast, road conditions from the weather, the nearest services by car. |
| **Routes** | Car, bike, walking, bus, train, metro and taxi compared; three road routes (recommended, alternative, shortest); the best time to leave; the official ticket price where the operator publishes it. |
| **Explore** | Restaurants, cafés, bars and sights with today's opening hours, photos chosen for their quality and a plain-language search. A place is shown only when an independent source confirms it. |

![Routes tab](docs/routes.jpg)

## Architecture

```
Browser (JavaScript, MapLibre GL)
        │  JSON requests
        ▼
Flask server (Python)  ──►  TomTom · OpenStreetMap · Overture Maps
        │                   Transitous · Open-Meteo · Wikidata · Gemini
        ▼
On-disk cache (responses, tiles, photos)
```

| Module | Role |
|---|---|
| `app.py` | Flask routes: pages and JSON API (`/api/traffic`, `/api/route`, `/api/transit`, `/api/explore/...`). |
| `traffic.py`, `flowstats.py`, `insights.py` | Traffic for a whole area, measured from traffic tiles, and derived figures. |
| `routes.py`, `transit.py` | Road routes and public transport, compared and adjusted for weather and incidents. |
| `explore.py`, `genuine.py`, `overture.py`, `view.py` | Finding places, checking they exist and spreading them across the visible area. |
| `pictures.py` | Choosing a representative photo for each place. |
| `weather.py`, `airquality.py`, `clock.py` | Weather, road conditions, air quality and time zone. |
| `search.py`, `town.py`, `nearby.py` | Address search, town information, nearest services. |
| `tomtom.py`, `tilecache.py`, `config.py` | TomTom client, relief tile cache, settings. |

## Python highlights

The server has 20 modules and about 4,100 lines, 40% of the code in this repository. **Flask is the only outside dependency**; everything else uses the standard library (`urllib`, `json`, `struct`, `threading`, `concurrent.futures`, `zoneinfo`).

- **Binary decoding.** TomTom's traffic tiles use the Protocol Buffers format. `flowstats.py` decodes them without any outside library, then measures road length at each congestion level.
- **Partial reads of very large files.** `overture.py` reads only the bytes it needs from Overture Maps' PMTiles archive with HTTP `Range` requests, instead of downloading the whole file.
- **Cross-checking data.** `genuine.py` shows a place only when a second source confirms it: OpenStreetMap, Wikidata, Overture Maps, Wikimedia Commons, the place's website or its opening hours.
- **Image analysis.** `pictures.py` reads JPEG, PNG and WebP headers to learn an image's size without downloading it in full, then leaves out logos and banners.
- **Route calculation.** `routes.py` corrects travel times for weather and incident risk; `transit.py` combines Transitous open timetables with TomTom travel times.
- **Concurrency and quotas.** Requests to several services run in parallel (`ThreadPoolExecutor`). An on-disk cache and monthly caps keep the application within the free API plans.
- **Serverless deployment.** On Vercel, a function only runs while a request is open, so slow results reach the page through long polling.

![Explore tab](docs/explore.jpg)

## Installation

Python 3.12 or newer.

```bash
git clone https://github.com/suirado/flowfind.git
cd flowfind
python -m pip install -r requirements.txt
python app.py
```

The application then runs at http://127.0.0.1:5000.

## Configuration

Copy `.env.example` to `.env` and fill in the keys:

| Variable | Purpose | Required |
|---|---|---|
| `TOMTOM_API_KEY` | Live traffic, routes and search ([free key](https://developer.tomtom.com)). Without it, traffic is simulated. | No |
| `GEMINI_API_KEY` | Plain-language search and photo choice in the Explore tab. | No |

## Data sources

| Data | Source |
|---|---|
| Base map | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, via [OpenFreeMap](https://openfreemap.org) |
| Traffic, routes, search | [TomTom](https://developer.tomtom.com) |
| Places | OpenStreetMap, [Overture Maps](https://overturemaps.org), Wikidata, Wikipedia |
| Public transport | [Transitous](https://transitous.org) |
| Weather and air quality | [Open-Meteo](https://open-meteo.com) |
