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
- Lets you assign each stock to `large`, `mid`, or `speculative`
- Flags any position that breaches the configured rule
- Persists bucket assignments in browser `localStorage`

## Run locally

Because the app loads `pdf.js` from a CDN worker, serve it over a local HTTP server:

```bash
cd /Users/rimildeyjsr/stock-intelligence
python3 -m http.server 4173
```

Then open `http://localhost:4173`.

## Notes

- CSV import is the preferred path for clean analysis.
- PDF parsing is intentionally conservative. If a statement layout is unusual, export CSV from DriveWealth and import that instead.
- v1 does not fetch live market cap or recommendations. Bucket assignment is manual for now.
- v2 can add finance API integrations for stock discovery and buy/sell intelligence.
- There is no demo mode in the app. It only works with uploaded portfolio files.
