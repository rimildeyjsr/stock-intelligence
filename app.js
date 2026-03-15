const state = {
  holdings: [],
  messages: [
    {
      tone: "info",
      text:
        "CSV imports map columns automatically when common DriveWealth-style headers are present. PDF parsing is best-effort and may need a CSV fallback if the statement layout is unusual.",
    },
  ],
  sourceLabel: "No file loaded",
  enrichmentStatus:
    "Financial data enrichment is offline. Start the app with the local Node server and an FMP_API_KEY to auto-classify holdings by market cap.",
  limits: {
    large: 10,
    mid: 5,
    speculative: 2.5,
  },
};

const dom = {
  fileInput: document.querySelector("#file-input"),
  uploadZone: document.querySelector("#upload-zone"),
  clearData: document.querySelector("#clear-data"),
  sourceBadge: document.querySelector("#source-badge"),
  metricsGrid: document.querySelector("#metrics-grid"),
  allocationStrip: document.querySelector("#allocation-strip"),
  messages: document.querySelector("#messages"),
  holdingsBody: document.querySelector("#holdings-body"),
  tableMeta: document.querySelector("#table-meta"),
  apiStatus: document.querySelector("#api-status"),
  limitLarge: document.querySelector("#limit-large"),
  limitMid: document.querySelector("#limit-mid"),
  limitSpeculative: document.querySelector("#limit-speculative"),
};

init();

function init() {
  dom.fileInput.addEventListener("change", handleFileInput);
  dom.uploadZone.addEventListener("dragenter", handleDragState);
  dom.uploadZone.addEventListener("dragover", handleDragState);
  dom.uploadZone.addEventListener("dragleave", clearDragState);
  dom.uploadZone.addEventListener("drop", handleDrop);
  dom.clearData.addEventListener("click", clearPortfolio);
  dom.limitLarge.addEventListener("input", handleLimitChange);
  dom.limitMid.addEventListener("input", handleLimitChange);
  dom.limitSpeculative.addEventListener("input", handleLimitChange);
  dom.holdingsBody.addEventListener("change", handleAveragePriceEdit);
  render();
  probeEnrichment();
}

function handleLimitChange() {
  state.limits = {
    large: sanitizeLimit(dom.limitLarge.value, 10),
    mid: sanitizeLimit(dom.limitMid.value, 5),
    speculative: sanitizeLimit(dom.limitSpeculative.value, 2.5),
  };
  render();
}

function sanitizeLimit(rawValue, fallback) {
  const next = Number.parseFloat(rawValue);
  return Number.isFinite(next) && next >= 0 ? next : fallback;
}

function handleDragState(event) {
  event.preventDefault();
  dom.uploadZone.classList.add("is-dragging");
}

function clearDragState(event) {
  event.preventDefault();
  dom.uploadZone.classList.remove("is-dragging");
}

async function handleDrop(event) {
  event.preventDefault();
  dom.uploadZone.classList.remove("is-dragging");
  const [file] = event.dataTransfer?.files || [];
  if (!file) {
    return;
  }
  await importFile(file);
}

async function handleFileInput(event) {
  const [file] = event.target.files || [];
  if (!file) {
    return;
  }

  await importFile(file);
  event.target.value = "";
}

async function importFile(file) {
  if (!file) {
    return;
  }

  setMessages([{ tone: "info", text: `Parsing ${file.name}...` }]);

  try {
    const extension = file.name.split(".").pop()?.toLowerCase();
    let holdings = [];

    if (extension === "csv") {
      holdings = parseCsvPortfolio(await file.text());
    } else if (extension === "pdf") {
      holdings = await parsePdfPortfolio(await file.arrayBuffer());
    } else {
      throw new Error("Unsupported file type. Use CSV or PDF.");
    }

    if (!holdings.length) {
      throw new Error(
        "No holdings were detected in the file. Try a CSV export for a cleaner import."
      );
    }

    commitPortfolio(holdings, file.name);
  } catch (error) {
    setMessages([
      {
        tone: "warn",
        text: error instanceof Error ? error.message : "Import failed.",
      },
    ]);
  }
}

