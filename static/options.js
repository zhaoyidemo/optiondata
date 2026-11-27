// ── State ───────────────────────────────────────────────────────────────────
let currentCoin = 'ETH';
let contractPage = 0;
let filterType = 'ALL';
let filterDaysMin = 0;
let filterDaysMax = 0;
let filterMoneyness = 'ALL';
let sortKey = 'aprNet';
let sortAsc = false;
let autoRefresh = false;
let autoTimer = null;
let rawRows = [];
let spotPrice = 0;
let allTickers = {};

// ── Combo state ─────────────────────────────────────────────────────────────
let activeTab = 'single';
let currentStrategy = 'strangle';
let comboFilterDaysMin = 0, comboFilterDaysMax = 0;
let comboSortMode = 'apr';
let comboSortKey = 'apr';
let comboSortAsc = false;
let cachedCombos = [];

// ── DOM refs ────────────────────────────────────────────────────────────────
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

// ── Init ────────────────────────────────────────────────────────────────────

// ── Coin pills (synced between tabs) ─────────────────────────────────────────
$('#coinGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  setCoinSync(btn.dataset.coin);
});

function setCoinSync(coin) {
  if (currentCoin !== coin) {
    contractPage = 0;
    rawRows = []; spotPrice = 0; currentCoin = coin;
    $('#updateTime').textContent = '—';
    render();
    if (activeTab === 'combo') renderCombo();
  }
  $$('#coinGroup .pill').forEach(b => b.classList.toggle('active', b.dataset.coin === coin));
  loadData();
}

// ── Type pills ──────────────────────────────────────────────────────────────
$('#typeGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  $$('#typeGroup .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  contractPage = 0;
  filterType = btn.dataset.type;
  render();
});

// ── Term pills ──────────────────────────────────────────────────────────────
$('#termGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  $$('#termGroup .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  contractPage = 0;
  filterDaysMin = parseInt(btn.dataset.min);
  filterDaysMax = parseInt(btn.dataset.max);
  render();
});

// ── Moneyness pills ─────────────────────────────────────────────────────────
$('#moneynessGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  $$('#moneynessGroup .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  contractPage = 0;
  filterMoneyness = btn.dataset.mn;
  render();
});

// ── Refresh ─────────────────────────────────────────────────────────────────
$('#btnRefresh').addEventListener('click', () => loadData());

$('#btnAuto').addEventListener('click', () => {
  autoRefresh = !autoRefresh;
  $('#btnAuto').textContent = autoRefresh ? '自动 ON' : '自动 OFF';
  $('#btnAuto').classList.toggle('active', autoRefresh);
  if (autoRefresh) {
    autoTimer = setInterval(() => loadData(), 60000);
  } else {
    clearInterval(autoTimer);
  }
});

// ── Table sort ──────────────────────────────────────────────────────────────
$$('#optionsTable th').forEach(th => {
  th.addEventListener('click', () => {
    contractPage = 0;
    const key = th.dataset.key;
    if (!key) return;
    if (sortKey === key) {
      sortAsc = !sortAsc;
    } else {
      sortKey = key;
      sortAsc = key === 'type' || key === 'expiryStr';
    }
    render();
  });
});

// ── Data loading ────────────────────────────────────────────────────────────
let quoteRequest = 0;
async function loadData() {
  const requestId = ++quoteRequest;
  setStatus('loading', `正在加载 ${currentCoin} 期权数据…`);
  try {
    const [tickerRes, spotRes] = await Promise.all([
      fetch(`/api/options-tickers?coin=${currentCoin}`),
      fetch(`/api/spot-price?coin=${currentCoin}`)
    ]);
    const tj = await tickerRes.json();
    const sj = await spotRes.json();
    if (requestId !== quoteRequest) return;
    if (!tj.ok) throw new Error(tj.error || 'Ticker error');
    if (!sj.ok) throw new Error(sj.error || 'Spot error');

    spotPrice = sj.price;
    const tickers = tj.tickers;
    Object.assign(allTickers, tickers);

    rawRows = [];
    for (const [symbol, ticker] of Object.entries(tickers)) {
      const parsed = parseOptionSymbol(symbol);
      if (!parsed) continue;
      const calc = calcRow(ticker, parsed);
      rawRows.push({ symbol, ...parsed, ...calc });
    }


    const now = new Date();
    $('#updateTime').textContent = now.toISOString().replace('T', ' ').substring(0, 19) + ' UTC';
    setStatus('ok', `${currentCoin} 期权数据加载完成 · ${rawRows.length} 个合约`);
    render();
    if (activeTab === 'combo') renderCombo();
    renderPositions();
    await loadMissingTickers();
    if (requestId === quoteRequest) renderPositions();
  } catch (e) {
    if (requestId !== quoteRequest) return;
    const message = /\b451\b/.test(e.message) ? '币安行情接口当前限制访问。' : '暂时无法读取币安行情。';
    setStatus('err', message + (rawRows.length ? ' 表格保留上次读取的快照。' : ''));
    if (!rawRows.length) {
      $('#singleEmpty').textContent = '暂无行情数据。';
      $('#singleEmpty').hidden = false;
    }
  }
}

