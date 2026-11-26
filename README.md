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