function clearPortfolio() {
  state.holdings = [];
  state.sourceLabel = "No file loaded";
  setMessages([
    {
      tone: "info",
      text:
        "Portfolio cleared. Load another CSV or PDF to rebuild the dashboard.",
    },
  ]);
  render();
}

function commitPortfolio(holdings, label) {
  state.holdings = enrichHoldings(aggregateHoldings(holdings));
  state.sourceLabel = label;

  const warnings = [];

  setMessages(
    warnings.length
      ? warnings
      : [
          {
            tone: "success",
            text: `Loaded ${state.holdings.length} holding${state.holdings.length > 1 ? "s" : ""} from ${label}.`,
          },
        ]
  );
  render();
  enrichHoldingsFromApi();
}

function setMessages(messages) {
  state.messages = messages;
  renderMessages();
}

function parseCsvPortfolio(text) {
  const rows = parseCsv(text).filter((row) => row.some((cell) => cell.trim()));
  if (!rows.length) {
    return [];
  }

  const headerRow = rows[0];
  const headers = headerRow.map(normalizeHeader);
  const columns = detectColumns(headers);
  const hasStructuredHeader = columns.ticker !== -1 || columns.name !== -1;

  const bodyRows = hasStructuredHeader ? rows.slice(1) : rows;
  const holdings = bodyRows
    .map((row) => mapCsvRow(row, columns))
    .filter(Boolean);

  if (holdings.length) {
    return holdings;
  }

  return rows.map((row) => parseFreeformRow(row.join(" "))).filter(Boolean);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const nextChar = text[index + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        cell += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(cell);
      cell = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && nextChar === "\n") {
        index += 1;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }

    cell += char;
  }

  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function normalizeHeader(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ");
}

function detectColumns(headers) {
  return {
    ticker: findHeaderIndex(headers, ["ticker", "symbol", "stock", "security"]),
    name: findHeaderIndex(headers, ["name", "description", "company"]),
    shares: findHeaderIndex(headers, [
      "shares",
      "quantity",
      "qty",
      "units",
      "position",
    ]),
    avgPrice: findHeaderIndex(headers, [
      "average price",
      "avg price",
      "avg cost",
      "cost basis per share",
      "average cost",
      "cost per share",
    ]),
    currentPrice: findHeaderIndex(headers, [
      "current price",
      "last price",
      "market price",
      "price",
      "close price",
    ]),
    marketValue: findHeaderIndex(headers, [
      "market value",
      "value",
      "current value",
      "position value",
      "net value",
    ]),
    profitLoss: findHeaderIndex(headers, [
      "profit loss",
      "gain loss",
      "unrealized gain loss",
      "p l",
      "pl",
    ]),
    bucket: findHeaderIndex(headers, ["bucket", "classification", "cap size"]),
  };
}

function findHeaderIndex(headers, aliases) {
  return headers.findIndex((header) =>
    aliases.some((alias) => header.includes(alias))
  );
}

function mapCsvRow(row, columns) {
  const ticker = pickField(row, columns.ticker);
  const name = pickField(row, columns.name);
  const shares = parseNumber(pickField(row, columns.shares));
  const avgPrice = parseNumber(pickField(row, columns.avgPrice));
  const currentPrice = parseNumber(pickField(row, columns.currentPrice));
  const marketValue = parseNumber(pickField(row, columns.marketValue));
  const profitLoss = parseNumber(pickField(row, columns.profitLoss));
  const bucket = normalizeBucket(pickField(row, columns.bucket));

  if (!ticker && !name) {
    return null;
  }

  return createHolding({
    ticker: ticker || inferTickerFromName(name),
    name: name || ticker,
    shares,
    avgPrice,
    currentPrice,
    marketValue,
    profitLoss,
    bucket,
    marketCap: null,
  });
}

function pickField(row, index) {
  return index >= 0 ? String(row[index] || "").trim() : "";
}

function inferTickerFromName(name) {
  const match = String(name || "").match(/\b[A-Z]{1,5}(?:\.[A-Z]{1,2})?\b/);
  return match ? match[0] : "";
}