// ── Symbol parser ───────────────────────────────────────────────────────────
function parseOptionSymbol(symbol) {
  const parts = symbol.split('-');
  if (parts.length !== 4) return null;
  const coin = parts[0];
  const dateStr = parts[1];
  if (dateStr.length !== 6) return null;
  const strike = parseFloat(parts[2]);
  const typeCode = parts[3];
  const type = typeCode === 'C' ? 'CALL' : 'PUT';

  const yy = parseInt(dateStr.substring(0, 2));
  const mm = parseInt(dateStr.substring(2, 4));
  const dd = parseInt(dateStr.substring(4, 6));
  const expiry = new Date(Date.UTC(2000 + yy, mm - 1, dd, 8, 0, 0));
  const now = new Date();
  const daysLeft = Math.max(0, (expiry - now) / 86400000);

  return {
    coin,
    strike,
    type,
    typeCode,
    expiry,
    expiryStr: `${2000 + yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
    daysLeft: Math.round(daysLeft * 100) / 100,
    daysLabel: daysLeft < 1 ? Math.max(1, Math.floor(daysLeft * 24)) + '小时' : Math.ceil(daysLeft) + '天',
  };
}

// ── Row calculations ────────────────────────────────────────────────────────
function calcRow(ticker, parsed) {
  const bid = parseFloat(ticker.bidPrice) || 0;
  const ask = parseFloat(ticker.askPrice) || 0;
  const lastPrice = parseFloat(ticker.lastPrice) || 0;
  const volume = parseFloat(ticker.volume) || 0;
  const days = Math.max(0.01, parsed.daysLeft);

  const fee = spotPrice * 0.00024;
  const netBid = Math.max(0, bid - fee);

  let aprNet = 0;
  if (parsed.type === 'PUT' && parsed.strike > 0) {
    aprNet = (netBid / parsed.strike) * (365 / days);
  } else if (spotPrice > 0) {
    aprNet = (netBid / spotPrice) * (365 / days);
  }

  // 距离%：正=虚值OTM，负=实值ITM
  let moneyness = 0;
  if (parsed.type === 'CALL' && spotPrice > 0) {
    moneyness = (parsed.strike - spotPrice) / spotPrice * 100;
  } else if (parsed.type === 'PUT' && spotPrice > 0) {
    moneyness = (spotPrice - parsed.strike) / spotPrice * 100;
  }
  const moneynessLabel = moneyness > 0.5 ? 'OTM' : moneyness < -0.5 ? 'ITM' : 'ATM';

  // 盈亏平衡价：卖PUT = strike - bid，卖CALL = strike + bid
  const breakeven = parsed.type === 'PUT' ? parsed.strike - bid : parsed.strike + bid;
  let breakevenPct = 0;
  if (spotPrice > 0) {
    breakevenPct = (breakeven - spotPrice) / spotPrice * 100;
  }

  const aprNetVal = Math.max(0, aprNet);
  const profit = aprNetVal > 0 ? Math.round(100000 * aprNetVal * days / 365) : 0;

  return {
    bid, ask, lastPrice, volume,
    aprNet: aprNetVal,
    profit,
    periodYield: aprNetVal * days / 365,
    moneyness: Math.round(moneyness * 100) / 100,
    moneynessLabel,
    breakeven,
    breakevenPct: Math.round(breakevenPct * 100) / 100,
  };
}

// ── Render ───────────────────────────────────────────────────────────────────
function render() {


  $('#coinLabel').textContent = currentCoin;
  $('#spotPrice').textContent = !spotPrice ? '—' : '$' + Number(spotPrice).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // filter
  let rows = rawRows.slice();
  if (filterType !== 'ALL') rows = rows.filter(r => r.type === filterType);
  if (filterDaysMax > 0) rows = rows.filter(r => r.daysLeft >= filterDaysMin && r.daysLeft <= filterDaysMax);
  if (filterMoneyness === 'OTM') rows = rows.filter(r => r.moneyness > 0.5);
  else if (filterMoneyness === 'ITM') rows = rows.filter(r => r.moneyness < -0.5);

  // sort
  rows.sort((a, b) => {
    let va = a[sortKey], vb = b[sortKey];
    if (typeof va === 'string') { va = va.toLowerCase(); vb = vb.toLowerCase(); }
    if (va < vb) return sortAsc ? -1 : 1;
    if (va > vb) return sortAsc ? 1 : -1;
    return 0;
  });

  // stats
  const calls = rows.filter(r => r.type === 'CALL').length;
  const puts = rows.filter(r => r.type === 'PUT').length;
  const nearest = rows.length ? Math.min(...rows.map(r => r.daysLeft)) : null;
  $('#statTotal').textContent = rows.length;
  $('#statCalls').textContent = calls;
  $('#statPuts').textContent = puts;
  $('#statNearest').textContent = nearest !== null
    ? (nearest < 1 ? Math.max(1, Math.floor(nearest * 24)) + '小时' : Math.ceil(nearest) + '天')
    : '—';
  const peaks = new Map();
  let bestPeriod = null;
  for (const row of rows) {
    if (row.bid <= 0 || row.daysLeft <= 0) continue;
    peaks.set(row.expiryStr, Math.max(peaks.get(row.expiryStr) ?? 0, row.aprNet));
    bestPeriod = Math.max(bestPeriod ?? 0, row.periodYield);
  }
  $('#statBestApr').textContent = peaks.size ? (Math.max(...peaks.values()) * 100).toFixed(2) + '%' : '—';
  $('#statBestPeriod').textContent = bestPeriod === null ? '—' : (bestPeriod * 100).toFixed(2) + '%';
  renderYieldProfile($('#panelSingle .yield-profile'), peaks);
  $('#singleEmpty').textContent = '当前筛选下没有合约。';
  $('#singleEmpty').hidden = !!rows.length;

  // sort arrows
  $$('#optionsTable th').forEach(th => {
    const arrow = th.querySelector('.arrow');
    if (!arrow) return;
    if (th.dataset.key === sortKey) th.setAttribute('aria-sort', sortAsc ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
    arrow.textContent = th.dataset.key === sortKey ? (sortAsc ? '▲' : '▼') : '';
  });

  // table
  const tbody = $('#tableBody');
  const pages = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
  contractPage = Math.min(contractPage, pages - 1);
  $('#rowPager').hidden = pages === 1;
  $('#page').textContent = (contractPage + 1) + ' / ' + pages;
  $('#prev').disabled = contractPage === 0;
  $('#next').disabled = contractPage === pages - 1;
  const start = contractPage * ROWS_PER_PAGE;
  tbody.innerHTML = rows.slice(start, start + ROWS_PER_PAGE).map(r => {
    const mnClass = r.moneynessLabel.toLowerCase();
    const mnSign = r.moneyness >= 0 ? '+' : '';
    // PUT盈亏平衡低于现货=安全(绿)，CALL盈亏平衡高于现货=安全(绿)
    const beColor = r.type === 'PUT'
      ? (r.breakevenPct < 0 ? 'var(--green)' : 'var(--red)')
      : (r.breakevenPct > 0 ? 'var(--green)' : 'var(--red)');
    const beSign = r.breakevenPct >= 0 ? '+' : '';
    return `<tr>
    <td class="yield-number">${r.aprNet > 0 ? (r.aprNet * 100).toFixed(1) + '%' : '—'}</td>
    <td>${r.bid > 0 ? (r.periodYield * 100).toFixed(2) + '%' : '—'}</td>
    <td><span class="tag ${r.type.toLowerCase()}">${r.type}</span></td>
    <td>${fmtStrike(r.strike)}</td>
    <td>${r.expiryStr}</td>
    <td>${r.daysLabel}</td>
    <td><span class="tag ${mnClass}">${mnSign}${r.moneyness.toFixed(1)}%</span></td>
    <td>${r.bid ? r.bid.toFixed(2) : '—'}</td>
    <td>${r.ask ? r.ask.toFixed(2) : '—'}</td>
    <td>${r.lastPrice ? r.lastPrice.toFixed(2) : '—'}</td>
    <td>${r.volume ? r.volume.toFixed(1) : '—'}</td>
    <td style="color:${beColor}">${fmtStrike(r.breakeven)} <span style="font-size:.65rem;opacity:.7">(${beSign}${r.breakevenPct.toFixed(1)}%)</span></td>
    <td style="color:var(--yellow)">${r.profit > 0 ? '$' + r.profit : '—'}</td>
    <td>${r.bid > 0 ? `<button class="btn-open" onclick="openPositionModal('${r.symbol}', ${r.bid})">建仓</button>` : ''}</td>
  </tr>`;
  }).join('');
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function fmtStrike(v) {
  const n = Number(v);
  return n === Math.floor(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function setStatus(type, msg) {
  $('#statusBar').className = 'status-bar ' + type;
  $('#retryCrypto').hidden = type !== 'err';
  $('#statusText').textContent = msg;
}

// ── Position Management (共享 localStorage) ─────────────────────────────────

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
}

function getPositions() {
  try { return JSON.parse(localStorage.getItem('positions') || '[]'); }
  catch(_) { return []; }
}

function savePositions(positions) {
  localStorage.setItem('positions', JSON.stringify(positions));
}

// Older Binance records in the shared store have no source field.
function isBinancePosition(position) {
  return !position.source || position.source === 'binance';
}

function parseExpiryFromSymbol(symbol) {
  const parts = symbol.split('-');
  if (parts.length < 3) return null;
  const dateStr = parts[1];
  if (dateStr.length !== 6) return null;
  return new Date(2000 + parseInt(dateStr.substring(0, 2)), parseInt(dateStr.substring(2, 4)) - 1, parseInt(dateStr.substring(4, 6)));
}

function parseCoinFromSymbol(symbol) {
  return symbol.split('-')[0] || '';
}

async function loadMissingTickers() {
  const positions = getPositions().filter(isBinancePosition);
  const neededCoins = new Set();
  positions.forEach(p => {
    const coin = parseCoinFromSymbol(p.symbol);
    if (coin && !allTickers[p.symbol]) neededCoins.add(coin);
  });
  for (const coin of neededCoins) {
    try {
      const res = await fetch(`/api/options-tickers?coin=${coin}`);
      const j = await res.json();
      if (j.ok && j.tickers) Object.assign(allTickers, j.tickers);
    } catch(_) {}
  }
}

function openPositionModal(symbol, bidPrice) {
  $('#posSymbol').value = symbol || '';
  $('#posSellPrice').value = bidPrice ? Number(bidPrice).toFixed(2) : '';
  $('#posQty').value = '';
  $('#posDate').value = new Date().toISOString().split('T')[0];
  $('#posModal').showModal();
  if (!symbol) $('#posSymbol').focus();
  else $('#posQty').focus();
}

function closeModal() {
  $('#posModal').close();
}

function savePosition() {
  const symbol = $('#posSymbol').value.trim().toUpperCase();
  const sellPrice = parseFloat($('#posSellPrice').value);
  const qty = parseFloat($('#posQty').value);
  const date = $('#posDate').value;

  if (!symbol) return alert('请输入期权合约');
  if (!sellPrice || sellPrice <= 0) return alert('请输入有效的卖出价格');
  if (!qty || qty <= 0) return alert('请输入有效的数量');
  if (!date) return alert('请选择建仓日期');

  const positions = getPositions();
  positions.push({ id: Date.now().toString(), symbol, sellPrice, qty, openDate: date });
  savePositions(positions);
  closeModal();
  renderPositions();
}

function deletePosition(id) {
  if (!confirm('确定删除此持仓记录？')) return;
  savePositions(getPositions().filter(p => p.id !== id || !isBinancePosition(p)));
  renderPositions();
}

function renderPositions() {
  const positions = getPositions().filter(isBinancePosition);
  $('#posCount').textContent = positions.length;
  const contentEl = $('#posContent');

  if (positions.length === 0) {
    contentEl.innerHTML = '<div class="pos-empty">暂无持仓 <button class="btn-sm" type="button" onclick="openPositionModal()">添加记录</button></div>';
    return;
  }

  const now = new Date();
  const rows = positions.map(p => {
    const ticker = allTickers[p.symbol];
    const askPrice = ticker ? parseFloat(ticker.askPrice) : null;
    const expiry = parseExpiryFromSymbol(p.symbol);
    const openDate = new Date(p.openDate);
    const daysLeft = expiry ? Math.max(0, Math.ceil((expiry - now) / 86400000)) : null;
    const daysHeld = Math.max(1, Math.ceil((now - openDate) / 86400000));

    let earnedPct = null, earnedUsd = null, holdApr = null, closeApr = null, signal = '';
    if (askPrice !== null) {
      earnedPct = (p.sellPrice - askPrice) / p.sellPrice * 100;
      earnedUsd = (p.sellPrice - askPrice) * p.qty;
      if (daysLeft !== null && daysLeft > 0)
        holdApr = (askPrice / p.sellPrice) * (365 / daysLeft) * 100;
      if (daysHeld > 0)
        closeApr = (earnedPct / 100) * (365 / daysHeld) * 100;

      if (earnedPct < 0)
        signal = '<span class="signal watch">观察</span>';
      else if (earnedPct >= 80)
        signal = '<span class="signal strong-close">强烈建议平仓</span>';
      else if (earnedPct >= 50 && daysLeft !== null && daysLeft >= 10)
        signal = '<span class="signal suggest-close">建议平仓再开</span>';
      else if (closeApr !== null && holdApr !== null && closeApr > holdApr && earnedPct > 0)
        signal = '<span class="signal suggest-close">平仓更优</span>';
      else if (daysLeft !== null && daysLeft <= 2 && earnedPct > 0)
        signal = '<span class="signal hold">持有到期</span>';
      else
        signal = '<span class="signal watch">观察</span>';
    }
    return { ...p, askPrice, daysLeft, daysHeld, earnedPct, earnedUsd, holdApr, closeApr, signal };
  });

  const fmtPct = v => v !== null ? v.toFixed(1) + '%' : '—';
  const fmtUsd = v => v !== null ? (v >= 0 ? '+' : '') + '$' + v.toFixed(2) : '—';
  const pctColor = v => v === null ? 'var(--text2)' : v >= 0 ? 'var(--green)' : 'var(--red)';
  const aprFmt = v => v !== null ? v.toFixed(1) + '%' : '—';

  contentEl.innerHTML = `
    <div style="overflow-x:auto">
    <table class="pos-table">
      <thead><tr>
        <th>合约</th><th>卖出价</th><th>数量</th><th>当前Ask</th>
        <th>已赚%</th><th>已赚$</th><th>剩余天数</th>
        <th>持有年化</th><th>平仓年化</th><th>信号</th><th>操作</th>
      </tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td style="font-size:.7rem">${escapeText(r.symbol)}</td>
        <td>${r.sellPrice.toFixed(2)}</td>
        <td>${r.qty}</td>
        <td>${r.askPrice !== null ? r.askPrice.toFixed(2) : '<span style="color:var(--text2)">—</span>'}</td>
        <td style="color:${pctColor(r.earnedPct)}">${fmtPct(r.earnedPct)}</td>
        <td style="color:${pctColor(r.earnedUsd)}">${fmtUsd(r.earnedUsd)}</td>
        <td>${r.daysLeft !== null ? r.daysLeft + '天' : '—'}</td>
        <td>${aprFmt(r.holdApr)}</td>
        <td>${aprFmt(r.closeApr)}</td>
        <td>${r.signal}</td>
        <td><button class="btn-sm danger" data-remove-position="${escapeText(r.id)}">删除</button></td>
      </tr>`).join('')}</tbody>
    </table>
    </div>
    <div style="margin-top:12px;text-align:right">
      <button class="btn-sm" onclick="openPositionModal('','')">+ 手动添加</button>
    </div>
  `;
}

renderPositions();

// ── Tab switching ────────────────────────────────────────────────────────────
$$('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    $('#panelSingle').style.display = activeTab === 'single' ? '' : 'none';
    $('#panelCombo').style.display = activeTab === 'combo' ? '' : 'none';
    if (activeTab === 'combo') renderCombo();
  });
});

