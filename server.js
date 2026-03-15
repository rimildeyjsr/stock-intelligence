const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const HOST = "127.0.0.1";
const PORT = Number.parseInt(process.env.PORT || "4173", 10);
const ROOT = __dirname;

loadEnvFile(path.join(ROOT, ".env"));

const FMP_API_KEY = process.env.FMP_API_KEY || "";

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (url.pathname === "/api/health") {
    return sendJson(res, 200, { configured: Boolean(FMP_API_KEY) });
  }

  if (url.pathname === "/api/enrich") {
    return handleEnrich(url, res);
  }

  return serveStatic(url.pathname, res);
});

server.listen(PORT, HOST, () => {
  console.log(`Stock Intelligence running at http://${HOST}:${PORT}`);
});

async function handleEnrich(url, res) {
  if (!FMP_API_KEY) {
    return sendJson(res, 503, {
      error: "FMP_API_KEY is not configured on the server.",
    });
  }

  const symbols = sanitizeSymbols(url.searchParams.get("symbols") || "");
  if (!symbols.length) {
    return sendJson(res, 400, { error: "No symbols supplied." });
  }

  try {
    const marketCaps = await fetchFmpJson(
      `/stable/market-capitalization-batch?symbols=${encodeURIComponent(symbols.join(","))}`
    );
    const profiles = await fetchProfilesIndividually(symbols);
    const quotes = await fetchQuotesIndividually(symbols);

    const marketCapBySymbol = new Map(
      normalizeArray(marketCaps).map((entry) => [
        String(entry.symbol || "").toUpperCase(),
        firstFiniteNumber(
          entry.marketCap,
          entry.marketCapitalization,
          entry.mktCap
        ),
      ])
    );

    const quoteBySymbol = new Map(
      normalizeArray(quotes).map((quote) => [
        String(quote.symbol || "").toUpperCase(),
        firstFiniteNumber(quote.price),
      ])
    );

    const profileBySymbol = new Map(
      normalizeArray(profiles).map((profile) => [
        String(profile.symbol || "").toUpperCase(),
        profile,
      ])
    );

    const holdings = symbols.map((symbol) => {
      const profile = profileBySymbol.get(symbol) || {};
      return {
        symbol,
        companyName: profile.companyName || profile.name || "",
        marketCap: marketCapBySymbol.get(symbol) ?? firstFiniteNumber(profile.marketCap, profile.marketCapitalization, profile.mktCap),
        price: quoteBySymbol.get(symbol) ?? firstFiniteNumber(profile.price),
      };
    });

    return sendJson(res, 200, { holdings });
  } catch (error) {
    return sendJson(res, 502, {
      error: error instanceof Error ? error.message : "FMP request failed.",
    });
  }
}

function sanitizeSymbols(raw) {
  return raw
    .split(",")
    .map((symbol) => symbol.trim().toUpperCase())
    .filter((symbol) => /^[A-Z.\-]{1,10}$/.test(symbol));
}

function fetchFmpJson(endpointPath) {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        hostname: "financialmodelingprep.com",
        path: `${endpointPath}${endpointPath.includes("?") ? "&" : "?"}apikey=${encodeURIComponent(FMP_API_KEY)}`,
        method: "GET",
        headers: {
          Accept: "application/json",
        },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => {
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            return reject(
              new Error(`FMP returned HTTP ${response.statusCode || 500}`)
            );
          }

          try {
            resolve(JSON.parse(body));
          } catch (_error) {
            reject(new Error("FMP returned invalid JSON."));
          }
        });
      }
    );

    request.on("error", reject);
    request.end();
  });
}

async function fetchOptionalFmpJson(endpointPath) {
  try {
    return await fetchFmpJson(endpointPath);
  } catch (_error) {
    return [];
  }
}

async function fetchProfilesIndividually(symbols) {
  const results = [];

  for (const symbol of symbols) {
    try {
      const profile = await fetchFmpJson(
        `/stable/profile?symbol=${encodeURIComponent(symbol)}`
      );
      results.push(...normalizeArray(profile));
    } catch (_error) {
      results.push({ symbol });
    }
  }

  return results;
}

async function fetchQuotesIndividually(symbols) {
  const results = [];

  for (const symbol of symbols) {
    try {
      const quote = await fetchQuoteForSymbol(symbol);
      results.push(quote);
    } catch (_error) {
      results.push({ symbol });
    }
  }

  return results;
}

async function fetchQuoteForSymbol(symbol) {
  const shortQuote = await fetchOptionalFmpJson(
    `/stable/quote-short?symbol=${encodeURIComponent(symbol)}`
  );
  const normalizedShortQuote = normalizeArray(shortQuote)[0];
  const shortPrice = firstFiniteNumber(normalizedShortQuote?.price);

  if (Number.isFinite(shortPrice)) {
    return {
      symbol,
      price: shortPrice,
    };
  }

  const fullQuote = await fetchOptionalFmpJson(
    `/stable/quote?symbol=${encodeURIComponent(symbol)}`
  );
  const normalizedFullQuote = normalizeArray(fullQuote)[0];
  const fullPrice = firstFiniteNumber(
    normalizedFullQuote?.price,
    normalizedFullQuote?.previousClose,
    normalizedFullQuote?.dayLow
  );

  return {
    symbol,
    price: fullPrice,
  };
}

function serveStatic(requestPath, res) {
  const filePath =
    requestPath === "/" ? path.join(ROOT, "index.html") : path.join(ROOT, requestPath);
  const normalized = path.normalize(filePath);

  if (!normalized.startsWith(ROOT)) {
    return sendText(res, 403, "Forbidden");
  }

  fs.readFile(normalized, (error, data) => {
    if (error) {
      return sendText(res, 404, "Not found");
    }

    const ext = path.extname(normalized);
    res.writeHead(200, {
      "Content-Type": contentTypes[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function toNumber(value) {
  return Number.isFinite(value) ? value : Number.parseFloat(String(value));
}

function normalizeArray(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (value && typeof value === "object") {
    return [value];
  }
  return [];
}

function firstFiniteNumber(...values) {
  for (const value of values) {
    const parsed = toNumber(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  content.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      return;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim();
    const value = rawValue.replace(/^['"]|['"]$/g, "");

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  });
}