function parseNumber(rawValue) {
  const value = String(rawValue || "")
    .replace(/[$,%]/g, "")
    .replace(/[()]/g, (match) => (match === "(" ? "-" : ""))
    .replace(/,/g, "")
    .trim();

  if (!value) {
    return null;
  }

  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function parsePdfPortfolio(arrayBuffer) {
  if (!window.pdfjsLib) {
    throw new Error(
      "PDF.js did not load. Refresh and try again, or use a CSV export."
    );
  }

  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const holdings = [];
  let insideEquitySection = false;

  for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
    const page = await pdf.getPage(pageIndex);
    const content = await page.getTextContent();
    const lines = rebuildPdfLines(content.items);

    for (const line of lines) {
      const sectionSignal = getPdfSectionSignal(line);

      if (sectionSignal === "equity-start") {
        insideEquitySection = true;
        continue;
      }

      if (sectionSignal === "section-end") {
        insideEquitySection = false;
        continue;
      }

      if (!insideEquitySection) {
        continue;
      }

      const parsed = parseStatementHoldingRow(line);
      if (parsed) {
        holdings.push(parsed);
      }
    }
  }

  return holdings;
}

function rebuildPdfLines(items) {
  const rows = new Map();

  items.forEach((item) => {
    const y = Math.round(item.transform[5]);
    const key = String(y);
    const existing = rows.get(key) || [];
    existing.push({ x: item.transform[4], text: item.str });
    rows.set(key, existing);
  });

  return Array.from(rows.entries())
    .sort((left, right) => Number(right[0]) - Number(left[0]))
    .map(([, entry]) =>
      entry
        .sort((left, right) => left.x - right.x)
        .map((part) => part.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);
}

function parseFreeformRow(line) {
  const compactLine = String(line || "").replace(/\s+/g, " ").trim();
  if (!compactLine) {
    return null;
  }

  const structuredHolding = parseStatementHoldingRow(compactLine);
  if (structuredHolding) {
    return structuredHolding;
  }

  const tickerMatch = compactLine.match(/\b[A-Z]{1,5}(?:\.[A-Z]{1,2})?\b/);
  const numberMatches = [...compactLine.matchAll(/-?\$?\d[\d,]*(?:\.\d+)?/g)];
  if (!tickerMatch || numberMatches.length < 3) {
    return null;
  }

  const ticker = tickerMatch[0];
  if (isExcludedTicker(ticker)) {
    return null;
  }

  const firstNumberIndex = numberMatches[0].index ?? compactLine.length;
  const prefix = compactLine.slice(0, firstNumberIndex).trim();
  const name = prefix.replace(ticker, "").trim() || ticker;
  const numbers = numberMatches.map((match) => parseNumber(match[0])).filter(Number.isFinite);

  if (numbers.length < 3) {
    return null;
  }

  const shares = numbers[0];
  const avgPrice = numbers[1];
  let currentPrice = numbers[2];
  let marketValue = numbers[3] || null;

  if (!marketValue && shares && currentPrice) {
    marketValue = shares * currentPrice;
  }

  if (marketValue && shares) {
    currentPrice = marketValue / shares;
  }

  return createHolding({
    ticker,
    name,
    shares,
    avgPrice,
    currentPrice,
    marketValue,
  });
}

function parseStatementHoldingRow(line) {
  if (isStatementHeaderLine(line) || isExcludedStatementLine(line)) {
    return null;
  }

  const rowPattern =
    /^(?<name>.+?)\s+(?<ticker>[A-Z]{1,6}(?:\.[A-Z]{1,2})?)\s+(?<shares>[\d,]+(?:\.\d+)?)\s+(?<unitCost>\(?\$?[\d,]+(?:\.\d+)?\)?)\s+(?<totalCost>\(?\$?[\d,]+(?:\.\d+)?\)?)\s+(?<marketPrice>\(?\$?[\d,]+(?:\.\d+)?\)?)\s+(?<marketValue>\(?\$?[\d,]+(?:\.\d+)?\)?)\s+(?<gainLoss>\(?\$?[\d,]+(?:\.\d+)?\)?)\s+(?<accountType>[A-Z])$/;

  const match = line.match(rowPattern);
  if (!match?.groups) {
    return null;
  }

  const ticker = match.groups.ticker;
  if (isExcludedTicker(ticker)) {
    return null;
  }

  return createHolding({
    ticker,
    name: normalizeStatementName(match.groups.name),
    shares: parseNumber(match.groups.shares),
    avgPrice: parseNumber(match.groups.unitCost),
    currentPrice: parseNumber(match.groups.marketPrice),
    marketValue: parseNumber(match.groups.marketValue),
    profitLoss: parseNumber(match.groups.gainLoss),
    marketCap: null,
  });
}

function isStatementHeaderLine(line) {
  const upper = line.toUpperCase();
  return (
    upper === "EQUITY" ||
    upper.includes("DESCRIPTION SYMBOL QUANTITY UNIT COST") ||
    upper.includes("MARKET VALUE GAIN/ (LOSS)") ||
    upper.includes("A/C TYPE")
  );
}

function normalizeStatementName(name) {
  return String(name || "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isExcludedStatementLine(line) {
  const upper = String(line || "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();

  return (
    upper.includes("DW BANK SWEEP") ||
    upper.includes("FDIC INSURED DEPOSIT") ||
    upper.includes("NOT COVERED BY SIPC") ||
    upper.includes("BANK SWEEP")
  );
}

function getPdfSectionSignal(line) {
  const upper = String(line || "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();

  if (!upper) {
    return "none";
  }

  if (upper === "EQUITY") {
    return "equity-start";
  }

  if (
    upper === "MONEY MARKET FUND" ||
    upper === "MONEY MARKET FUNDS" ||
    upper === "MUTUAL FUND" ||
    upper === "MUTUAL FUNDS" ||
    upper === "BANK SWEEP" ||
    upper === "FIXED INCOME" ||
    upper === "OPTIONS" ||
    upper === "CASH AND CASH EQUIVALENTS" ||
    upper === "CASH & CASH EQUIVALENTS"
  ) {
    return "section-end";
  }

  if (
    upper.startsWith("TOTAL MONEY MARKET") ||
    upper.startsWith("TOTAL MUTUAL FUND") ||
    upper.startsWith("TOTAL FIXED INCOME") ||
    upper.startsWith("TOTAL OPTIONS") ||
    upper.startsWith("TOTAL CASH")
  ) {
    return "section-end";
  }

  return "none";
}

function isExcludedTicker(ticker) {
  return [
    "USD",
    "NAV",
    "DATE",
    "PAGE",
    "TOTAL",
    "CASH",
    "GAIN",
    "LOSS",
  ].includes(ticker);
}

function createHolding(input) {
  const ticker = String(input.ticker || "")
    .trim()
    .toUpperCase();
  const name = String(input.name || ticker).trim();
  const shares = coercePositiveNumber(input.shares);
  const avgPrice = coercePositiveNumber(input.avgPrice);
  const marketValue =
    coercePositiveNumber(input.marketValue) ??
    (shares && input.currentPrice ? shares * input.currentPrice : null);
  const currentPrice =
    coercePositiveNumber(input.currentPrice) ?? (shares && marketValue ? marketValue / shares : null);
  const costBasis = shares && avgPrice ? shares * avgPrice : null;
  const profitLoss =
    Number.isFinite(input.profitLoss) ? input.profitLoss : marketValue && costBasis ? marketValue - costBasis : null;
  const bucket = normalizeBucket(input.bucket);

  if (!ticker) {
    return null;
  }

  return {
    ticker,
    name,
    shares,
    avgPrice,
    currentPrice,
    marketValue,
    costBasis,
    profitLoss,
    bucket,
    marketCap: coercePositiveNumber(input.marketCap),
  };
}

function coercePositiveNumber(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeBucket(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized.startsWith("large")) {
    return "large";
  }
  if (normalized.startsWith("mid")) {
    return "mid";
  }
  if (normalized.startsWith("spec")) {
    return "speculative";
  }
  return "";
}

function aggregateHoldings(holdings) {
  const byTicker = new Map();

  for (const holding of holdings) {
    if (!holding) {
      continue;
    }

    const existing = byTicker.get(holding.ticker);
    if (!existing) {
      byTicker.set(holding.ticker, { ...holding });
      continue;
    }

    const nextShares = (existing.shares || 0) + (holding.shares || 0);
    const nextMarketValue = (existing.marketValue || 0) + (holding.marketValue || 0);
    const nextCostBasis = (existing.costBasis || 0) + (holding.costBasis || 0);

    existing.name = existing.name.length >= holding.name.length ? existing.name : holding.name;
    existing.shares = nextShares || null;
    existing.marketValue = nextMarketValue || null;
    existing.costBasis = nextCostBasis || null;
    existing.avgPrice = nextShares ? nextCostBasis / nextShares : existing.avgPrice;
    existing.currentPrice = nextShares ? nextMarketValue / nextShares : existing.currentPrice;
    existing.profitLoss =
      Number.isFinite(existing.profitLoss) || Number.isFinite(holding.profitLoss)
        ? (existing.profitLoss || 0) + (holding.profitLoss || 0)
        : nextMarketValue && nextCostBasis
          ? nextMarketValue - nextCostBasis
          : null;
    existing.bucket = existing.bucket || holding.bucket;
  }

  return Array.from(byTicker.values());
}

function enrichHoldings(holdings) {
  const totalValue = holdings.reduce(
    (sum, holding) => sum + (holding.marketValue || 0),
    0
  );

  return holdings
    .map((holding) => {
      const weight = totalValue ? ((holding.marketValue || 0) / totalValue) * 100 : 0;
      const limit = getLimitForBucket(holding.bucket);
      const status = !holding.bucket
        ? "unclassified"
        : weight > limit
          ? "breach"
          : "ok";

      return {
        ...holding,
        weight,
        limit,
        status,
        maxAllowedValue: limit ? (totalValue * limit) / 100 : null,
      };
    })
    .sort((left, right) => (right.marketValue || 0) - (left.marketValue || 0));
}

function getLimitForBucket(bucket) {
  if (!bucket) {
    return null;
  }
  return state.limits[bucket];
}

function handleAveragePriceEdit(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches("[data-avg-price]")) {
    return;
  }

  const ticker = target.dataset.avgPrice;
  const nextAveragePrice = parseNumber(target.value);

  state.holdings = enrichHoldings(
    state.holdings.map((holding) => {
      if (holding.ticker !== ticker) {
        return holding;
      }

      const avgPrice = Number.isFinite(nextAveragePrice) ? nextAveragePrice : null;
      const costBasis =
        Number.isFinite(avgPrice) && Number.isFinite(holding.shares)
          ? holding.shares * avgPrice
          : null;
      const profitLoss =
        Number.isFinite(holding.marketValue) && Number.isFinite(costBasis)
          ? holding.marketValue - costBasis
          : null;

      return {
        ...holding,
        avgPrice,
        costBasis,
        profitLoss,
      };
    })
  );

  render();
}

function render() {
  renderSource();
  renderMessages();
  renderApiStatus();
  renderMetrics();
  renderAllocationStrip();
  renderHoldingsTable();
}

function renderSource() {
  dom.sourceBadge.textContent = state.sourceLabel;
}

function renderMessages() {
  dom.messages.innerHTML = "";
  state.messages.forEach((message) => {
    const item = document.createElement("div");
    item.className = `message ${message.tone}`;
    item.textContent = message.text;
    dom.messages.appendChild(item);
  });
}

function renderApiStatus() {
  dom.apiStatus.textContent = state.enrichmentStatus;
}

function renderMetrics() {
  if (!state.holdings.length) {
    dom.metricsGrid.innerHTML = [
    createMetricCard("Portfolio value", "$0"),
    createMetricCard("Positions", "0"),
    createMetricCard("Rule breaches", "0"),
    createMetricCard("Unclassified", "0"),
      createMetricCard("Net P/L", "$0"),
    ].join("");
    return;
  }

  const totalValue = sumHoldings("marketValue");
  const breaches = state.holdings.filter((holding) => holding.status === "breach").length;
  const unclassified = state.holdings.filter((holding) => holding.status === "unclassified").length;
  const netProfit = sumHoldings("profitLoss");

  dom.metricsGrid.innerHTML = [
    createMetricCard("Portfolio value", formatCurrency(totalValue), "Across imported holdings"),
    createMetricCard("Positions", String(state.holdings.length), "Unique tickers after aggregation"),
    createMetricCard("Rule breaches", String(breaches), "Stocks above their bucket max"),
    createMetricCard("Unclassified", String(unclassified), "Market-cap data unavailable"),
    createMetricCard("Live P/L", formatCurrency(netProfit), "Calculated from live price vs average cost"),
  ].join("");
}

function createMetricCard(label, value, hint = "") {
  return `<article class="metric-card"><p>${label}</p><strong>${value}</strong><p>${hint}</p></article>`;
}

function sumHoldings(field) {
  return state.holdings.reduce((sum, holding) => sum + (holding[field] || 0), 0);
}

function renderAllocationStrip() {
  if (!state.holdings.length) {
    dom.allocationStrip.className = "allocation-strip empty-state";
    dom.allocationStrip.textContent = "Load a file to render positions.";
    return;
  }

  dom.allocationStrip.className = "allocation-strip";
  dom.allocationStrip.innerHTML = "";

  state.holdings.forEach((holding) => {
    const tile = document.createElement("article");
    tile.className = "holding-tile";
    tile.style.flex = `${Math.max(holding.weight, 6)} 1 180px`;
    tile.style.background = tileBackgroundForStatus(holding.status);
    tile.innerHTML = `
      <div>
        <div class="holding-chip">
          <span>${labelForBucket(holding.bucket)}</span>
        </div>
      </div>
      <div>
        <strong>${holding.ticker}</strong>
        <p>${formatPercent(holding.weight)} of portfolio</p>
        <p>${formatCurrency(holding.marketValue)}</p>
      </div>
    `;
    dom.allocationStrip.appendChild(tile);
  });
}

function tileBackgroundForStatus(status) {
  if (status === "breach") {
    return "linear-gradient(135deg, rgba(255, 109, 94, 0.4), rgba(53, 10, 14, 0.88))";
  }
  if (status === "ok") {
    return "linear-gradient(135deg, rgba(73, 209, 125, 0.26), rgba(8, 34, 20, 0.92))";
  }
  return "linear-gradient(135deg, rgba(140, 167, 212, 0.26), rgba(14, 27, 48, 0.92))";
}

function renderHoldingsTable() {
  if (!state.holdings.length) {
    dom.tableMeta.textContent = "No holdings loaded.";
    dom.holdingsBody.innerHTML =
      '<tr><td colspan="12" class="empty-row">Upload a DriveWealth export to populate the analysis table.</td></tr>';
    return;
  }

  dom.tableMeta.textContent = `${state.holdings.length} holdings sorted by market value.`;
  dom.holdingsBody.innerHTML = state.holdings
    .map(
      (holding) => `
        <tr>
          <td><strong>${holding.ticker}</strong></td>
          <td>
            <strong>${escapeHtml(holding.name)}</strong>
            <small>${formatShares(holding.shares)} shares</small>
          </td>
          <td>${labelForBucket(holding.bucket)}</td>
          <td>${formatLargeNumber(holding.marketCap)}</td>
          <td>${formatShares(holding.shares)}</td>
          <td>
            <input
              type="number"
              min="0"
              step="0.01"
              inputmode="decimal"
              data-avg-price="${holding.ticker}"
              value="${formatEditableNumber(holding.avgPrice)}"
            />
          </td>
          <td>${formatCurrency(holding.currentPrice)}</td>
          <td>${formatCurrency(holding.marketValue)}</td>
          <td class="${valueClass(holding.profitLoss)}">${formatCurrency(holding.profitLoss)}</td>
          <td>${formatPercent(holding.weight)}</td>
          <td>${holding.limit ? formatPercent(holding.limit) : "No market cap"}</td>
          <td>${renderStatusTag(holding)}</td>
        </tr>
      `
    )
    .join("");
}

function renderStatusTag(holding) {
  if (holding.status === "breach") {
    const overBy = holding.limit ? holding.weight - holding.limit : 0;
    return `<span class="status-tag status-warn">Over by ${formatPercent(overBy)}</span>`;
  }
  if (holding.status === "ok") {
    return '<span class="status-tag status-good">Within rule</span>';
  }
  return '<span class="status-tag status-unknown">No market cap</span>';
}

function labelForBucket(bucket) {
  if (bucket === "large") {
    return "Large cap";
  }
  if (bucket === "mid") {
    return "Mid cap";
  }
  if (bucket === "speculative") {
    return "Speculative";
  }
  return "Unclassified";
}

function formatCurrency(value) {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
}

function formatPercent(value) {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)}%`;
}

function formatShares(value) {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return value >= 100 ? value.toFixed(0) : value.toFixed(2).replace(/\.00$/, "");
}

function formatLargeNumber(value) {
  if (!Number.isFinite(value)) {
    return "—";
  }

  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function formatEditableNumber(value) {
  if (!Number.isFinite(value)) {
    return "";
  }

  return value.toFixed(2);
}

function valueClass(value) {
  if (!Number.isFinite(value)) {
    return "";
  }
  return value >= 0 ? "value-positive" : "value-negative";
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function probeEnrichment() {
  try {
    const response = await fetch("/api/health");
    if (!response.ok) {
      throw new Error("offline");
    }

    const data = await response.json();
    state.enrichmentStatus = data.configured
      ? "Financial data enrichment is online. Holdings will auto-classify using market cap from Financial Modeling Prep."
      : "Local API server is online, but FMP_API_KEY is missing. Set it before starting the server to auto-classify holdings.";
  } catch (_error) {
    state.enrichmentStatus =
      "Financial data enrichment is offline. Start the app with the local Node server and an FMP_API_KEY to auto-classify holdings by market cap.";
  }
  renderApiStatus();
}

async function enrichHoldingsFromApi() {
  if (!state.holdings.length) {
    return;
  }

  try {
    const symbols = state.holdings.map((holding) => holding.ticker).join(",");
    const response = await fetch(`/api/enrich?symbols=${encodeURIComponent(symbols)}`);

    if (response.status === 503) {
      state.enrichmentStatus =
        "Local API server is online, but FMP_API_KEY is missing. Set it before starting the server to auto-classify holdings.";
      render();
      return;
    }

    if (!response.ok) {
      throw new Error("Unable to enrich holdings");
    }

    const data = await response.json();
    const byTicker = new Map(
      (data.holdings || []).map((holding) => [
        holding.symbol,
        {
          marketCap: holding.marketCap,
          price: holding.price,
          companyName: holding.companyName,
          bucket: classifyBucketFromMarketCap(holding.marketCap),
        },
      ])
    );

    state.holdings = enrichHoldings(
      state.holdings.map((holding) => {
        const enrichment = byTicker.get(holding.ticker);
        if (!enrichment) {
          return holding;
        }

        const currentPrice = Number.isFinite(enrichment.price)
          ? enrichment.price
          : holding.currentPrice;
        const marketValue =
          holding.shares && Number.isFinite(currentPrice)
            ? holding.shares * currentPrice
            : holding.marketValue;
        const costBasis =
          holding.shares && holding.avgPrice ? holding.shares * holding.avgPrice : holding.costBasis;
        const profitLoss =
          Number.isFinite(marketValue) && Number.isFinite(costBasis)
            ? marketValue - costBasis
            : holding.profitLoss;

        return {
          ...holding,
          name: enrichment.companyName || holding.name,
          marketCap: Number.isFinite(enrichment.marketCap)
            ? enrichment.marketCap
            : holding.marketCap,
          currentPrice,
          marketValue,
          profitLoss,
          bucket: enrichment.bucket || holding.bucket,
        };
      })
    );

    state.enrichmentStatus =
      "Financial data enrichment is online. Holdings are auto-classified by market cap and live P/L is calculated from API price versus document average cost.";
    render();
  } catch (_error) {
    state.enrichmentStatus =
      "Automatic enrichment failed for this session. Imported holdings are still loaded, but market-cap classification is unavailable right now.";
    render();
  }
}

function classifyBucketFromMarketCap(marketCap) {
  if (!Number.isFinite(marketCap)) {
    return "";
  }
  if (marketCap >= 10000000000) {
    return "large";
  }
  if (marketCap >= 2000000000) {
    return "mid";
  }
  return "speculative";
}