// ── Combo coin pills ─────────────────────────────────────────────────────────

// ── Strategy pills ───────────────────────────────────────────────────────────
$('#strategyGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  $$('#strategyGroup .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  currentStrategy = btn.dataset.strategy;
  renderCombo();
});

// ── Combo term pills ─────────────────────────────────────────────────────────
$('#comboTermGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  $$('#comboTermGroup .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  comboFilterDaysMin = parseInt(btn.dataset.min);
  comboFilterDaysMax = parseInt(btn.dataset.max);
  renderCombo();
});

// ── Combo sort pills ─────────────────────────────────────────────────────────
$('#comboSortGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  $$('#comboSortGroup .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  comboSortMode = btn.dataset.sort;
  if (comboSortMode === 'apr') { comboSortKey = 'apr'; comboSortAsc = false; }
  else if (comboSortMode === 'safety') { comboSortKey = 'safetyMin'; comboSortAsc = false; }
  else if (comboSortMode === 'days') { comboSortKey = 'days'; comboSortAsc = true; }
  renderCombo();
});

// ── Combo Strategy Logic ─────────────────────────────────────────────────────

function prepareLegs() {
  const groups = {};
  rawRows.forEach(r => {
    if (r.bid <= 0 && r.ask <= 0) return;
    if (!groups[r.expiryStr]) groups[r.expiryStr] = { puts: [], calls: [], daysLeft: r.daysLeft };
    if (r.type === 'PUT') groups[r.expiryStr].puts.push(r);
    else groups[r.expiryStr].calls.push(r);
  });
  for (const key of Object.keys(groups)) {
    groups[key].puts.sort((a, b) => a.strike - b.strike);
    groups[key].calls.sort((a, b) => a.strike - b.strike);
  }
  return groups;
}

