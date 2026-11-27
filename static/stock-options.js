'use strict';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = value => Number.isFinite(value) ? '$' + value.toLocaleString('en-US', {minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
const pct = value => Number.isFinite(value) ? (value * 100).toFixed(2) + '%' : '—';
const num = value => Number.isFinite(value) ? value.toLocaleString('en-US',{maximumFractionDigits:2}) : '—';
const PAGE_SIZE = 25, STOCK_PAGE_SIZE = 12;
let stocks = [], selected = 'MSTR', strategy = 'PUT', ranking = null, detailVersion = 0;
let stockPage = 0, page = 0, view = [];
let favorites;
try { const saved = JSON.parse(localStorage.getItem('equityFavorites') || '["MSTR"]'); favorites = new Set(Array.isArray(saved) ? saved.filter(x=>typeof x==='string') : ['MSTR']); }
catch { favorites = new Set(['MSTR']); }

async function api(action, params = {}, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, {once:true});
  const timeout = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch('/api/stock-options/' + action + '?' + new URLSearchParams(params), {signal:controller.signal});
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || '行情读取失败，请稍后重试。');
    return result;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('读取行情超时，请点击刷新重试。');
    throw error;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', cancel); }
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').className = error ? 'error' : '';
}

function renderStocks() {
  const query = $('search').value.trim().toLowerCase(), type = $('assetType').value;
  const filtered = stocks.filter(s => (type === 'ALL' || s.type === type) &&
    (!$('favoritesOnly').checked || favorites.has(s.symbol)) &&
    (s.symbol + ' ' + s.name).toLowerCase().includes(query));
  filtered.sort((a,b) => Number(favorites.has(b.symbol)) - Number(favorites.has(a.symbol)) || a.symbol.localeCompare(b.symbol));
  const pages = Math.max(1, Math.ceil(filtered.length / STOCK_PAGE_SIZE));
  stockPage = Math.min(stockPage, pages - 1);
  $('stocks').innerHTML = filtered.slice(stockPage * STOCK_PAGE_SIZE, (stockPage + 1) * STOCK_PAGE_SIZE)
    .map(s => `<button class="stock-item" data-stock="${esc(s.symbol)}" aria-pressed="${selected===s.symbol}"><strong>${esc(s.symbol)}${favorites.has(s.symbol)?' · 已关注':''}</strong><span>${esc(s.name)}</span></button>`).join('') || '<p class="muted small">没有匹配的股票，可修改搜索或筛选条件。</p>';
  $('stockPage').textContent = `${stockPage+1} / ${pages} · ${filtered.length} 项`;
  $('stockPrev').disabled = stockPage === 0; $('stockNext').disabled = stockPage >= pages - 1;
  $('favorite').textContent = favorites.has(selected) ? '已关注' : '关注';
  $('favorite').title = favorites.has(selected) ? '取消关注 ' + selected : '关注 ' + selected;
  $('favorite').setAttribute('aria-pressed', String(favorites.has(selected)));
}

async function loadCatalog() {
  $('retryCatalog').disabled = true;
  try {
    const result = await api('catalog');
    stocks = result.symbols;
    $('catalogCount').textContent = `${stocks.filter(x=>x.type==='STOCK').length} 只股票 · ${stocks.filter(x=>x.type==='ETF').length} 只 ETF`;
    renderStocks();
    if (!stocks.length) status('目录当前没有可用期权标的。');
    if (!ranking && stocks.length) {
      const requested = new URLSearchParams(location.search).get('symbol');
      await selectStock(stocks.some(x=>x.symbol===requested)?requested:stocks.some(x=>x.symbol==='MSTR')?'MSTR':stocks[0].symbol);
    }
  } catch (error) { $('catalogCount').textContent = '目录加载失败，请重载目录。'; if (!ranking) status(error.message, true); }
  finally { $('retryCatalog').disabled = false; }
}

function seriesKey(expiry) {
  return expiry.expirationDate + '/' + expiry.rootSymbol;
}

