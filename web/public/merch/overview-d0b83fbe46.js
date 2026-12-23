(() => {
  // web/src/utils/stockReporting.js
  var moneyGrouping = new Intl.NumberFormat("en-IN").formatToParts(123456789);
  var integerGroups = moneyGrouping.filter((part) => part.type === "integer").map((part) => part.value.length);
  var moneyGroupSeparator = moneyGrouping.find((part) => part.type === "group")?.value || ",";
  var integerDigits = (value) => value.replace(/^0+(?=\d)/, "");
  var compareDigits = (left, right) => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
  var addDigits = (left, right) => {
    let i = left.length - 1, j = right.length - 1, carry = 0, result = "";
    while (i >= 0 || j >= 0 || carry) {
      const digit = (i >= 0 ? Number(left[i--]) : 0) + (j >= 0 ? Number(right[j--]) : 0) + carry;
      result = String(digit % 10) + result;
      carry = Math.floor(digit / 10);
    }
    return result;
  };
  var subtractDigits = (left, right) => {
    let i = left.length - 1, j = right.length - 1, borrow = 0, result = "";
    while (i >= 0) {
      let digit = Number(left[i--]) - (j >= 0 ? Number(right[j--]) : 0) - borrow;
      borrow = digit < 0 ? 1 : 0;
      if (borrow) digit += 10;
      result = String(digit) + result;
    }
    return integerDigits(result);
  };
  var stockDecimalSum = (values) => {
    if (!Array.isArray(values) || values.length === 0) return null;
    const parts = values.map((value) => {
      if (!["number", "string"].includes(typeof value)) return null;
      if (typeof value === "number" && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) return null;
      const text = String(value).trim();
      if (!/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(text)) return null;
      const negative2 = text.startsWith("-");
      const [whole, fraction = ""] = text.replace(/^[+-]/, "").split(".");
      return { negative: negative2, whole, fraction };
    });
    if (parts.some((part) => part === null)) return null;
    const scale = Math.max(...parts.map((part) => part.fraction.length));
    let magnitude = "0", negative = false;
    for (const part of parts) {
      const digits = integerDigits(part.whole + part.fraction.padEnd(scale, "0"));
      if (negative === part.negative) magnitude = addDigits(magnitude, digits);
      else {
        const comparison = compareDigits(magnitude, digits);
        if (comparison >= 0) magnitude = subtractDigits(magnitude, digits);
        else {
          magnitude = subtractDigits(digits, magnitude);
          negative = part.negative;
        }
      }
      if (magnitude === "0") negative = false;
    }
    const absolute = magnitude.padStart(scale + 1, "0");
    return (negative ? "-" : "") + (scale ? absolute.slice(0, -scale) + "." + absolute.slice(-scale) : absolute);
  };

  // web/src/pages/stock/categoryNormModel.js
  var normDecimal = (value) => stockDecimalSum([value]);
  var normDifference = (actual, norm) => {
    const right = normDecimal(norm);
    return right === null ? null : stockDecimalSum([actual, right.startsWith("-") ? right.slice(1) : `-${right}`]);
  };
  var stateAt = (grid, product, branch) => grid.actualStates?.[product]?.[branch];
  var isWarehouse = (branch) => branch?.sells === false;
  var notTrading = (grid, branch) => ["not_trading", "not_open"].includes(grid.coverage?.branches?.find((row) => String(row.branchId) === String(branch.id))?.state);
  var branchEligible = (grid, branch) => !isWarehouse(branch) && !notTrading(grid, branch);
  var sumKnown = (values) => {
    const known = values.filter((value) => normDecimal(value) !== null);
    return known.length === 0 ? null : stockDecimalSum(known);
  };
  var sumMetric = (grid, cells) => Object.fromEntries(["qty", "netWeight", "carat"].map((field) => [
    field,
    sumKnown(cells.map(([p, b]) => grid.sales?.[p.id]?.[b.id]?.[field] ?? null))
  ]));
  var cellDifference = (grid, productId, branchId) => {
    const branch = (grid?.branches || []).find((row) => String(row.id) === String(branchId));
    if (!branch || isWarehouse(branch) || notTrading(grid, branch) || stateAt(grid, productId, branchId)?.complete !== true) return null;
    return normDifference(grid.actuals?.[productId]?.[branchId] ?? null, grid.autoNorms?.[productId]?.[branchId] ?? null);
  };
  var SHOWN_3 = new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 3 });
  var normSlabs = (grid, productId, branchId) => grid?.autoNormSlabs?.[productId]?.[branchId] ?? null;
  var isPartialNorm = (slabs, autoNorm) => normDecimal(autoNorm ?? null) !== null && Number.isInteger(slabs?.counted) && Number.isInteger(slabs?.total) && slabs.counted < slabs.total;
  var partialAt = (grid, p, b) => isPartialNorm(normSlabs(grid, p.id, b.id), grid.autoNorms?.[p.id]?.[b.id] ?? null);
  function categoryNormTotals(grid, products) {
    const branches = grid?.branches || [];
    const eligible = branches.filter((branch) => branchEligible(grid, branch));
    const aggregate = (cells) => {
      const differences = cells.map(([p, b]) => cellDifference(grid, p.id, b.id));
      const compared = cells.filter((_, index) => normDecimal(differences[index]) !== null);
      const tradingCells = cells.filter(([, b]) => branchEligible(grid, b));
      const basis = compared.length ? compared : tradingCells.length ? tradingCells : cells;
      const norm = sumKnown(basis.map(([p, b]) => grid.autoNorms?.[p.id]?.[b.id] ?? null));
      const actual = sumKnown(basis.map(([p, b]) => grid.actuals?.[p.id]?.[b.id] ?? null));
      return {
        norm,
        actual,
        difference: compared.length ? normDifference(actual, norm) : null,
        compared: compared.length,
        cells: cells.length,
        partialNorms: cells.filter(([p, b]) => partialAt(grid, p, b)).length,
        complete: tradingCells.length > 0 && tradingCells.every(([p, b]) => stateAt(grid, p.id, b.id)?.complete === true),
        sales: sumMetric(grid, cells)
      };
    };
    const byProduct = Object.fromEntries(products.map((p) => [p.id, aggregate(branches.map((b) => [p, b]))]));
    const byBranch = Object.fromEntries(branches.map((b) => [
      b.id,
      { ...aggregate(products.map((p) => [p, b])), ...isWarehouse(b) ? { warehouse: true } : {} }
    ]));
    return { byProduct, byBranch, grand: aggregate(products.flatMap((p) => branches.map((b) => [p, b]))), eligibleBranches: eligible.length };
  }
  function decodeCategoryNormGrid(raw, { main, date, normType }) {
    const fail = () => {
      throw new Error("The category matrix response is incomplete. Reload to check its source.");
    };
    if (!raw || !Array.isArray(raw.products) || !Array.isArray(raw.branches) || raw.meta?.main_category !== main || raw.meta?.snapshotDate !== date || raw.meta?.norm_type !== normType || raw.meta?.unit !== (main === "diamond-jewellery" ? "ct" : "g") || !Array.isArray(raw.coverage?.branches) || typeof raw.sourceVersion !== "string" || !raw.sourceVersion) return fail();
    if (raw.branches.some((row) => typeof row?.sells !== "boolean")) return fail();
    for (const rows of [raw.products, raw.branches]) {
      if (rows.some((row) => !row || !["string", "number"].includes(typeof row.id) || !String(row.id) || typeof row.name !== "string") || new Set(rows.map((row) => String(row.id))).size !== rows.length) return fail();
    }
    if (raw.products.some((row) => typeof row.configured !== "boolean" || typeof row.is_hidden !== "boolean")) return fail();
    for (const name of ["actuals", "actualStates", "autoNorms", "autoNormSlabs", "sales"]) if (!raw[name] || typeof raw[name] !== "object" || Array.isArray(raw[name])) return fail();
    for (const p of raw.products) for (const b of raw.branches) {
      const source = stateAt(raw, p.id, b.id);
      if (!source || typeof source.state !== "string" || typeof source.complete !== "boolean") return fail();
      for (const name of ["actuals", "autoNorms"]) {
        const value = raw[name]?.[p.id]?.[b.id];
        if (value !== null && normDecimal(value) === null) return fail();
      }
      const slabs = raw.autoNormSlabs?.[p.id]?.[b.id], norm = raw.autoNorms[p.id][b.id];
      if (slabs === void 0) return fail();
      if (slabs === null) {
        if (norm !== null) return fail();
        continue;
      }
      if (typeof slabs !== "object" || Array.isArray(slabs) || !Number.isInteger(slabs.counted) || !Number.isInteger(slabs.total) || slabs.counted < 0 || slabs.total < 1 || slabs.counted > slabs.total || slabs.counted === 0 !== (norm === null)) return fail();
    }
    return raw;
  }

  // tools/merch-norms/overview.js
  var API = "/api/stock/merch";
  var MAINS = [
    { id: "diamond-jewellery", title: "Diamond", unit: "ct", field: "carat", digits: 3 },
    { id: "gold-plain", title: "Gold Plain", unit: "g", field: "nw", digits: 3 },
    { id: "pjws", title: "PJWS", unit: "g", field: "nw", digits: 3 }
  ];
  var VALUE_MAINS = [
    { id: "gold-plain", title: "Gold Plain" },
    { id: "pjws", title: "PJWS" },
    { id: "diamond-jewellery", title: "Diamond" },
    { id: "others", title: "Others (coins)" }
  ];
  var el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  var num = (v, digits) => v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  var pcs = (v) => Number(v || 0).toLocaleString("en-IN");
  var rupees = (v) => "₹ " + Math.round(v || 0).toLocaleString("en-IN");
  var short = (v) => v >= 1e7 ? "₹ " + (v / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 2 }) + " Cr" : v >= 1e5 ? "₹ " + (v / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 2 }) + " L" : rupees(v);
  var signed = (v, digits) => v == null ? "—" : (v > 0 ? "+" : "") + num(v, digits);
  var read = async (url, init = {}, attempt = 1) => {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 3e4);
    try {
      const r = await window.fetch(url, { ...init, signal: ac.signal, cache: "no-store" });
      const text = await r.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
      }
      if (!r.ok) throw new Error(body && (body.error && body.error.message || body.message) || `Error ${r.status}`);
      return body;
    } catch (e) {
      if (e.name === "AbortError" && attempt < 3) return read(url, init, attempt + 1);
      throw e.name === "AbortError" ? new Error("The server did not answer. Reload to try again.") : e;
    } finally {
      clearTimeout(t);
    }
  };
  var stockLoad = null;
  var dayLoad = null;
  var stockDay = () => dayLoad ?? (dayLoad = (async () => {
    const q = new URLSearchParams(location.search).get("date");
    if (q) return q;
    const d = await read(API + "/dates");
    return d && d.last || null;
  })().catch(() => null));
  var loadStock = () => stockLoad ?? (stockLoad = read(API + "/overview").then(parseOverview).catch((e) => {
    stockLoad = null;
    throw e;
  }));
  var compareLoads = /* @__PURE__ */ new Map();
  var loadCompare = (date) => {
    if (!compareLoads.has(date)) compareLoads.set(date, read(API + "/overview?date=" + encodeURIComponent(date)).then(parseOverview).catch((e) => {
      compareLoads.delete(date);
      throw e;
    }));
    return compareLoads.get(date);
  };
  function parseOverview(o) {
    var _a, _b;
    const stock = {}, branches = /* @__PURE__ */ new Set();
    for (const [main, branch, n, nw, carat, value] of o.rows) {
      branches.add(branch);
      (stock[main] ?? (stock[main] = {}))[branch] = { pcs: n, nw, carat, value };
    }
    const diamond = o.diamond ? { codes: o.diamond.codes || {}, stock: {} } : null;
    if (diamond) for (const [branch, code, n, ct] of o.diamond.rows) ((_a = diamond.stock)[code] ?? (_a[code] = {}))[branch] = { pcs: n, ct };
    const products = {};
    if (o.products) for (const [main, code, branch, n, nw, ct] of o.products.rows) ((_b = products[main] ?? (products[main] = {}))[code] ?? (_b[code] = {}))[branch] = { pcs: n, nw, ct };
    return {
      stockDate: o.stockDate,
      stock,
      branches: [...branches],
      diamond,
      pending: o.pending || null,
      normBase: o.normBase || null,
      products: o.products ? products : null,
      productNames: o.products && o.products.names || {}
    };
  }
  var normLoads = /* @__PURE__ */ new Map();
  var withBase = (norms, normBase) => {
    const from = normBase && normBase.from || "MMK", skip = new Set(normBase && normBase.skip || []);
    const out = {};
    for (const [main, n] of Object.entries(norms || {})) {
      if (!n || !n.byCode) {
        out[main] = n;
        continue;
      }
      const base = n.byCode[from], byCode = { ...n.byCode };
      if (base && base.norm > 0) {
        for (const [code, x] of Object.entries(byCode)) if (code !== from && !skip.has(code) && !x.warehouse && !(x.norm > 0)) byCode[code] = { ...base, from };
      }
      out[main] = { ...n, byCode };
    }
    return out;
  };
  var NORM_KEEP_MS = 10 * 6e4;
  var normRaw = async (main, date) => {
    const key = `merch.catNorms.${main}.${date}`;
    try {
      const hit = JSON.parse(sessionStorage.getItem(key) || "null");
      if (hit && Date.now() - hit.at < NORM_KEEP_MS) return hit.raw;
    } catch {
    }
    const token = localStorage.getItem("sunaar.token");
    const raw = await read(`/api/org/cat-norms/${main}?date=${encodeURIComponent(date)}&norm_type=product`, { headers: { Authorization: "Bearer " + token } });
    try {
      sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), raw }));
    } catch {
    }
    return raw;
  };
  var loadNorms = (date) => {
    if (!normLoads.has(date)) normLoads.set(date, readNorms(date));
    return normLoads.get(date);
  };
  var readNorms = (date) => Promise.all(MAINS.map(async (m) => {
    try {
      const raw = await normRaw(m.id, date);
      const grid = decodeCategoryNormGrid(raw, { main: m.id, date, normType: "product" });
      const totals = categoryNormTotals(grid, grid.products.filter((p) => !p.is_hidden));
      const byCode = {}, order = [];
      for (const b of grid.branches) {
        const code = String(b.code || b.name || b.id).trim().toUpperCase(), t = totals.byBranch[b.id];
        order.push(code);
        const norm = isWarehouse(b) || !t ? null : normDecimal(t.norm);
        byCode[code] = { norm: norm == null ? null : Number(norm), partial: !!(t && t.partialNorms), warehouse: isWarehouse(b) };
      }
      return [m.id, { order, byCode, grid }];
    } catch (e) {
      return [m.id, { error: e.message }];
    }
  })).then(Object.fromEntries);
  var branchOrder = (stockBranches, norms) => {
    const out = [];
    for (const m of MAINS) for (const c of norms && norms[m.id] && norms[m.id].order || []) if (!out.includes(c)) out.push(c);
    const rest = stockBranches.filter((c) => !out.includes(c)).sort();
    return out.filter((c) => stockBranches.includes(c)).concat(rest);
  };
  var dlPair = (name, rows, opts) => window.MerchDL ? window.MerchDL.pair(name, rows, opts) : el("span");
  var head = (mount, title, note, csv) => {
    const top = el("div", "mo-top");
    const h = el("div", "mo-head-row");
    h.append(el("h1", null, title));
    if (csv) h.append(dlPair(csv.name, csv.rows));
    top.append(h);
    if (note) top.append(el("p", "mo-note", note));
    mount.append(top);
  };
  var card = (label, main, sub, tone) => {
    const c = el("div", "mo-card" + (tone ? " " + tone : ""));
    c.append(el("div", "mo-card-label", label), el("div", "mo-card-main", main));
    for (const line of [].concat(sub || [])) c.append(el("div", "mo-card-sub", line));
    return c;
  };
  var nadTone = (d) => "mo-nad " + (d == null ? "nad-unset" : d < 0 ? "nad-below" : d > 0 ? "nad-above" : "nad-equal");
  var cardTone = (d) => d == null ? "" : d < 0 ? "is-short" : d > 0 ? "is-extra" : "is-equal";
  var nadSigned = (v, digits) => v == null ? "—" : v > 0 ? "+" + num(v, digits) : v < 0 ? "−" + num(-v, digits) : "0";
  var METAL = { "gold-plain": "#c4912a", pjws: "#1fae8a", "diamond-jewellery": "#5b8ff0", others: "#ec6f6f" };
  var svgless = (tag, cls, attrs) => {
    const e = el(tag, cls);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    return e;
  };
  var tray = (title, legend, note, body) => {
    const s = el("section", "ov-tray");
    const h = el("div", "ov-tray-head"), p = el("p");
    h.append(el("h2", null, title));
    for (const [label, color, cls] of legend) {
      const k = el("i", "ov-key" + (cls ? " " + cls : ""));
      if (color) k.style.background = color;
      const one = el("span", "ov-leg");
      one.append(k, document.createTextNode(label));
      p.append(one);
    }
    if (note) p.append(el("span", "ov-tray-note", note));
    h.append(p);
    const sc = el("div", "ov-scroll");
    sc.append(body);
    s.append(h, sc);
    return s;
  };
  var linkRows = (stage, table) => {
    const pick = (code) => {
      const on = stage.dataset.on === code ? "" : code;
      stage.dataset.on = on;
      for (const b of stage.querySelectorAll("[data-code]")) {
        b.classList.toggle("is-on", b.dataset.code === on);
        b.setAttribute("aria-pressed", String(b.dataset.code === on));
      }
      for (const r of table.querySelectorAll("tr[data-code]")) r.classList.toggle("is-on", r.dataset.code === on);
      const row = on && table.querySelector(`tr[data-code="${CSS.escape(on)}"]`);
      if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    for (const b of stage.querySelectorAll("button[data-code]")) b.addEventListener("click", () => pick(b.dataset.code));
    for (const r of table.querySelectorAll("tr[data-code]")) r.addEventListener("click", () => pick(r.dataset.code));
  };
  var firstTray = { overview: true, value: true };
  function renderOverview(mount, { stockDate, stock, branches }, norms) {
    const csv = [];
    head(
      mount,
      "Stock overview",
      `Stock of ${stockDate}. Norm = ERP Weight / Carat Norm (Σ norm pcs × slab average weight), as on that page's TOTAL row. Difference = actual − norm, only where a showroom has a norm.`,
      { name: `stock-overview-${stockDate}`, rows: () => csv }
    );
    const order = branchOrder(branches, norms);
    const cell = (main, code) => stock[main] && stock[main][code] || { pcs: 0, nw: 0, carat: 0, value: 0 };
    const all = { pcs: 0, nw: 0 };
    for (const main of Object.keys(stock)) for (const code of order) {
      all.pcs += cell(main, code).pcs;
      all.nw += cell(main, code).nw;
    }
    const sums = Object.fromEntries(MAINS.map((m) => {
      let have = 0, norm = 0, diff = 0, withNorm = 0, partial = 0;
      const n = norms[m.id] || {};
      for (const code of order) {
        const v = cell(m.id, code)[m.field], x = n.byCode && n.byCode[code];
        have += v;
        if (x && x.norm != null) {
          norm += x.norm;
          diff += v - x.norm;
          withNorm += 1;
          if (x.partial) partial += 1;
        }
      }
      return [m.id, { have, norm: withNorm ? norm : null, diff: withNorm ? diff : null, partial, error: n.error }];
    }));
    const cards = el("div", "mo-cards");
    cards.append(card("Total stock", pcs(all.pcs) + " pcs", num(all.nw, 3) + " g net"));
    for (const m of MAINS) {
      const s = sums[m.id], p = order.reduce((a, c) => a + cell(m.id, c).pcs, 0);
      cards.append(card(
        m.title + (m.unit === "ct" ? " (ct)" : " (net g)"),
        num(s.have, m.digits) + " " + m.unit,
        s.error ? ["Norm could not load: " + s.error, pcs(p) + " pcs"] : [`Norm ${num(s.norm, m.digits)} ${m.unit}`, `Difference ${nadSigned(s.diff, m.digits)} ${m.unit}`, pcs(p) + " pcs"],
        cardTone(s.diff)
      ));
    }
    mount.append(cards);
    const CAP = 1.6, H = 150, stage = el("div", "ov-shelf" + (firstTray.overview ? " is-first" : ""));
    firstTray.overview = false;
    let i = 0;
    for (const code of order) {
      const xs = MAINS.map((m) => {
        const x = norms[m.id] && norms[m.id].byCode && norms[m.id].byCode[code];
        return { m, have: cell(m.id, code)[m.field], norm: x && x.norm != null && x.norm > 0 ? x.norm : null };
      });
      if (!xs.some((x) => x.norm)) continue;
      const b = svgless("button", "ov-shop", {
        type: "button",
        "data-code": code,
        "aria-pressed": "false",
        title: code + ": " + xs.map((x) => `${x.m.title} ${num(x.have, 3)} of ${x.norm ? num(x.norm, 3) : "no norm"} ${x.m.unit}`).join(" · ") + ". Click to find its row."
      });
      const trio = el("span", "ov-trio");
      for (const x of xs) {
        const r = x.norm ? x.have / x.norm : null, col = el("span", "ov-b");
        const pct = el("small", "ov-pct" + (r == null ? "" : " " + cardTone(x.have - x.norm)), r == null ? "—" : Math.round(r * 100) + "%");
        const bar = el("span", "ov-bar" + (r == null ? " is-none" : ""));
        bar.style.cssText = `--h:${r == null ? 4 : Math.max(4, Math.round(H * Math.min(r, CAP) / CAP))}px;--c:${METAL[x.m.id]};--i:${i++}`;
        col.append(pct, bar);
        trio.append(col);
      }
      const line = el("i", "ov-normline");
      line.style.bottom = Math.round(H / CAP) + "px";
      trio.append(line);
      const name = el("span", "ov-code");
      name.append(el("b", null, code));
      b.append(trio, name);
      stage.append(b);
    }
    const trayBox = tray(
      "How full each showroom is",
      [["Diamond (ct)", METAL["diamond-jewellery"]], ["Gold Plain (net g)", METAL["gold-plain"]], ["PJWS (net g)", METAL.pjws], ["Norm", null, "ov-key-line"]],
      "Bar = stock as % of the showroom's own norm (top at 160%). A green number is below its norm, a red one above it. Click a showroom to find its row.",
      stage
    );
    mount.append(trayBox);
    const wrap = el("div", "mo-table-wrap"), t = el("table", "mo-table");
    const h1 = el("tr"), h2 = el("tr");
    const th0 = el("th", "mo-sticky", "Showroom");
    th0.rowSpan = 2;
    h1.append(th0);
    for (const m of MAINS) {
      const th = el("th", "mo-group", `${m.title} (${m.unit})`);
      th.colSpan = 3;
      h1.append(th);
      h2.append(el("th", "mo-nad-norm", "Norm"), el("th", null, "Actual"), el("th", null, "Difference"));
    }
    const thp = el("th", null, "Total pcs");
    thp.rowSpan = 2;
    h1.append(thp);
    const thead = el("thead");
    thead.append(h1, h2);
    t.append(thead);
    const body = el("tbody");
    csv.push(["Showroom", ...MAINS.flatMap((m) => [`${m.title} norm (${m.unit})`, `${m.title} actual (${m.unit})`, `${m.title} difference (${m.unit})`]), "Total pcs"]);
    for (const code of order) {
      const tr = el("tr"), line = [code];
      tr.dataset.code = code;
      tr.append(el("th", "mo-sticky", code));
      let n = 0;
      for (const m of MAINS) {
        const v = cell(m.id, code)[m.field], x = norms[m.id] && norms[m.id].byCode && norms[m.id].byCode[code];
        const normText = !x ? "—" : x.warehouse ? "Warehouse" : x.norm == null ? "Not set" : num(x.norm, m.digits) + (x.partial ? " *" : "") + (x.from ? ` (as ${x.from})` : "");
        const d = x && x.norm != null ? v - x.norm : null;
        const nc = el("td", "mo-nad-norm" + (x && x.norm == null ? " mo-muted" : ""), normText);
        if (x && x.partial) nc.title = "Some slabs of this norm have no pcs or average weight, so the norm is less than it should be.";
        if (x && x.from) nc.title = `${code} has no ${m.title} norm of its own in the ERP yet, so ${x.from}'s norm is used.`;
        tr.append(nc, el("td", null, num(v, m.digits)), el("td", nadTone(d), nadSigned(d, m.digits)));
        line.push(x && x.norm != null ? x.norm : x && x.warehouse ? "Warehouse" : "Not set", v, d == null ? "" : d);
      }
      for (const main of Object.keys(stock)) n += cell(main, code).pcs;
      tr.append(el("td", null, pcs(n)));
      csv.push([...line, n]);
      body.append(tr);
    }
    const tot = el("tr", "mo-total");
    tot.append(el("th", "mo-sticky", "Total"));
    for (const m of MAINS) {
      const s = sums[m.id];
      tot.append(
        el("td", "mo-nad-norm", s.norm == null ? "—" : num(s.norm, m.digits)),
        el("td", null, num(s.have, m.digits)),
        el("td", nadTone(s.diff), nadSigned(s.diff, m.digits))
      );
    }
    tot.append(el("td", null, pcs(all.pcs)));
    body.append(tot);
    csv.push(["Total", ...MAINS.flatMap((m) => [sums[m.id].norm ?? "", sums[m.id].have, sums[m.id].diff ?? ""]), all.pcs]);
    t.append(body);
    wrap.append(t);
    mount.append(wrap);
    linkRows(stage, t);
    if (MAINS.some((m) => sums[m.id].partial)) mount.append(el("p", "mo-note", "* Part norm: some slabs have no pcs or average weight, as the ERP norm page marks it."));
    const borrowed = order.flatMap((code) => MAINS.filter((m) => norms[m.id] && norms[m.id].byCode && norms[m.id].byCode[code] && norms[m.id].byCode[code].from).map((m) => [code, m.title]));
    if (borrowed.length) {
      const by = {};
      for (const [code, title] of borrowed) (by[code] ?? (by[code] = [])).push(title);
      const from = norms[MAINS.find((m) => norms[m.id] && norms[m.id].byCode && norms[m.id].byCode[borrowed[0][0]] && norms[m.id].byCode[borrowed[0][0]].from).id].byCode[borrowed[0][0]].from;
      mount.append(el("p", "mo-note", `"(as ${from})": ` + Object.entries(by).map(([c, ts]) => `${c} has no ERP norm of its own for ${ts.join(", ")}`).join("; ") + `, so ${from}'s norm is used until one is set on the ERP Weight / Carat Norm page.`));
    }
    mount.append(el("p", "mo-note", "Stock: every tag of the day's stock, all products (coded or not). Diamond stock includes studded and loose solitaires. Others (gold coins) are in the total only."));
  }
  var MAIN_TITLE = { "gold-plain": "Gold Plain", pjws: "PJWS", "diamond-jewellery": "Diamond" };
  var CH = { back: "7", own: "", shop: "all", main: "gold-plain" };
  var CH_BACKS = [["1", "Yesterday"], ["7", "7 days ago"], ["30", "30 days ago"]];
  var dayMinus = (d, n) => new Date(Date.parse(d + "T00:00:00Z") - n * 864e5).toISOString().slice(0, 10);
  var UP = "#e9c66f";
  var DOWN = "#ec6f7f";
  function renderChanges(mount, data) {
    if (!data.products) return;
    const box = el("section", "mo-ch");
    mount.append(box);
    const draw = () => {
      const then = CH.back === "own" ? CH.own : dayMinus(data.stockDate, Number(CH.back));
      box.replaceChildren();
      const title = el("div", "mo-head-row");
      title.append(el("h2", null, "What went up, what went down"));
      box.append(title);
      const chips = (label, list, on, pick) => {
        const row = el("div", "mo-chips");
        row.append(el("span", "mo-chips-label", label));
        for (const [k, text] of list) {
          const b = el("button", "mo-chip" + (k === on ? " is-on" : ""), text);
          b.type = "button";
          b.setAttribute("aria-pressed", String(k === on));
          b.addEventListener("click", () => {
            pick(k);
            draw();
          });
          row.append(b);
        }
        return row;
      };
      const cmpRow = chips("Compare with", CH_BACKS, CH.back, (k) => {
        CH.back = k;
      });
      const own = el("label", "mo-day" + (CH.back === "own" ? " is-on" : ""));
      const input = el("input");
      input.type = "date";
      input.max = dayMinus(data.stockDate, 1);
      input.value = CH.back === "own" ? CH.own : "";
      input.setAttribute("aria-label", "Own date to compare with");
      input.addEventListener("change", () => {
        if (input.value) {
          CH.back = "own";
          CH.own = input.value;
          draw();
        }
      });
      own.append(el("span", null, "Own date"), input);
      cmpRow.append(own);
      box.append(cmpRow);
      if (CH.back === "own" && !CH.own) {
        box.append(el("p", "mo-note", "Pick a day to compare with."));
        return;
      }
      const wait = el("p", "mo-loading mo-ch-wait", `Reading the stock of ${then}…`);
      box.append(wait);
      loadCompare(then).then((old) => {
        if (!box.isConnected || wait.parentNode !== box) return;
        wait.remove();
        if (!Object.keys(old.stock).length) {
          box.append(el("p", "mo-note", `No stock snapshot on ${then}. Pick another day.`));
          return;
        }
        body(old, then);
      }).catch((e) => {
        wait.className = "mo-loading mo-error";
        wait.textContent = "Could not load " + then + ": " + e.message;
      });
    };
    const body = (old, then) => {
      const locs = [.../* @__PURE__ */ new Set([...data.branches, ...old.branches])].sort();
      box.append(chips2("Showroom", [["all", "All locations"], ...locs.map((c) => [c, c])], CH.shop, (k) => {
        CH.shop = k;
      }));
      const at = (src, main) => {
        let pcs2 = 0, w = 0;
        const m = MAINS.find((x) => x.id === main);
        for (const [b, x] of Object.entries(src.stock[main] || {})) if (CH.shop === "all" || b === CH.shop) {
          pcs2 += x.pcs;
          w += x[m.field];
        }
        return { pcs: pcs2, w };
      };
      const tiles = el("div", "mo-cards mo-ch-tiles");
      for (const m of MAINS) {
        const a = at(data, m.id), b = at(old, m.id), d = a.w - b.w, dp = a.pcs - b.pcs;
        const t = el("button", "mo-card mo-ch-tile" + (CH.main === m.id ? " is-on" : ""));
        t.type = "button";
        t.dataset.main = m.id;
        t.setAttribute("aria-pressed", String(CH.main === m.id));
        t.title = `Show ${m.title} products below`;
        t.addEventListener("click", () => {
          CH.main = m.id;
          draw2();
        });
        t.append(
          el("div", "mo-card-label", `${m.title} (${m.unit === "ct" ? "ct" : "net g"})`),
          el("div", "mo-card-main", num(a.w, m.digits) + " " + m.unit),
          arrow(d, m.digits, m.unit, b.w),
          el("div", "mo-card-sub", `Was ${num(b.w, m.digits)} ${m.unit} on ${then}`),
          el("div", "mo-card-sub", `${pcs(a.pcs)} pcs (${dp > 0 ? "+" : dp < 0 ? "−" : "±"}${pcs(Math.abs(dp))})`)
        );
        tiles.append(t);
      }
      box.append(tiles);
      const rest = el("div", "mo-ch-rest");
      box.append(rest);
      const draw2 = () => {
        for (const t of tiles.children) {
          const on = t.dataset.main === CH.main;
          t.classList.toggle("is-on", on);
          t.setAttribute("aria-pressed", String(on));
        }
        rest.replaceChildren(...products(old, then));
      };
      draw2();
    };
    const chips2 = (label, list, on, pick) => {
      const row = el("div", "mo-chips");
      row.append(el("span", "mo-chips-label", label));
      for (const [k, text] of list) {
        const b = el("button", "mo-chip" + (k === on ? " is-on" : ""), text);
        b.type = "button";
        b.setAttribute("aria-pressed", String(k === on));
        b.addEventListener("click", () => {
          pick(k);
          draw();
        });
        row.append(b);
      }
      return row;
    };
    const arrow = (d, digits, unit, was) => {
      const pct = was ? Math.abs(d) / was * 100 : null;
      const s = el("div", "mo-ch-delta " + (d > 0 ? "is-up" : d < 0 ? "is-down" : ""));
      s.textContent = (d > 0 ? "▲ +" : d < 0 ? "▼ −" : "± ") + num(Math.abs(d), digits) + " " + unit + (pct != null && d ? ` (${pct.toLocaleString("en-IN", { maximumFractionDigits: pct < 1 ? 2 : 1 })}%)` : "");
      return s;
    };
    const products = (old, then) => {
      const m = MAINS.find((x) => x.id === CH.main), f = m.unit === "ct" ? "ct" : "nw";
      const sum = (src, code) => {
        let pcs2 = 0, w = 0;
        for (const [b, x] of Object.entries(((src.products || {})[m.id] || {})[code] || {})) if (CH.shop === "all" || b === CH.shop) {
          pcs2 += x.pcs;
          w += x[f];
        }
        return { pcs: pcs2, w };
      };
      const codes = /* @__PURE__ */ new Set([...Object.keys((data.products || {})[m.id] || {}), ...Object.keys((old.products || {})[m.id] || {})]);
      const nameOf = (c) => !c ? "No code" : data.productNames[c] || old.productNames[c] || "Code " + c;
      const rows = [...codes].map((c) => {
        const a = sum(data, c), b = sum(old, c);
        return { code: c, name: nameOf(c), a, b, d: a.w - b.w, dp: a.pcs - b.pcs };
      }).filter((r) => r.a.pcs || r.b.pcs).sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || Math.abs(y.dp) - Math.abs(x.dp));
      const same = rows.filter((r) => r.code && r.a.pcs && r.b.pcs);
      const up = same.filter((r) => r.d > 0).slice(0, 8), down = same.filter((r) => r.d < 0).sort((x, y) => x.d - y.d).slice(0, 8);
      const big = Math.max(1e-9, ...up.map((r) => r.d), ...down.map((r) => -r.d));
      const where = CH.shop === "all" ? "all locations" : CH.shop;
      const list = (items, isUp) => {
        const col = el("div", "mv-col");
        col.append(el("h3", "mv-h", isUp ? "▲ Went up most" : "▼ Went down most"));
        if (!items.length) col.append(el("p", "mv-none", isUp ? "Nothing went up." : "Nothing went down."));
        items.forEach((r, i) => {
          const row = el("div", "mv-row");
          row.title = `${r.name}${r.code ? " (" + r.code + ")" : ""}: ${num(r.b.w, m.digits)} → ${num(r.a.w, m.digits)} ${m.unit}, ${pcs(r.b.pcs)} → ${pcs(r.a.pcs)} pcs`;
          const bar = el("span", "mv-bar");
          bar.style.cssText = `--w:${Math.max(3, Math.round(100 * Math.abs(r.d) / big))}%;--c:${isUp ? UP : DOWN};--i:${i}`;
          row.append(
            el("span", "mv-name", r.name),
            el("span", "mv-val", `${isUp ? "+" : "−"}${num(Math.abs(r.d), m.digits)} ${m.unit}`),
            el("span", "mv-track", null),
            el("span", "mv-sub", `${r.dp > 0 ? "+" : r.dp < 0 ? "−" : "±"}${pcs(Math.abs(r.dp))} pcs`)
          );
          row.querySelector(".mv-track").append(bar);
          col.append(row);
        });
        return col;
      };
      const oneDay = rows.filter((r) => !r.code || !r.a.pcs || !r.b.pcs);
      const oneW = oneDay.reduce((n, r) => n + Math.max(r.a.w, r.b.w), 0), allW = rows.reduce((n, r) => n + Math.max(r.a.w, r.b.w), 0);
      const warn = allW && oneW / allW > 0.03 ? el(
        "p",
        "mo-ch-warn",
        `Product codes changed between ${then} and ${data.stockDate} (JewelDB re-coding): ${num(oneW, m.digits)} ${m.unit} (${Math.round(oneW / allW * 100)}%) is under a code held on only one of the two days, or no code. So a product here can look up or down only because its tags got a new code. The collection totals above are right; for product rows pick a day after the re-coding.`
      ) : null;
      const stage = el("div", "mv-stage is-first");
      stage.append(list(up, true), list(down, false));
      const trayBox = tray(
        `${m.title}: ${then} → ${data.stockDate}`,
        [["Went up", UP], ["Went down", DOWN]],
        `By product, ${where}. Bar = change in ${m.unit === "ct" ? "carat" : "net g"}, against the biggest change. Only products with the same code on both days` + (rows.length > same.length ? ` (${rows.length - same.length} others are in the table, marked).` : "."),
        stage
      );
      trayBox.classList.add("mv-tray");
      const csvRows = [["Product", "Code", `Pcs ${then}`, `Pcs ${data.stockDate}`, "Pcs change", `${m.unit} ${then}`, `${m.unit} ${data.stockDate}`, `${m.unit} change`, "Change %"]];
      const wrap = el("div", "mo-table-wrap"), t = el("table", "mo-table mo-ch-table");
      const hr = el("tr");
      for (const h of ["Product", "Code", `Pcs ${then}`, `Pcs now`, "Change", `${m.unit} ${then}`, `${m.unit} now`, "Change", "%"]) hr.append(el("th", h === "Product" ? "mo-sticky" : null, h));
      const thead = el("thead");
      thead.append(hr);
      t.append(thead);
      const tb = el("tbody");
      const cls = (d) => "mo-diff " + (d > 0 ? "is-up" : d < 0 ? "is-down" : "");
      for (const r of rows) {
        const pc = r.b.w ? r.d / r.b.w * 100 : null;
        const tr = el("tr", !r.code || !r.a.pcs || !r.b.pcs ? "is-oneday" : null);
        if (tr.className) tr.title = !r.code ? "No code: not like for like" : !r.b.pcs ? `No stock under this code on ${then} (new code?)` : `No stock under this code now (old code?)`;
        tr.append(
          el("th", "mo-sticky", r.name + (!r.code ? "" : !r.b.pcs ? " · new code" : !r.a.pcs ? " · old code" : "")),
          el("td", "mo-muted", r.code || "—"),
          el("td", null, pcs(r.b.pcs)),
          el("td", null, pcs(r.a.pcs)),
          el("td", cls(r.dp), (r.dp > 0 ? "+" : r.dp < 0 ? "−" : "") + pcs(Math.abs(r.dp))),
          el("td", null, num(r.b.w, m.digits)),
          el("td", null, num(r.a.w, m.digits)),
          el("td", cls(r.d), signed(r.d, m.digits)),
          el("td", cls(r.d), pc == null ? r.a.w ? "new" : "—" : (pc > 0 ? "+" : "") + pc.toLocaleString("en-IN", { maximumFractionDigits: 1 }) + "%")
        );
        tb.append(tr);
        csvRows.push([r.name, r.code, r.b.pcs, r.a.pcs, r.dp, r.b.w, r.a.w, r.d, pc == null ? "" : Math.round(pc * 10) / 10]);
      }
      t.append(tb);
      wrap.append(t);
      const head2 = el("div", "mo-head-row mo-ch-head");
      head2.append(el("h3", null, `All ${m.title} products (${rows.length})`));
      head2.append(dlPair(`stock-change-${m.id}-${CH.shop}-${then}-to-${data.stockDate}`, csvRows));
      return [
        ...warn ? [warn] : [],
        trayBox,
        head2,
        wrap,
        el("p", "mo-note", `Every tag of each day's stock, coded or not. Product = the code after the last "-" of the tag's Product, named by the SP master. "No code" = tags whose product has no master code that day.`)
      ];
    };
    draw();
  }
  function renderPending(mount, { stockDate, pending }) {
    if (!pending) return;
    const names = pending.names.rows, stock = pending.stock.rows;
    const box = el("section", "mo-dm mo-pend");
    mount.append(box);
    const title = el("div", "mo-head-row");
    title.append(el("h2", null, `Pending: waiting for a code (${names.length + stock.length})`));
    const dl = dlPair(`pending-codes-${stockDate}`, () => [
      ["Waiting for", "Collection", "Norm type / code", "Name", "Why", "Pieces", "Locations", "Stock (g or ct)"],
      ...names.map(([m, type, name, why]) => ["Code in JewelDB master", MAIN_TITLE[m] || m, type === "mfg_type" ? "MFG type" : "Product", name, why, "", "", ""]),
      ...stock.map(([m, code, name, n, loc, w, why]) => ["Norm product in ERP", MAIN_TITLE[m] || m, code, name, why, n, loc, w])
    ]);
    title.append(dl);
    box.append(title, el("p", "mo-note", "Nothing here is joined by hand. When the code is updated it joins by itself on the next load, and the line leaves this list."));
    if (names.length) {
      box.append(el("h3", "mo-pend-h", "ERP norm names the JewelDB master does not have"));
      const wrap = el("div", "mo-table-wrap"), tb = el("table", "mo-table");
      const hr = el("tr");
      for (const h of ["Name", "Collection", "Norm type", "Why"]) hr.append(el("th", h === "Name" ? "mo-sticky" : null, h));
      const thead = el("thead");
      thead.append(hr);
      tb.append(thead);
      const body = el("tbody");
      for (const [m, type, name, why] of names) {
        const tr = el("tr");
        tr.append(el("th", "mo-sticky", name), el("td", null, MAIN_TITLE[m] || m), el("td", null, type === "mfg_type" ? "MFG type" : "Product"), el("td", "mo-muted", why));
        body.append(tr);
      }
      tb.append(body);
      wrap.append(tb);
      box.append(wrap);
      box.append(el("p", "mo-note", "Joins when the master lists this name with one code. Until then its stock is matched by name."));
    }
    if (stock.length) {
      box.append(el("h3", "mo-pend-h", "Coded stock with no ERP norm product"));
      const wrap = el("div", "mo-table-wrap"), tb = el("table", "mo-table");
      const hr = el("tr");
      for (const h of ["Product (master)", "Code", "Collection", "Pieces", "Stock", "Locations", "Why"]) hr.append(el("th", h === "Product (master)" ? "mo-sticky" : null, h));
      const thead = el("thead");
      thead.append(hr);
      tb.append(thead);
      const body = el("tbody");
      for (const [m, code, name, n, loc, w, why] of stock) {
        const tr = el("tr");
        tr.append(
          el("th", "mo-sticky", name || "—"),
          el("td", null, code),
          el("td", null, MAIN_TITLE[m] || m),
          el("td", null, pcs(n)),
          el("td", null, num(w, 3) + (m === "diamond-jewellery" ? " ct" : " g")),
          el("td", null, pcs(loc)),
          el("td", "mo-muted", why || "")
        );
        body.append(tr);
      }
      tb.append(body);
      wrap.append(tb);
      box.append(wrap);
      box.append(el("p", "mo-note", 'Joins when a norm product of that master name is made for the collection on Stock → Weight / Carat Norm, or, for "hidden in ERP", when that product is shown again there.'));
    }
  }
  var dmPick = "all";
  function renderDiamond(mount, { stockDate, diamond }, norms) {
    const n = norms && norms["diamond-jewellery"];
    const box = el("section", "mo-dm");
    mount.append(box);
    const title = el("div", "mo-head-row");
    title.append(el("h2", null, "Diamond by product"));
    box.append(title);
    if (!diamond) {
      box.append(el("p", "mo-note", "JewelDB product codes could not be read, so diamond stock cannot be joined to its norms."));
      return;
    }
    if (!n || n.error || !n.grid) {
      box.append(el("p", "mo-note", "Diamond norms could not load" + (n && n.error ? ": " + n.error : ".")));
      return;
    }
    const grid = n.grid, key = (s) => String(s ?? "").replace(/^ +| +$/g, "").toUpperCase();
    const shops = grid.branches.filter((b) => !isWarehouse(b)).map((b) => ({ id: b.id, code: String(b.code || b.name || b.id).trim().toUpperCase() }));
    const products = grid.products.filter((p) => p.configured && !p.is_hidden);
    const linked = /* @__PURE__ */ new Set();
    const rows = products.map((p) => {
      const code = diamond.codes[key(p.name)] || null;
      if (code) linked.add(code);
      const by = {};
      for (const s of shops) {
        const v = grid.autoNorms?.[p.id]?.[s.id], sl = grid.autoNormSlabs?.[p.id]?.[s.id];
        const st = code ? diamond.stock[code]?.[s.code] : null;
        by[s.code] = { norm: v == null ? null : Number(v), partial: !!(sl && sl.counted < sl.total), ct: st ? st.ct : 0, pcs: st ? st.pcs : 0 };
      }
      return { name: p.name, code, by };
    });
    const extra = Object.keys(diamond.stock).filter((c) => !linked.has(c)).sort((a, b) => (a === "") - (b === "") || a.localeCompare(b)).map((c) => {
      const by = {};
      for (const s of shops) {
        const st = diamond.stock[c][s.code];
        by[s.code] = { norm: null, ct: st ? st.ct : 0, pcs: st ? st.pcs : 0 };
      }
      const hid = c && grid.products.find((p) => p.configured && p.is_hidden && diamond.codes[key(p.name)] === c);
      return { name: !c ? "No code in stock" : hid ? `Hidden in ERP: ${hid.name}` : "No norm product", code: c, by, extra: true };
    });
    const pick = (r) => {
      const list = dmPick === "all" ? shops.map((s) => r.by[s.code]) : [r.by[dmPick]];
      const known = list.filter((x) => x && x.norm != null);
      return {
        ct: list.reduce((a, x) => a + (x ? x.ct : 0), 0),
        pcs: list.reduce((a, x) => a + (x ? x.pcs : 0), 0),
        norm: known.length ? known.reduce((a, x) => a + x.norm, 0) : null,
        partial: list.some((x) => x && x.partial),
        diff: known.length ? known.reduce((a, x) => a + x.ct - x.norm, 0) : null
      };
    };
    const dl = dlPair(`diamond-by-product-${stockDate}`, () => [
      ["Product", "Code", ...shops.flatMap((s) => [`${s.code} stock ct`, `${s.code} norm ct`, `${s.code} difference ct`, `${s.code} pcs`])],
      ...rows.concat(extra).map((r) => [r.name, r.code || "", ...shops.flatMap((s) => {
        const x = r.by[s.code];
        return [x.ct, x.norm ?? "", x.norm == null ? "" : x.ct - x.norm, x.pcs];
      })])
    ]);
    title.append(dl);
    box.append(el("p", "mo-note", `Stock of ${stockDate}. Each ERP Weight / Carat Norm diamond product is joined to the stock by its JewelDB master code (the text after the last "-" of the stock's product). Norm = that page's auto norm. Difference = actual − norm, only where a norm is set.`));
    const chips = el("div", "mo-chips");
    for (const c of ["all", ...shops.map((s) => s.code)]) {
      const b = el("button", "mo-chip" + (c === dmPick ? " is-on" : ""), c === "all" ? "All showrooms" : c);
      b.type = "button";
      b.addEventListener("click", () => {
        dmPick = c;
        box.remove();
        renderDiamond(mount, { stockDate, diamond }, norms);
      });
      chips.append(b);
    }
    box.append(chips);
    const wrap = el("div", "mo-table-wrap"), t = el("table", "mo-table mo-dm-table");
    const hr = el("tr");
    for (const h of ["Product", "Code", "Norm ct", "Actual ct", "Difference", "Pieces"]) hr.append(el("th", h === "Product" ? "mo-sticky" : h === "Norm ct" ? "mo-nad-norm" : null, h));
    const thead = el("thead");
    thead.append(hr);
    t.append(thead);
    const body = el("tbody"), tot = { ct: 0, pcs: 0, norm: 0, diff: 0, any: false };
    for (const r of rows.concat(extra)) {
      const x = pick(r);
      if (r.extra && !x.pcs) continue;
      if (!r.extra && !r.code && !x.norm) continue;
      tot.ct += x.ct;
      tot.pcs += x.pcs;
      if (x.norm != null) {
        tot.norm += x.norm;
        tot.diff += x.diff;
        tot.any = true;
      }
      const tr2 = el("tr", r.extra ? "mo-dm-extra" : null);
      tr2.append(el("th", "mo-sticky", r.name), el("td", r.code ? null : "mo-muted", r.code || (r.extra ? "—" : "not in master")));
      const nc = el("td", "mo-nad-norm" + (x.norm == null ? " mo-muted" : ""), r.extra ? "—" : x.norm == null ? "Not set" : num(x.norm, 3) + (x.partial ? " *" : ""));
      tr2.append(nc, el("td", null, num(x.ct, 3)), el("td", nadTone(x.diff), nadSigned(x.diff, 3)), el("td", null, pcs(x.pcs)));
      body.append(tr2);
    }
    const tr = el("tr", "mo-total");
    tr.append(
      el("th", "mo-sticky", "Total"),
      el("td", null, ""),
      el("td", "mo-nad-norm", tot.any ? num(tot.norm, 3) : "—"),
      el("td", null, num(tot.ct, 3)),
      el("td", nadTone(tot.any ? tot.diff : null), tot.any ? nadSigned(tot.diff, 3) : "—"),
      el("td", null, pcs(tot.pcs))
    );
    body.append(tr);
    t.append(body);
    wrap.append(t);
    box.append(wrap);
    const away = {};
    for (const [code, byB] of Object.entries(diamond.stock)) for (const [b, x] of Object.entries(byB)) if (!shops.some((s) => s.code === b)) {
      const a = away[b] ?? (away[b] = { pcs: 0, ct: 0, noCode: 0 });
      a.pcs += x.pcs;
      a.ct += x.ct;
      if (!code) a.noCode += x.pcs;
    }
    if (dmPick === "all" && Object.keys(away).length) box.append(el("p", "mo-note", "Not in this table (no showroom norm): " + Object.entries(away).sort().map(([b, x]) => `${b} ${num(x.ct, 3)} ct, ${pcs(x.pcs)} pcs${x.noCode ? ` (${pcs(x.noCode)} with no code)` : ""}`).join(" · ") + "."));
    const noCode = rows.filter((r) => !r.code).map((r) => r.name);
    if (noCode.length) box.append(el("p", "mo-note", `Not in the JewelDB master, so no stock is joined: ${noCode.join(", ")}. Their norm stays in the totals above.`));
    box.append(el("p", "mo-note", 'Difference total counts only products with a norm. "No norm product": stock whose code no norm product has. "Hidden in ERP": its norm product is hidden on the ERP page, so not counted. "No code in stock": tags whose product has no master code.'));
  }
  function renderValue(mount, { stockDate, stock, branches }) {
    const csv = [];
    head(
      mount,
      "Stock value",
      `Stock of ${stockDate}. Value = each tag's Stock_Value from the JewelDB stock report, summed. Only totals come from the server.`,
      { name: `stock-value-${stockDate}`, rows: () => csv }
    );
    const order = branchOrder(branches, null);
    const v = (main, code) => stock[main] && stock[main][code] && stock[main][code].value || 0;
    const byMain = Object.fromEntries(VALUE_MAINS.map((m) => [m.id, order.reduce((a, c) => a + v(m.id, c), 0)]));
    const total = Object.values(byMain).reduce((a, b) => a + b, 0);
    const share = (x) => total ? (x / total * 100).toLocaleString("en-IN", { maximumFractionDigits: 1 }) + "% of total" : "";
    const cards = el("div", "mo-cards");
    cards.append(card("Total value", short(total), rupees(total)));
    for (const m of VALUE_MAINS) if (byMain[m.id] || m.id !== "others") cards.append(card(m.title, short(byMain[m.id]), [rupees(byMain[m.id]), share(byMain[m.id])]));
    mount.append(cards);
    const H = 170, rowOf = (code) => VALUE_MAINS.reduce((a, m) => a + v(m.id, code), 0);
    const max = Math.max(1, ...order.map(rowOf));
    const stage = el("div", "ov-ingots" + (firstTray.value ? " is-first" : ""));
    firstTray.value = false;
    order.forEach((code, i) => {
      const tot2 = rowOf(code);
      if (!tot2) return;
      let at = 0;
      const front = [], side = [];
      for (const m of VALUE_MAINS) {
        const x = v(m.id, code);
        if (!x) continue;
        const a = at / tot2 * 100, z = (at + x) / tot2 * 100;
        at += x;
        front.push(`${METAL[m.id]} ${a.toFixed(2)}%`, `${METAL[m.id]} calc(${z.toFixed(2)}% - 1px)`, `#0c1529 calc(${z.toFixed(2)}% - 1px)`, `#0c1529 ${z.toFixed(2)}%`);
      }
      const top = VALUE_MAINS.filter((m) => v(m.id, code) >= tot2 * 0.03).pop() || VALUE_MAINS.filter((m) => v(m.id, code)).pop();
      const b = svgless("button", "ov-ingot", {
        type: "button",
        "data-code": code,
        "aria-pressed": "false",
        title: `${code}: ${rupees(tot2)} — ` + VALUE_MAINS.filter((m) => v(m.id, code)).map((m) => `${m.title} ${short(v(m.id, code))}`).join(" · ") + ". Click to find its row."
      });
      const val = el("span", "ov-ival");
      val.append(el("b", null, short(tot2).replace("₹ ", "₹")), el("small", null, total ? (tot2 / total * 100).toFixed(1) + "%" : ""));
      const bar = el("span", "ov-ibar");
      bar.style.cssText = `--h:${Math.max(6, Math.round(H * tot2 / max))}px;--front:linear-gradient(to top, ${front.join(", ")});--top:${METAL[top.id]};--i:${i}`;
      const name = el("span", "ov-code");
      name.append(el("b", null, code));
      b.append(val, bar, name);
      stage.append(b);
    });
    mount.append(tray(
      "Where the stock value sits",
      VALUE_MAINS.map((m) => [m.title, METAL[m.id]]),
      "Height = value against the biggest location. Click one to find its row.",
      stage
    ));
    const wrap = el("div", "mo-table-wrap"), t = el("table", "mo-table");
    const hr = el("tr");
    hr.append(el("th", "mo-sticky", "Showroom"));
    for (const m of VALUE_MAINS) hr.append(el("th", null, m.title));
    hr.append(el("th", null, "Total"), el("th", null, "Share"));
    const thead = el("thead");
    thead.append(hr);
    t.append(thead);
    const body = el("tbody");
    csv.push(["Showroom", ...VALUE_MAINS.map((m) => m.title + " ₹"), "Total ₹", "Share %"]);
    for (const code of order) {
      const tr = el("tr");
      let row = 0;
      tr.dataset.code = code;
      tr.append(el("th", "mo-sticky", code));
      for (const m of VALUE_MAINS) {
        row += v(m.id, code);
        tr.append(el("td", null, rupees(v(m.id, code))));
      }
      csv.push([code, ...VALUE_MAINS.map((m) => v(m.id, code)), row, total ? Math.round(row / total * 1e3) / 10 : ""]);
      tr.append(el("td", "mo-strong", rupees(row)), el("td", "mo-muted", total ? (row / total * 100).toFixed(1) + "%" : ""));
      body.append(tr);
    }
    const tot = el("tr", "mo-total");
    tot.append(el("th", "mo-sticky", "Total"));
    for (const m of VALUE_MAINS) tot.append(el("td", null, rupees(byMain[m.id])));
    tot.append(el("td", "mo-strong", rupees(total)), el("td", null, "100%"));
    csv.push(["Total", ...VALUE_MAINS.map((m) => byMain[m.id]), total, 100]);
    body.append(tot);
    t.append(body);
    wrap.append(t);
    mount.append(wrap);
    linkRows(stage, t);
  }
  var shown = 0;
  async function show(view, mount) {
    const me = ++shown;
    mount.textContent = "";
    mount.append(el("p", "mo-loading", view === "value" ? "Loading stock value…" : "Loading stock and norms…"));
    try {
      const day = view === "overview" ? await stockDay() : null;
      if (day) {
        loadNorms(day).catch(() => {
        });
        if (CH.back !== "own") loadCompare(dayMinus(day, Number(CH.back))).catch(() => {
        });
      }
      const data = await loadStock();
      const norms = view === "overview" ? withBase(await loadNorms(data.stockDate), data.normBase) : null;
      if (me !== shown) return;
      mount.textContent = "";
      const page = el("div", "mo-page");
      mount.append(page);
      if (view === "value") renderValue(page, data);
      else {
        renderOverview(page, data, norms);
        renderChanges(page, data);
        renderPending(page, data);
        renderDiamond(page, data, norms);
      }
    } catch (e) {
      if (me !== shown) return;
      mount.textContent = "";
      mount.append(el("p", "mo-loading mo-error", "Could not load: " + e.message));
    }
  }
  window.MerchOverview = { show };
})();