function comboFee(legs) {
  return spotPrice * 0.00024 * legs;
}

function safetyPct(strike, side) {
  if (!spotPrice) return 0;
  if (side === 'lower') return (spotPrice - strike) / spotPrice * 100;
  return (strike - spotPrice) / spotPrice * 100;
}

function genStrangle(groups) {
  const results = [];
  for (const [expiry, g] of Object.entries(groups)) {
    const otmPuts = g.puts.filter(p => p.strike < spotPrice && p.bid > 0);
    const otmCalls = g.calls.filter(c => c.strike > spotPrice && c.bid > 0);
    for (const p of otmPuts) {
      for (const c of otmCalls) {
        const totalPremium = p.bid + c.bid;
        const fee = comboFee(2);
        const netPremium = totalPremium - fee;
        if (netPremium <= 0) continue;
        const margin = Math.max(p.strike, spotPrice);
        const days = Math.max(0.01, g.daysLeft);
        const apr = netPremium / margin * 365 / days;
        const safetyLower = safetyPct(p.strike, 'lower');
        const safetyUpper = safetyPct(c.strike, 'upper');
        const beLower = p.strike - netPremium;
        const beUpper = c.strike + netPremium;
        results.push({
          type: 'strangle', expiry, days: g.daysLeft,
          putStrike: p.strike, callStrike: c.strike,
          putBid: p.bid, callBid: c.bid,
          totalPremium, netPremium, apr,
          safetyLower, safetyUpper,
          beLower, beUpper,
          safetyMin: Math.min(safetyLower, safetyUpper),
        });
      }
    }
  }
  return results;
}