async function selectStock(symbol, keepExpiry = false) {
  const previousExpiry = keepExpiry ? $('expiration').value : 'all';
  ranking?.controller.abort();
  const run = {
    controller: new AbortController(), expirations: [], chains: new Map(),
    failures: new Map(), overview: null, loading: true, error: ''
  };
  ranking = run;
  selected = symbol;
  page = 0;
  ++detailVersion;
  $('detail').close();
  $('catalogDialog').close();
  const stock = stocks.find(item => item.symbol === symbol);
  if (stock && $('assetType').value !== 'ALL') $('assetType').value = stock.type;
  $('stockTitle').textContent = symbol;
  $('stockName').textContent = stock?.name || '';
  $('chooseStock').setAttribute('aria-label', symbol + '，选择股票');
  $('official').href = 'https://www.binance.com/en/stocks/options/' + encodeURIComponent(stock?.assetCode || 'EQ_' + symbol);
  history.replaceState(null, '', '/stock-options?symbol=' + encodeURIComponent(symbol));
  $('expiration').disabled = true;
  $('expiration').innerHTML = '<option value="all">全部到期日</option>';
  $('spot').textContent = '—';
  $('market').textContent = '';
  $('fetchedAt').textContent = '';
  renderStocks();
  renderRanking();
  try {
    const info = await api('overview', {symbol}, run.controller.signal);
    if (ranking !== run) return;
    run.overview = info;
    run.expirations = Array.from(new Map(info.expirations.map(e => [seriesKey(e), e])).values())
      .sort((a, b) => a.expirationDate.localeCompare(b.expirationDate));
    $('spot').textContent = money(info.price);
    for (const expiry of run.expirations) {
      const adjusted = expiry.rootSymbol !== symbol ? ' · ' + expiry.rootSymbol : '';
      $('expiration').add(new Option(expiry.expirationDate + adjusted, seriesKey(expiry)));
    }
    if (run.expirations.some(e => seriesKey(e) === previousExpiry)) $('expiration').value = previousExpiry;
    $('expiration').disabled = !run.expirations.length;
    await loadExpirations(run, run.expirations);
  } catch (error) {
    if (ranking !== run) return;
    run.error = error.message;
    run.loading = false;
    renderRanking();
  }
}

async function loadExpirations(run, expirations) {
  const todayET = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  // Start with one later-dated standard series for APR, then cover nearby expiries.
  const queue = expirations.slice();
  const first = queue.findIndex(e => e.rootSymbol === selected && e.expirationDate > todayET);
  if (first > 0) queue.unshift(queue.splice(first, 1)[0]);
  run.loading = true;
  renderRanking();
  async function worker() {
    while (ranking === run && queue.length) {
      // Load an explicitly selected series first, including changes made while the list is loading.
      const index = queue.findIndex(e => seriesKey(e) === $('expiration').value);
      const [expiry] = queue.splice(Math.max(0, index), 1);
      const key = seriesKey(expiry);
      try {
        const result = await api('chain', {
          symbol: selected, expiration: expiry.expirationDate, root: expiry.rootSymbol
        }, run.controller.signal);
        if (ranking !== run) return;
        run.chains.set(key, result);
        run.failures.delete(key);
      } catch (error) {
        if (ranking !== run) return;
        run.failures.set(key, error.message);
      }
      renderRanking();
    }
  }
  await Promise.all([worker(), worker()]);
  if (ranking !== run) return;
  run.loading = false;
  renderRanking();
}

function renderRanking() {
  const run = ranking;
  if (!run) return;
  const total = run.expirations.length;
  const failed = run.failures.size;
  const loaded = run.chains.size;
  let message = '正在读取到期日…';
  if (run.error) message = run.error;
  else if (total) {
    message = '已载入 ' + loaded + '/' + total + ' 个到期系列';
    if (run.loading) message += ' · 正在更新排行…';
    else if (failed) message += ' · ' + failed + ' 个读取失败';
    const missing = Array.from(run.chains.values()).reduce((sum, chain) => sum + chain.missingCount, 0);
    if (missing) message += ' · ' + missing + ' 份合约缺报价';
  } else if (!run.loading) message = '当前标的暂无可用到期日。';
  status(message, !!run.error || (!run.loading && failed > 0));
  $('retryFailed').hidden = run.loading || !failed;
  $('refresh').disabled = run.loading;

  if (loaded) {
    const chains = Array.from(run.chains.values());
    const newest = chains.reduce((a, b) => a.fetchedAt >= b.fetchedAt ? a : b);
    const earliest = Math.min(...chains.map(c => c.fetchedAt));
    const time = ms => new Date(ms).toLocaleTimeString('zh-CN', {hour12:false});
    const start = time(earliest), end = time(newest.fetchedAt);
    $('fetchedAt').textContent = '本地读取 ' + (start === end ? end : start + '–' + end);
    const phase = newest.market.phase;
    $('market').textContent = phase === 'MARKET_OPEN' ? '常规交易时段 ·' :
      phase === 'UNKNOWN' ? '交易时段未知 · 报价快照 ·' : '非交易时段 · 报价快照 ·';
  }
  renderRows();
}

function inTerm(days, term) {
  if (term === 'all') return true;
  if (days === null || days <= 0) return false;
  if (term === 'week') return days <= 7;
  if (term === 'month') return days > 7 && days <= 30;
  return days > 30;
}

