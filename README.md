# Stock Intelligence v1

Browser app for importing DriveWealth portfolio exports and checking each holding against simple position-size rules:

- Large cap stocks: max `10%` of portfolio each
- Mid cap stocks: max `5%` of portfolio each
- Speculative stocks: max `2.5%` of portfolio each

## What it does

- Accepts DriveWealth-style `CSV` uploads
- Accepts statement `PDF` uploads with best-effort text extraction
- Aggregates repeated ticker rows into one position
- Shows average price, last price, market value, unrealized P/L, and portfolio weight
- Auto-classifies each stock into `large`, `mid`, or `speculative` from market cap
- Flags any position that breaches the configured rule

## Run locally

Start the built-in local server so the app can also enrich holdings through Financial Modeling Prep:

```bash
cd /Users/rimildeyjsr/stock-intelligence
cp .env.example .env
# then add your FMP_API_KEY to .env
node server.js
```

Then open `http://localhost:4173`.

If you only want static file serving and do not need automatic market-cap enrichment, this still works:

```bash
cd /Users/rimildeyjsr/stock-intelligence
python3 -m http.server 4173
```

## Notes

- CSV import is the preferred path for clean analysis.
- PDF parsing is intentionally conservative. If a statement layout is unusual, export CSV from DriveWealth and import that instead.
- Automatic classification uses Financial Modeling Prep profile and quote data.
- Default bucket thresholds are:
  - `Large cap`: market cap `>= $10B`
  - `Mid cap`: market cap `>= $2B` and `< $10B`
  - `Speculative`: market cap `< $2B`
- v2 can add finance API integrations for stock discovery and buy/sell intelligence.
- There is no demo mode in the app. It only works with uploaded portfolio files.