function genStraddle(groups) {
  const results = [];
  for (const [expiry, g] of Object.entries(groups)) {
    const putMap = new Map(g.puts.filter(p => p.bid > 0).map(p => [p.strike, p]));
    for (const c of g.calls) {
      if (c.bid <= 0) continue;
      const p = putMap.get(c.strike);
      if (!p) continue;
      const strike = c.strike;
      const totalPremium = p.bid + c.bid;
      const fee = comboFee(2);
      // 剥离内在价值，只用时间价值计算收益
      const putIntrinsic = Math.max(0, strike - spotPrice);
      const callIntrinsic = Math.max(0, spotPrice - strike);
      const putTV = Math.max(0, p.bid - putIntrinsic);
      const callTV = Math.max(0, c.bid - callIntrinsic);
      const totalTV = putTV + callTV;
      const netTV = totalTV - fee;
      if (netTV <= 0) continue;
      const margin = Math.max(strike, spotPrice);
      const days = Math.max(0.01, g.daysLeft);
      const apr = netTV / margin * 365 / days;
      // 盈亏平衡用实际收到的总权利金（含内在价值）
      const netPremium = totalPremium - fee;
      const beLower = strike - netPremium;
      const beUpper = strike + netPremium;
      results.push({
        type: 'straddle', expiry, days: g.daysLeft,
        strike,
        putBid: p.bid, callBid: c.bid,
        totalPremium, totalTV, netTV, apr,
        beLower, beUpper,
        safetyMin: 0,
      });
    }
  }
  return results;
}

function genBullPut(groups) {
  const results = [];
  for (const [expiry, g] of Object.entries(groups)) {
    const puts = g.puts;
    for (let i = 0; i < puts.length; i++) {
      for (let j = i + 1; j < puts.length && j - i <= 3; j++) {
        const buyPut = puts[i];   // lower strike = buy
        const sellPut = puts[j];  // higher strike = sell
        if (sellPut.strike >= spotPrice) continue; // OTM puts only
        if (sellPut.bid <= 0 || buyPut.ask <= 0) continue;
        const fee = comboFee(2);
        const netPremium = sellPut.bid - buyPut.ask - fee;
        if (netPremium <= 0) continue;
        const strikeWidth = sellPut.strike - buyPut.strike;
        const maxLoss = strikeWidth - netPremium;
        if (maxLoss <= 0) continue;
        const margin = sellPut.strike;
        const days = Math.max(0.01, g.daysLeft);
        const apr = netPremium / margin * 365 / days;
        const breakeven = sellPut.strike - netPremium;
        results.push({
          type: 'bullPut', expiry, days: g.daysLeft,
          sellStrike: sellPut.strike, buyStrike: buyPut.strike,
          netPremium, maxLoss, breakeven, apr, margin,
          safetyMin: safetyPct(sellPut.strike, 'lower'),
        });
      }
    }
  }
  return results;
}

function genBearCall(groups) {
  const results = [];
  for (const [expiry, g] of Object.entries(groups)) {
    const calls = g.calls;
    for (let i = 0; i < calls.length; i++) {
      for (let j = i + 1; j < calls.length && j - i <= 3; j++) {
        const sellCall = calls[i];  // lower strike = sell
        const buyCall = calls[j];   // higher strike = buy
        if (sellCall.strike <= spotPrice) continue; // OTM calls only
        if (sellCall.bid <= 0 || buyCall.ask <= 0) continue;
        const fee = comboFee(2);
        const netPremium = sellCall.bid - buyCall.ask - fee;
        if (netPremium <= 0) continue;
        const strikeWidth = buyCall.strike - sellCall.strike;
        const maxLoss = strikeWidth - netPremium;
        if (maxLoss <= 0) continue;
        const margin = spotPrice;
        const days = Math.max(0.01, g.daysLeft);
        const apr = netPremium / margin * 365 / days;
        const breakeven = sellCall.strike + netPremium;
        results.push({
          type: 'bearCall', expiry, days: g.daysLeft,
          sellStrike: sellCall.strike, buyStrike: buyCall.strike,
          netPremium, maxLoss, breakeven, apr, margin,
          safetyMin: safetyPct(sellCall.strike, 'upper'),
        });
      }
    }
  }
  return results;
}