function renderRows() {
  const fee = $('fee').valueAsNumber;
  const feeValid = Number.isFinite(fee) && fee >= 0;
  $('fee').setCustomValidity(feeValid ? '' : '请输入不小于 0 的费用。');
  $('fee').setAttribute('aria-invalid', String(!feeValid));
  const term = $('term').value, expiry = $('expiration').value;
  const now = Date.now();
  view = [];
  if (ranking && feeValid) {
    for (const [key, chain] of ranking.chains) {
      if (expiry !== 'all' && key !== expiry) continue;
      for (const row of chain.rows) {
        if (row.type !== strategy) continue;
        const calc = EquityMath.calculate(row, ranking.overview.price, fee, now);
        if (!inTerm(calc.days, term) || ($('otmOnly').checked && !(calc.otm > 0)) ||
            ($('bidOnly').checked && !calc.eligible)) continue;
        view.push({...row, calc, expiration: chain.expiration});
      }
    }
  }
  const sort = $('sort').value;
  view.sort((a, b) => {
    const distance = Math.abs(a.calc.otm ?? Infinity) - Math.abs(b.calc.otm ?? Infinity);
    if (sort === 'distance') return distance || a.expiration.localeCompare(b.expiration);
    if (sort === 'strike') return (a.strike ?? Infinity) - (b.strike ?? Infinity) || a.expiration.localeCompare(b.expiration);
    return ((b.calc[sort] ?? -Infinity) - (a.calc[sort] ?? -Infinity)) ||
      distance || a.expiration.localeCompare(b.expiration) || a.symbol.localeCompare(b.symbol);
  });
  const pages = Math.max(1, Math.ceil(view.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  $('rows').innerHTML = view.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => {
    const c = row.calc;
    const tone = c.apr > 0 ? ' positive' : c.apr < 0 ? ' negative' : '';
    const days = c.days === null ? '—' : c.days <= 0 ? '已到期' : c.days < 1 ? '不足 1 天' : num(c.days) + ' 天';
    const distance = c.otm === null ? '—' : pct(Math.abs(c.otm)) + (c.otm > 0 ? ' 虚值' : c.otm < 0 ? ' 实值' : ' 平值');
    return `<tr>
      <td><strong class="apr${tone}">${pct(c.apr)}</strong></td>
      <td>${pct(c.yield)}</td>
      <td>${esc(row.expiration)}<span>${days}</span></td>
      <td><button class="strike" data-detail="${esc(row.symbol)}" aria-label="${esc(row.symbol)} 合约详情">${money(row.strike)}</button>
        <span>${distance}${row.adjusted ? ' · 调整' : ''}</span></td>
      <td class="extra">${money(c.net)}</td>
      <td class="extra">${money(c.capital)}<span>${row.type === 'CALL' ? num(row.multiplier) + ' 股市值' : '现金担保'}</span></td>
      <td class="extra">${money(row.bid)} / ${money(row.ask)}</td>
    </tr>`;
  }).join('');
  const scope = [$('otmOnly').checked ? '仅虚值' : '全部行权价'];
  if ($('bidOnly').checked) scope.push('有效报价');
  if (expiry !== 'all') scope.push($('expiration').selectedOptions[0].textContent);
  $('resultCount').textContent = view.length + ' 个合约 · ' + scope.join(' · ');
  $('empty').hidden = view.length > 0;
  let empty = '当前条件没有合约，可调整期限或筛选条件。';
  if (!feeValid) empty = '请输入有效的每张开仓费用（不小于 0）。';
  else if (ranking?.error || (ranking?.failures.size && (!ranking.chains.size || ranking.failures.has(expiry))))
    empty = '行情读取失败，可重试。';
  else if (ranking?.loading) empty = '正在读取符合条件的合约…';
  $('empty').textContent = empty;
  $('rowPager').hidden = pages <= 1;
  $('page').textContent = (page + 1) + ' / ' + pages;
  $('prev').disabled = page === 0;
  $('next').disabled = page >= pages - 1;
}

async function showDetail(optionSymbol) {
  const row=view.find(r=>r.symbol===optionSymbol); if(!row) return;
  const version=++detailVersion;
  const c=row.calc;
  $('detailBody').innerHTML=`<h3>${esc(optionSymbol)}</h3><dl>
    <dt>策略 / 到期日</dt><dd>${row.type} · ${esc(row.expiration)}</dd>
    <dt>单利年化 / 期间收益率</dt><dd>${pct(c.apr)} / ${pct(c.yield)}</dd>
    <dt>行权价 / 占用资金</dt><dd>${money(row.strike)} / ${money(c.capital)}</dd>
    <dt>Bid / Ask</dt><dd>${money(row.bid)} / ${money(row.ask)}</dd>
    <dt>买量 / 卖量</dt><dd>${num(row.bidSize)} / ${num(row.askSize)}</dd>
    <dt>IV / Delta</dt><dd>${pct(row.iv)} / ${num(row.delta)}</dd>
    <dt>剩余时间</dt><dd>${num(c.days)} 天</dd><dt>每张毛权利金</dt><dd>${money(c.premium)}</dd>
    <dt>每张净权利金（估算）</dt><dd>${money(c.net)}</dd><dt>${row.type==='PUT'?'接股盈亏平衡价':'持股组合盈亏平衡价'}</dt><dd>${money(c.breakeven)}</dd>
    ${row.type==='CALL'?`<dt>被行权总收益率</dt><dd>${pct(c.assignedReturn)}</dd>`:''}
    <dt>成交量 / 持仓量</dt><dd>${num(row.volume)} / ${num(row.openInterest)}</dd></dl>
    <p class="small muted">${row.type==='CALL'?'持股收益按当前参考市值计算，不是你的历史成本。被行权总收益包含股票价差与净权利金。':'现金担保金额不扣除待收权利金。被指派时需按行权价买入股票。'}</p>
    <p id="contractCheck" class="notice">正在核对币安合约规则…</p>`;
  $('detail').showModal();
  try {
    const result=await api('contract',{symbol:selected,contract:optionSymbol});
    if(version!==detailVersion) return;
    const contract=result.contract;
    const standard=!row.adjusted && contract.rs===selected && contract.deliverables?.length===1 && contract.deliverables[0].type==='EQUITY' && contract.deliverables[0].symbol===selected && Number(contract.deliverables[0].amount)===row.multiplier;
    $('contractCheck').textContent = `合约乘数 ${contract.mul}；交割：${(contract.deliverables||[]).map(x=>`${x.amount} ${x.symbol || x.type}`).join(' + ')}。` +
      (!standard?'调整合约或非标准交割：请在币安核对，勿套用标准合约收益。':contract.olc?'该合约仅限平仓，不可新开仓。':'标准股票交割合约。临近到期可能进入仅限平仓，实际可卖数量及开仓状态以币安为准。');
  } catch(error) { if(version===detailVersion) $('contractCheck').textContent='合约规则核对失败：'+error.message; }
}

$('stocks').addEventListener('click',e=>{const b=e.target.closest('[data-stock]'); if(b) selectStock(b.dataset.stock);});
$('rows').addEventListener('click',e=>{const b=e.target.closest('[data-detail]'); if(b) showDetail(b.dataset.detail);});
for(const id of ['search','assetType','favoritesOnly']) $(id).addEventListener(id==='search'?'input':'change',()=>{stockPage=0;renderStocks();});
for(const id of ['term','expiration','otmOnly','bidOnly','sort','fee']) $(id).addEventListener(id==='fee'?'input':'change',()=>{page=0;renderRows();});
$('favorite').addEventListener('click',()=>{favorites.has(selected)?favorites.delete(selected):favorites.add(selected);try{localStorage.setItem('equityFavorites',JSON.stringify([...favorites]));}catch{status('浏览器无法保存关注列表，本次会话仍可使用。');}renderStocks();});
$('chooseStock').addEventListener('click', () => { $('catalogDialog').showModal(); $('search').focus(); });
$('closeCatalog').addEventListener('click', () => $('catalogDialog').close());
$('strategy').addEventListener('click', event => {
  const button = event.target.closest('[data-strategy]');
  if (!button) return;
  strategy = button.dataset.strategy;
  for (const option of $('strategy').querySelectorAll('button')) {
    option.setAttribute('aria-pressed', String(option === button));
  }
  page = 0;
  renderRows();
});
$('refresh').addEventListener('click', () => stocks.length ? selectStock(selected, true) : loadCatalog());
$('retryFailed').addEventListener('click', () => {
  if (ranking && !ranking.loading) {
    loadExpirations(ranking, ranking.expirations.filter(e => ranking.failures.has(seriesKey(e))));
  }
});
$('retryCatalog').addEventListener('click',loadCatalog);
$('stockPrev').addEventListener('click',()=>{stockPage--;renderStocks();});
$('stockNext').addEventListener('click',()=>{stockPage++;renderStocks();});
$('prev').addEventListener('click',()=>{page--;renderRows();});
$('next').addEventListener('click',()=>{page++;renderRows();});
$('closeDetail').addEventListener('click',()=>{$('detail').close();++detailVersion;});
$('detail').addEventListener('cancel',()=>{++detailVersion;});
setInterval(()=>{if(!document.hidden) loadCatalog();},3600000);
loadCatalog();
