# Quant Terminal for Umbrel

A community app store with two apps:

- **Quant Terminal**, a self-hosted trading terminal (charts, indicators, drawings, alerts,
  screener, strategy tester, bar replay, paper trading) that runs on free public market data,
  with no account and no API key.
- **Mon Portefeuille**, a portfolio and watchlist tracker in the style of Yahoo Finance
  (French interface), with import of Yahoo Finance CSV exports.

## Install

1. In umbrelOS, open the **App Store**, click **⋯** (top right), then **Community App Stores**.
2. Paste `https://github.com/whiteeagle2020/umbrel-app-store` and click **Add**.
3. Open **Quant Terminal App Store** and install **Quant Terminal** and/or **Mon Portefeuille**.

The app sits behind the Umbrel login like other Umbrel apps. Your saved charts, watchlists and
alerts live in the app's `data` folder on the Umbrel.

Mon Portefeuille keeps your portfolios in its own `data` folder on the Umbrel (with a daily copy
in `data/backups`, 30 days).

## Credits

Quant Terminal is by Lewis Jackson, under the MIT licence (see `quant-terminal/app/LICENSE`
and `quant-terminal/app/NOTICE`). This package adds a symbol Details tab, a named time zone
setting and the settings needed to run behind Umbrel's app proxy. It is not affiliated with
TradingView, Inc.

## How the apps are built

Each app's code lives in `src/<app>`. On every push that changes it, the GitHub workflow
`.github/workflows/images.yml` builds a Docker image (official Node.js 22 base, no extra
dependencies) and publishes it as `ghcr.io/whiteeagle2020/<app>:<version from src/<app>/VERSION>`.
The app's `docker-compose.yml` names that image pinned by its digest, so an Umbrel update installs
exactly the reviewed build. (Umbrel updates refresh `umbrel-app.yml` and `docker-compose.yml`
only, so code shipped as plain files would never reach an installed app.)