function genIronCondor(groups) {
  const results = [];
  for (const [expiry, g] of Object.entries(groups)) {
    // Generate top put spreads (sell high put, buy low put)
    const putSpreads = [];
    const puts = g.puts;
    for (let i = 0; i < puts.length; i++) {
      for (let j = i + 1; j < puts.length && j - i <= 3; j++) {
        const buyP = puts[i], sellP = puts[j];
        if (sellP.strike >= spotPrice) continue; // OTM puts only
        if (sellP.bid <= 0 || buyP.ask <= 0) continue;
        const net = sellP.bid - buyP.ask;
        if (net <= 0) continue;
        putSpreads.push({ buyP, sellP, net, width: sellP.strike - buyP.strike });
      }
    }
    putSpreads.sort((a, b) => b.net - a.net);
    const topPuts = putSpreads.slice(0, 20);

    // Generate top call spreads (sell low call, buy high call)
    const callSpreads = [];
    const calls = g.calls;
    for (let i = 0; i < calls.length; i++) {
      for (let j = i + 1; j < calls.length && j - i <= 3; j++) {
        const sellC = calls[i], buyC = calls[j];
        if (sellC.strike <= spotPrice) continue; // OTM calls only
        if (sellC.bid <= 0 || buyC.ask <= 0) continue;
        const net = sellC.bid - buyC.ask;
        if (net <= 0) continue;
        callSpreads.push({ sellC, buyC, net, width: buyC.strike - sellC.strike });
      }
    }
    callSpreads.sort((a, b) => b.net - a.net);
    const topCalls = callSpreads.slice(0, 20);

    let count = 0;
    for (const ps of topPuts) {
      for (const cs of topCalls) {
        if (count > 500) break;
        const fee = comboFee(4);
        const netPremium = ps.net + cs.net - fee;
        if (netPremium <= 0) continue;
        const maxLoss = Math.max(ps.width, cs.width) - netPremium;
        if (maxLoss <= 0) continue;
        const margin = Math.max(ps.sellP.strike, spotPrice);
        const days = Math.max(0.01, g.daysLeft);
        const apr = netPremium / margin * 365 / days;
        results.push({
          type: 'ironCondor', expiry, days: g.daysLeft,
          buyPutStrike: ps.buyP.strike, sellPutStrike: ps.sellP.strike,
          sellCallStrike: cs.sellC.strike, buyCallStrike: cs.buyC.strike,
          netPremium, maxLoss, apr, margin,
          safetyLower: safetyPct(ps.sellP.strike, 'lower'),
          safetyUpper: safetyPct(cs.sellC.strike, 'upper'),
          safetyMin: Math.min(safetyPct(ps.sellP.strike, 'lower'), safetyPct(cs.sellC.strike, 'upper')),
        });
        count++;
      }
      if (count > 500) break;
    }
  }
  return results;
}

// ── Combo Rendering ──────────────────────────────────────────────────────────

const strategyDescriptions = {
  strangle: {
    title: 'Short Strangle — 卖出宽跨式',
    legs: '卖出 OTM Put + 卖出 OTM Call（同到期日）',
    outlook: '预期标的在安全区间内震荡，不会大涨或大跌',
    maxProfit: '总权利金（Put Bid + Call Bid - 手续费）',
    maxLoss: '无限（裸卖，标的大幅突破任一方向）',
    margin: 'max(Put行权价, 现货价) — 取较大义务方的保证金',
    breakeven: '下方 = Put行权价 - 总权利金 · 上方 = Call行权价 + 总权利金',
    tips: '安全距离越大越安全，但权利金越低；短期限组合 APR 高但容错低',
  },
  straddle: {
    title: 'Short Straddle — 卖出跨式',
    legs: '卖出 ATM Put + 卖出 ATM Call（同到期日、同行权价）',
    outlook: '预期标的在行权价附近窄幅波动，波动率下降',
    maxProfit: '总权利金（Put Bid + Call Bid - 手续费）',
    maxLoss: '无限（裸卖，标的大幅偏离行权价）',
    margin: 'max(行权价, 现货价) — 无安全区间，风险高于 Strangle',
    breakeven: '下方 = 行权价 - 总权利金 · 上方 = 行权价 + 总权利金',
    tips: '权利金高于 Strangle，但没有安全区间缓冲，需严格止损',
  },
  ironCondor: {
    title: 'Iron Condor — 铁鹰式',
    legs: '买远Put + 卖近Put + 卖近Call + 买远Call（同到期日，4条腿）',
    outlook: '预期标的在安全区间内震荡，类似 Strangle 但风险有限',
    maxProfit: '净权利金 = 卖Put Bid + 卖Call Bid - 买Put Ask - 买Call Ask - 手续费',
    maxLoss: 'max(Put价差宽度, Call价差宽度) - 净权利金 — 风险有限',
    margin: 'max(卖Put行权价, 现货价) — 按卖出义务方计算',
    breakeven: '下方 = 卖Put行权价 - 净权利金 · 上方 = 卖Call行权价 + 净权利金',
    tips: '风险有限适合新手；价差宽度越小杠杆越高但容错越低',
  },
  bullPut: {
    title: 'Bull Put Spread — 牛市看跌价差',
    legs: '卖出高行权价 Put + 买入低行权价 Put（同到期日）',
    outlook: '看涨或中性偏多，预期标的不跌破卖出Put行权价',
    maxProfit: '净权利金 = 卖Put Bid - 买Put Ask - 手续费',
    maxLoss: '行权价差 - 净权利金 — 风险有限',
    margin: '卖Put行权价（卖出义务的全额保证金）',
    breakeven: '卖Put行权价 - 净权利金',
    tips: '方向性策略；卖出腿离现货越近权利金越高但风险越大',
  },
  bearCall: {
    title: 'Bear Call Spread — 熊市看涨价差',
    legs: '卖出低行权价 Call + 买入高行权价 Call（同到期日）',
    outlook: '看跌或中性偏空，预期标的不涨破卖出Call行权价',
    maxProfit: '净权利金 = 卖Call Bid - 买Call Ask - 手续费',
    maxLoss: '行权价差 - 净权利金 — 风险有限',
    margin: '现货价格（卖Call义务的保证金）',
    breakeven: '卖Call行权价 + 净权利金',
    tips: '方向性策略；卖出腿离现货越近权利金越高但风险越大',
  },
};

function renderStrategyDesc() {
  const d = strategyDescriptions[currentStrategy];
  if (!d) return;
  $('#strategyDesc').innerHTML = `
    <div class="desc-title">${d.title}</div>
    <div class="desc-grid">
      <div class="desc-row"><span class="desc-label">构成：</span>${d.legs}</div>
      <div class="desc-row"><span class="desc-label">适用：</span>${d.outlook}</div>
      <div class="desc-row"><span class="desc-label">最大盈利：</span>${d.maxProfit}</div>
      <div class="desc-row"><span class="desc-label">最大亏损：</span>${d.maxLoss}</div>
      <div class="desc-row"><span class="desc-label">保证金：</span>${d.margin}</div>
      <div class="desc-row"><span class="desc-label">盈亏平衡：</span>${d.breakeven}</div>
    </div>
    <div style="margin-top:8px;color:var(--yellow);font-size:.73rem">💡 ${d.tips}</div>
  `;
}

const comboHeaders = {
  strangle: [
    {label:'Put行权价',key:'putStrike'},{label:'Call行权价',key:'callStrike'},
    {label:'到期日',key:'expiry'},{label:'天数',key:'days'},
    {label:'Put Bid',key:'putBid'},{label:'Call Bid',key:'callBid'},
    {label:'总权利金',key:'totalPremium'},{label:'安全区间',key:null},
    {label:'安全距离%(下/上)',key:'safetyMin'},{label:'盈亏平衡',key:null},
    {label:'60万U利润',key:'_profit'},
  ],
  straddle: [
    {label:'行权价',key:'strike'},{label:'到期日',key:'expiry'},{label:'天数',key:'days'},
    {label:'Put Bid',key:'putBid'},{label:'Call Bid',key:'callBid'},
    {label:'总权利金',key:'totalPremium'},{label:'时间价值',key:'totalTV'},
    {label:'盈亏平衡(下/上)',key:null},
    {label:'60万U利润',key:'_profit'},
  ],
  ironCondor: [
    {label:'买P',key:'buyPutStrike'},{label:'卖P',key:'sellPutStrike'},
    {label:'卖C',key:'sellCallStrike'},{label:'买C',key:'buyCallStrike'},
    {label:'到期日',key:'expiry'},{label:'天数',key:'days'},
    {label:'净权利金',key:'netPremium'},{label:'最大亏损',key:'maxLoss'},
    {label:'安全区间',key:'safetyMin'},{label:'60万U利润',key:'_profit'},
  ],
  bullPut: [
    {label:'卖P',key:'sellStrike'},{label:'买P',key:'buyStrike'},
    {label:'到期日',key:'expiry'},{label:'天数',key:'days'},
    {label:'净权利金',key:'netPremium'},{label:'最大亏损',key:'maxLoss'},
    {label:'盈亏平衡',key:'breakeven'},{label:'60万U利润',key:'_profit'},
  ],
  bearCall: [
    {label:'卖C',key:'sellStrike'},{label:'买C',key:'buyStrike'},
    {label:'到期日',key:'expiry'},{label:'天数',key:'days'},
    {label:'净权利金',key:'netPremium'},{label:'最大亏损',key:'maxLoss'},
    {label:'盈亏平衡',key:'breakeven'},{label:'60万U利润',key:'_profit'},
  ],
};

function renderCombo() {
  renderStrategyDesc();
  const groups = prepareLegs();

  // Filter by days
  const filtered = {};
  for (const [expiry, g] of Object.entries(groups)) {
    if (comboFilterDaysMax > 0 && (g.daysLeft < comboFilterDaysMin || g.daysLeft > comboFilterDaysMax)) continue;
    filtered[expiry] = g;
  }

  let combos;
  switch (currentStrategy) {
    case 'strangle': combos = genStrangle(filtered); break;
    case 'straddle': combos = genStraddle(filtered); break;
    case 'ironCondor': combos = genIronCondor(filtered); break;
    case 'bullPut': combos = genBullPut(filtered); break;
    case 'bearCall': combos = genBearCall(filtered); break;
    default: combos = [];
  }

  // Add _profit field for sorting
  const comboProfit = c => Math.round(c.apr * 600000 * Math.max(0.01, c.days) / 365);
  combos.forEach(c => { c._profit = comboProfit(c); });

  // Sort
  sortCombos(combos);
  cachedCombos = combos;

  const totalCount = combos.length;
  const truncated = combos.length > 200;
  combos = combos.slice(0, 200);

  // Stats
  $('#comboStatCount').textContent = totalCount;
  $('#comboStatBestApr').textContent = cachedCombos.length ? (cachedCombos.reduce((m, c) => Math.max(m, c.apr), 0) * 100).toFixed(1) + '%' : '—';
  const avgSafety = cachedCombos.length ? cachedCombos.reduce((s, c) => s + c.safetyMin, 0) / cachedCombos.length : 0;
  $('#comboStatAvgSafety').textContent = cachedCombos.length ? avgSafety.toFixed(1) + '%' : '—';

  // Thead
  renderComboThead();
  renderComboTbody(combos, truncated, totalCount);
}

function sortCombos(arr) {
  arr.sort((a, b) => {
    let va = a[comboSortKey], vb = b[comboSortKey];
    if (typeof va === 'string') { va = va.toLowerCase(); vb = vb.toLowerCase(); }
    if (va < vb) return comboSortAsc ? -1 : 1;
    if (va > vb) return comboSortAsc ? 1 : -1;
    return 0;
  });
}

function renderComboThead() {
  const headers = [{label:'组合年化',key:'apr'}, ...comboHeaders[currentStrategy]];
  $('#comboThead').innerHTML = '<tr>' + headers.map(h => {
    if (!h.key) return `<th>${h.label}</th>`;
    const arrow = comboSortKey === h.key ? (comboSortAsc ? ' ▲' : ' ▼') : '';
    return `<th data-combo-sort="${h.key}" aria-sort="${comboSortKey === h.key ? (comboSortAsc ? 'ascending' : 'descending') : 'none'}"><button type="button">${h.label}<span class="arrow" style="font-size:.65rem;margin-left:3px">${arrow}</span></button></th>`;
  }).join('') + '</tr>';
}

function renderComboTbody(combos, truncated, totalCount) {
  $('#comboTbody').innerHTML = combos.map(c => {
    const profitTd = `<td style="color:var(--yellow)">${c._profit > 0 ? '$' + c._profit.toLocaleString() : '—'}</td>`;
    switch (currentStrategy) {
      case 'strangle': return `<tr>
        <td class="yield-number">${(c.apr * 100).toFixed(1)}%</td>
        <td>${fmtStrike(c.putStrike)}</td>
        <td>${fmtStrike(c.callStrike)}</td>
        <td>${c.expiry}</td>
        <td>${Math.ceil(c.days)}天</td>
        <td>${c.putBid.toFixed(2)}</td>
        <td>${c.callBid.toFixed(2)}</td>
        <td style="color:var(--yellow)">${c.totalPremium.toFixed(2)}</td>
        <td>${fmtStrike(c.putStrike)} ~ ${fmtStrike(c.callStrike)}</td>
        <td style="color:var(--green)">${c.safetyLower.toFixed(1)}% / ${c.safetyUpper.toFixed(1)}%</td>
        <td style="color:var(--text2)">${fmtStrike(c.beLower)} ~ ${fmtStrike(c.beUpper)}</td>
        ${profitTd}
      </tr>`;
      case 'straddle': return `<tr>
        <td class="yield-number">${(c.apr * 100).toFixed(1)}%</td>
        <td>${fmtStrike(c.strike)}</td>
        <td>${c.expiry}</td>
        <td>${Math.ceil(c.days)}天</td>
        <td>${c.putBid.toFixed(2)}</td>
        <td>${c.callBid.toFixed(2)}</td>
        <td>${c.totalPremium.toFixed(2)}</td>
        <td style="color:var(--green)">${c.totalTV.toFixed(2)}</td>
        <td style="color:var(--text2)">${fmtStrike(c.beLower)} / ${fmtStrike(c.beUpper)}</td>
        ${profitTd}
      </tr>`;
      case 'ironCondor': return `<tr>
        <td class="yield-number">${(c.apr * 100).toFixed(1)}%</td>
        <td>${fmtStrike(c.buyPutStrike)}</td>
        <td>${fmtStrike(c.sellPutStrike)}</td>
        <td>${fmtStrike(c.sellCallStrike)}</td>
        <td>${fmtStrike(c.buyCallStrike)}</td>
        <td>${c.expiry}</td>
        <td>${Math.ceil(c.days)}天</td>
        <td style="color:var(--yellow)">${c.netPremium.toFixed(2)}</td>
        <td style="color:var(--red)">${c.maxLoss.toFixed(2)}</td>
        <td style="color:var(--green)">${fmtStrike(c.sellPutStrike)} ~ ${fmtStrike(c.sellCallStrike)}</td>
        ${profitTd}
      </tr>`;
      case 'bullPut': return `<tr>
        <td class="yield-number">${(c.apr * 100).toFixed(1)}%</td>
        <td>${fmtStrike(c.sellStrike)}</td>
        <td>${fmtStrike(c.buyStrike)}</td>
        <td>${c.expiry}</td>
        <td>${Math.ceil(c.days)}天</td>
        <td style="color:var(--yellow)">${c.netPremium.toFixed(2)}</td>
        <td style="color:var(--red)">${c.maxLoss.toFixed(2)}</td>
        <td style="color:var(--text2)">${fmtStrike(c.breakeven)}</td>
        ${profitTd}
      </tr>`;
      case 'bearCall': return `<tr>
        <td class="yield-number">${(c.apr * 100).toFixed(1)}%</td>
        <td>${fmtStrike(c.sellStrike)}</td>
        <td>${fmtStrike(c.buyStrike)}</td>
        <td>${c.expiry}</td>
        <td>${Math.ceil(c.days)}天</td>
        <td style="color:var(--yellow)">${c.netPremium.toFixed(2)}</td>
        <td style="color:var(--red)">${c.maxLoss.toFixed(2)}</td>
        <td style="color:var(--text2)">${fmtStrike(c.breakeven)}</td>
        ${profitTd}
      </tr>`;
      default: return '';
    }
  }).join('');

  const noteEl = $('#comboTruncateNote');
  if (!totalCount) {
    noteEl.style.display = '';
    noteEl.textContent = '当前条件下没有可比较的组合。';
  } else if (truncated) {
    noteEl.style.display = '';
    noteEl.textContent = `共 ${totalCount} 条组合，仅显示前 200 条（按当前排序）`;
  } else {
    noteEl.style.display = 'none';
  }
}

// ── Combo table header click sort ────────────────────────────────────────────
$('#comboThead').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-combo-sort]');
  if (!th) return;
  const key = th.dataset.comboSort;
  if (comboSortKey === key) {
    comboSortAsc = !comboSortAsc;
  } else {
    comboSortKey = key;
    comboSortAsc = (key === 'expiry' || key === 'days');
  }
  // Re-sort cached combos and re-render tbody only
  sortCombos(cachedCombos);
  const truncated = cachedCombos.length > 200;
  renderComboThead();
  renderComboTbody(cachedCombos.slice(0, 200), truncated, cachedCombos.length);
});

$('#posModal').addEventListener('click', function(e) {
  if (e.target === this) closeModal();
});

$('#posContent').addEventListener('click', event => {
  const button = event.target.closest('[data-remove-position]');
  if (button) deletePosition(button.dataset.removePosition);
});

function changePage(step) {
  contractPage += step;
  render();
  $('#optionsTable').parentElement.scrollTop = 0;
}
$('#prev').addEventListener('click', () => changePage(-1));
$('#next').addEventListener('click', () => changePage(1));
$('#retryCrypto').addEventListener('click', loadData);
function syncSelectionLabels() {
  for (const button of $$('.pill-group .pill, .tab-bar .tab-btn, #btnAuto')) {
    button.setAttribute('aria-pressed', String(button.classList.contains('active')));
  }
}
syncSelectionLabels();
document.addEventListener('click', event => {
  if (event.target.closest('.pill-group, .tab-bar, #btnAuto')) syncSelectionLabels();
});
loadData();
