let latestData = null;
let finePollTimer = null;
let finePollAttempts = 0;
let analysisRequestId = 0;
const MAX_FINE_POLL_ATTEMPTS = 400;

const $ = id => document.getElementById(id);
const fmt = (value, digits=2) => Number(value).toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
const pct = (value, digits=2) => `${fmt(Number(value)*100,digits)}%`;
const gapPct = value => `${Number(value*100).toLocaleString('en-US',{minimumFractionDigits:1,maximumFractionDigits:2})}%`;
const money = (value, digits=2) => `${fmt(value,digits)} USDT`;
const dailyMoney = (value, digits=2) => `${fmt(value,digits)} USDT / 天`;
const comparisonScore = (value, digits=2) => `${fmt(value,digits)} 分`;
const safe = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const chinaTime = value => value ? new Date(value).toLocaleString('zh-CN',{
  timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'
}) : '—';

function setStatus(type, message){
  $('status').className = `status-bar ${type}`;
  $('gridRetry').hidden = type !== 'err';
  $('status').innerHTML = `<span class="dot"></span><span>${safe(message)}</span>`;
}

function price(value, data){
  return fmt(value, data.contractRules.priceDecimals);
}

function quantity(value, data){
  return fmt(value, data.contractRules.quantityDecimals);
}

function profitRange(row){
  return `${pct(row.profitGridMin,3)} – ${pct(row.profitGridMax,3)}`;
}

function friendlyMode(trend){
  if(trend.level === 'avoid') return '暂不建议开网格';
  if(trend.level === 'caution') return '可以尝试，需谨慎';
  return '适合中性网格';
}

function pathMethodLabel(method){
  if(method === 'aggTrades') return '完整成交路径';
  if(method === 'aggTradesWith1mTail') return '成交路径 + 分钟尾部补齐';
  return '1 分钟收盘保守路径';
}

function configureLeverage(maxLeverage){
  const select = $('leverage');
  const limit = Math.max(1,Number(maxLeverage)||1);
  if(Number(select.dataset.max) === limit) return;
  const current = Math.min(limit,Math.max(1,Number(select.value)||1));
  select.innerHTML = Array.from({length:limit},(_,index)=>{
    const value=index+1;
    return `<option value="${value}">${value} 倍</option>`;
  }).join('');
  select.value = String(current);
  select.dataset.max = String(limit);
  $('leverageHint').textContent = `可选 1 至 ${limit} 倍；实际可用倍数还会受币安名义金额档位限制`;
}

function renderFinePath(data){
  const coverage = data.dataCoverage;
  const banner = $('pathBanner');
  const progress = Math.max(0,Math.min(1,Number(coverage.finePathProgress)||0));
  $('pathProgress').setAttribute('aria-valuenow',String(Math.round(progress*100)));
  $('pathProgress').querySelector('span').style.width = `${Math.round(progress*100)}%`;

  if(coverage.finePathUsed){
    const refreshFailed = coverage.finePathRefreshFailed;
    banner.className = `path-banner ${refreshFailed ? 'error' : coverage.finePathStatus === 'refreshing' ? 'refreshing' : 'ready'}`;
    $('pathTitle').textContent = refreshFailed
      ? '24 小时精细成交路径已启用，最近一次增量更新暂未成功'
      : coverage.finePathStatus === 'refreshing' ? '24 小时精细成交路径已启用，正在增量更新' : '24 小时精细成交路径已完整启用';
    const archiveSource = coverage.finePathArchiveDay ? `，其中 ${coverage.finePathArchiveDay} 使用币安官方日归档` : '';
    const refreshNote = refreshFailed ? '；当前继续使用最近一次完整路径，稍后会自动重试' : '';
    $('pathDetail').textContent = `已读取 ${fmt(coverage.finePathTradeCount,0)} 笔聚合成交${archiveSource}；当前推荐已使用这条路径${refreshNote}。`;
    $('pathProgress').setAttribute('aria-valuenow','100');
    $('pathProgress').querySelector('span').style.width = '100%';
    clearTimeout(finePollTimer);
    return;
  }
  if(coverage.finePathStatus === 'error'){
    banner.className = 'path-banner error';
    $('pathTitle').textContent = '精细成交路径暂时未能完成';
    $('pathDetail').textContent = '当前结果使用 7 天 1 分钟收盘路径保守测算，稍后再次更新即可重试。';
    clearTimeout(finePollTimer);
    return;
  }
  banner.className = 'path-banner loading';
  $('pathTitle').textContent = `正在准备 24 小时精细成交路径（${Math.round(progress*100)}%）`;
  const waitNote = data.contractRules.assetClass === 'crypto'
    ? 'BTC、ETH 成交更密集，首次准备精细路径会明显更久'
    : '首次需要按官方限频逐页读取';
  $('pathDetail').textContent = `${waitNote}，当前先显示透明的保守结果；已读取 ${fmt(coverage.finePathTradeCount,0)} 笔。`;
}

function scheduleFinePathPoll(data){
  clearTimeout(finePollTimer);
  const coverage = data.dataCoverage;
  if(coverage.finePathUsed || coverage.finePathStatus === 'error' || finePollAttempts >= MAX_FINE_POLL_ATTEMPTS) return;
  if(coverage.finePathStatus === 'loading' || coverage.finePathStatus === 'refreshing'){
    finePollTimer = setTimeout(()=>{finePollAttempts += 1;analyze(true)},8000);
  }
}

function render(data){
  latestData = data;
  const rec = data.recommendation;
  const steady = data.steadyAlternative;
  const market = data.market;
  const trend = data.trend;
  const assumptions = data.assumptions;
  const baseAsset = data.contractRules.baseAsset;
  const manualRange = data.selection.rangeSelectionMode === 'manual';
  const rangeLabel = `上下 ±${fmt(rec.rangeRate*100,0)}%`;
  configureLeverage(data.contractRules.maxLeverage);

  $('officialLink').href = data.officialManualUrl;
  $('statMark').textContent = price(market.markPrice,data);
  $('statBidAsk').textContent = `买一价 ${price(market.bid,data)} / 卖一价 ${price(market.ask,data)}`;
  $('statEr24').textContent = pct(trend.er24h,1);
  $('statEr7d').textContent = pct(trend.er7d,1);
  $('statMode').textContent = friendlyMode(trend);
  $('statMode').className = `value ${trend.level === 'avoid' ? 'red' : trend.level === 'caution' ? 'yellow' : 'green'}`;
  $('statState').textContent = trend.level === 'avoid' ? '单边趋势较明显' : trend.level === 'caution' ? '震荡和趋势并存' : '价格以震荡为主';
  $('statGap').textContent = gapPct(rec.targetGapRate);
  $('statProfit').textContent = `扣除手续费后，每格 ${profitRange(rec)}`;
  $('statSpread').textContent = pct(market.spreadRate,4);

  $('recLower').textContent = price(rec.lower,data);
  $('recUpper').textContent = price(rec.upper,data);
  $('recGrids').textContent = rec.numberOfGrids;
  $('recQty').textContent = `${quantity(rec.quantityPerOrder,data)} ${baseAsset}`;
  $('recDailyTrips').textContent = fmt(rec.averageRoundTripsPerDay,1);
  $('recLatestTrips').textContent = fmt(rec.latest24hRoundTrips,0);
  $('recLatestMethod').textContent = pathMethodLabel(rec.latest24hPathMethod);
  $('recScore').textContent = dailyMoney(rec.dailyHarvestScore,2);
  $('recRisk').textContent = `${rec.riskBreaches} / ${rec.riskSamples}（${pct(rec.outOfRangeRisk,1)}）`;
  $('recRisk').className = 'value blue';
  $('reason').textContent = rec.reason;
  $('recommendationTitle').textContent = manualRange ? '所选区间的收益优先建议' : '收益优先建议';
  $('recommendationBasis').textContent = manualRange ? `已固定当前价${rangeLabel}` : '按历史网格利润估算选择';
  $('gapSectionNote').textContent = `在当前价${rangeLabel}的区间内，比较 0.05% 至 1.20%，每 0.05% 一档`;
  $('rankingSectionNote').textContent = manualRange
    ? `只排列当前价${rangeLabel}区间内的组合；资金费率不参与计算`
    : '按历史日均网格利润估算排序；资金费率不参与计算';
  $('steadyValues').textContent = `区间上下 ±${fmt(steady.rangeRate*100,0)}% · 每格约 ${gapPct(steady.targetGapRate)} · ${steady.numberOfGrids} 格`;
  $('steadyReason').textContent = steady.reason;

  $('mSymbol').textContent = `${data.symbol} 永续`;
  $('mMode').textContent = rec.mode === '不建议开网格' ? '仅供观察 · 暂不创建' : '手动 · 中性';
  $('mMode').className = `badge${rec.mode === '不建议开网格' ? ' off' : ''}`;
  $('mLower').textContent = price(rec.lower,data);
  $('mUpper').textContent = price(rec.upper,data);
  $('mGrids').textContent = rec.numberOfGrids;
  $('mProfit').textContent = profitRange(rec);
  $('mInvestment').textContent = money(assumptions.investment,2);
  $('mLeverage').textContent = `${assumptions.leverage} 倍`;
  $('mQty').textContent = `${quantity(rec.quantityPerOrder,data)} ${baseAsset}`;
  $('mTotal').textContent = money(rec.estimatedTotalInvestment,2);
  renderFinePath(data);

  $('gapBody').innerHTML = data.gapAnalysis.map(row => `
    <tr class="${row.targetGapRate === rec.targetGapRate ? 'best' : ''}">
      <td>${gapPct(row.targetGapRate)}</td><td>${pct(row.actualGapAtMark,3)}</td><td>${row.numberOfGrids}</td>
      <td>${fmt(row.averageRoundTripsPerDay,1)}</td><td>${fmt(row.totalRoundTrips,0)}</td>
      <td>${pct(row.averageUtilization,1)}</td><td>${profitRange(row)}</td>
      <td>${quantity(row.quantityPerOrder,data)} ${safe(baseAsset)}</td><td>${dailyMoney(row.dailyHarvestScore,2)}</td>
      <td>${comparisonScore(row.riskAdjustedScore,2)}</td>
    </tr>`).join('');

  $('rangeBody').innerHTML = data.rangeAnalysis.map(row => `
    <tr class="${row.rangeRate === rec.rangeRate ? 'best' : ''}">
      <td>±${fmt(row.rangeRate*100,0)}%</td><td>${price(row.lower,data)} / ${price(row.upper,data)}</td>
      <td>${gapPct(row.targetGapRate)}</td><td>${row.numberOfGrids}</td><td>${fmt(row.averageRoundTripsPerDay,1)}</td>
      <td>${pct(row.averageUtilization,1)}</td><td>${row.riskBreaches} / ${row.riskSamples}（${pct(row.outOfRangeRisk,1)}）</td>
      <td>${dailyMoney(row.dailyHarvestScore,2)}</td><td>${comparisonScore(row.riskAdjustedScore,2)}</td>
    </tr>`).join('');

  $('dailyBody').innerHTML = rec.days.map(row => `
    <tr><td>${safe(chinaTime(row.windowStart))}</td><td>${fmt(row.roundTrips,0)}</td><td>${pathMethodLabel(row.pathMethod)}</td><td>${pct(row.utilization,1)}</td>
    <td class="${row.breached ? 'yes' : 'no'}">${row.breached ? '是' : '否'}</td></tr>`).join('');

  $('rankBody').innerHTML = data.rankings.map((row,index) => `
    <tr class="${index === 0 ? 'best' : ''}"><td>${index+1}</td><td>±${fmt(row.rangeRate*100,0)}%</td>
    <td>${gapPct(row.targetGapRate)}</td><td>${price(row.lower,data)} / ${price(row.upper,data)}</td>
    <td>${row.numberOfGrids}</td><td>${fmt(row.averageRoundTripsPerDay,1)}</td><td>${profitRange(row)}</td>
    <td>${dailyMoney(row.dailyHarvestScore,2)}</td><td>${money(row.total7dHarvestScore,2)}</td><td>${comparisonScore(row.riskAdjustedScore,2)}</td></tr>`).join('');

  const coverage = data.dataCoverage;
  const fineDescription = coverage.finePathUsed
    ? `最近一个窗口已使用 ${fmt(coverage.finePathTradeCount,0)} 笔聚合成交；已完成日期来自币安官方日归档，当日数据来自公开 REST 接口增量，其余窗口使用 1 分钟收盘路径作保守参照。`
    : `精细成交路径尚未完成，当前七个窗口均使用 1 分钟收盘路径作保守参照。`;
  $('dataNote').innerHTML = `<b>行情数据：</b>使用币安官方公开合约接口，完整读取 ${fmt(coverage.klineCount,0)} 根 1 分钟价格数据，`+
    `覆盖北京时间 ${safe(chinaTime(coverage.from))} 至 ${safe(chinaTime(coverage.to))}，数据完整度 ${pct(coverage.completeness,2)}。`+
    `分析时拆成 ${coverage.dailyWindows} 个独立的 24 小时窗口。${fineDescription}<br>`+
    `<b>合约最小单位：</b>价格最小变动 ${data.contractRules.tickSize} USDT；下单数量最小变动 ${data.contractRules.stepSize} ${safe(baseAsset)}；`+
    `最小数量 ${data.contractRules.minQty} ${safe(baseAsset)}；最小名义金额 ${data.contractRules.minNotional} USDT。`+
    `<br><b>资金、数量与杠杆：</b>每单数量和总投入是按等额名义资金、当前标记价格及合约精度得到的模型估算；杠杆基础上限来自合约配置，但实际可用倍数还受币安名义金额档位限制，最终以币安创建页面为准。`;

  $('results').classList.remove('hidden');
  scheduleFinePathPoll(data);
}

async function analyze(background=false){
  const requestId = ++analysisRequestId;
  const investment = Number($('investment').value);
  const leverage = Number($('leverage').value);
  const feeBps = $('feeBps').valueAsNumber;
  const rangeRate = $('rangeRate').value;
  $('gridInstrument').textContent = $('symbol').value;
  const maxLeverage = Number($('leverage').dataset.max || 10);
  if(!Number.isFinite(investment) || investment <= 0){setStatus('err','投入保证金必须大于 0');return}
  if(!Number.isInteger(leverage) || leverage < 1 || leverage > maxLeverage){setStatus('err',`杠杆倍数必须在 1 至 ${maxLeverage} 倍之间`);return}
  if(!Number.isFinite(feeBps) || feeBps < 0 || feeBps >= 100){setStatus('err','单边手续费必须在 0（含）至 100（不含）个基点之间');return}

  if(!background){
    clearTimeout(finePollTimer);
    finePollAttempts = 0;
    $('analyzeBtn').disabled = true;
    $('copyBtn').disabled = true;
    $('results').setAttribute('aria-busy','true');
    setStatus('loading',`正在读取并分析 ${$('symbol').value} 最近 7 天行情，通常需要几秒…`);
  }
  try{
    const params = new URLSearchParams({symbol:$('symbol').value,investment:String(investment),leverage:String(leverage),feeBps:String(feeBps)});
    if(rangeRate) params.set('rangeRate',rangeRate);
    const response = await fetch(`/api/grid-optimize?${params}`);
    const payload = await response.json();
    if(!response.ok || !payload.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if(requestId !== analysisRequestId) return;
    render(payload.data);
    const coverage = payload.data.dataCoverage;
    const pathState = coverage.finePathUsed
      ? coverage.finePathRefreshFailed ? '精细路径已启用，最近一次增量更新暂未成功' : '24 小时精细成交路径已启用'
      : '精细成交路径准备中，暂用保守结果';
    const staleState = coverage.marketDataStale ? ' · 当前使用最近一次可用行情' : '';
    setStatus('ok',`测算完成 · ${pathState} · 更新时间（北京时间）${chinaTime(payload.data.generatedAt)}${staleState}`);
  }catch(error){
    console.error(error);
    if(requestId !== analysisRequestId) return;
    if(!background){
      setStatus('err','暂时无法获取最新行情，请稍后再试');
    }else if(finePollAttempts < MAX_FINE_POLL_ATTEMPTS){
      finePollTimer = setTimeout(()=>{finePollAttempts += 1;analyze(true)},8000);
    }
  }finally{
    if(!background && requestId === analysisRequestId){
      $('analyzeBtn').disabled = false;
      $('copyBtn').disabled = !latestData;
      $('results').setAttribute('aria-busy','false');
    }
  }
}

$('gridRetry').addEventListener('click', () => {
  document.querySelector('.grid-controls').open = true;
  analyze(false);
});
for (const id of ['investment', 'leverage', 'rangeRate', 'feeBps']) {
  $(id).addEventListener('input', () => {
    ++analysisRequestId;
    clearTimeout(finePollTimer);
    latestData = null;
    $('results').classList.add('hidden');
    $('copyBtn').disabled = true;
    $('analyzeBtn').disabled = false;
    $('results').setAttribute('aria-busy', 'false');
    setStatus('pending', '测算条件已修改，请更新结果。');
  });
}
$('analyzeBtn').addEventListener('click',()=>analyze(false));
$('symbol').addEventListener('change',()=>{
  const option = $('symbol').selectedOptions[0];
  configureLeverage(Number(option?.dataset.maxLeverage)||10);
  latestData = null;
  $('results').classList.add('hidden');
  analyze(false);
});
$('copyBtn').addEventListener('click',async()=>{
  if(!latestData) return;
  const d=latestData,r=d.recommendation,a=d.assumptions;
  const baseAsset=d.contractRules.baseAsset;
  const text=[
    `交易标的（Symbol）：${d.symbol} 永续`,`当前建议：${friendlyMode(d.trend)}`,
    `创建方式：手动（Manual）`,`方向：中性（Neutral）`,`网格类型：等差（Arithmetic）`,
    `价格区间宽度：当前价上下 ±${fmt(r.rangeRate*100,0)}%`,
    `价格下限（Lower）：${price(r.lower,d)}`,`价格上限（Upper）：${price(r.upper,d)}`,
    `网格数量（Number of Grids）：${r.numberOfGrids}`,`每格净利润率：${profitRange(r)}`,
    `投入保证金：${fmt(a.investment,2)} USDT`,`杠杆倍数：${a.leverage}x`,
    `可用余额（Available）：未连接账户`,
    `每单数量（Qty/Order，模型估算）：${quantity(r.quantityPerOrder,d)} ${baseAsset}`,
    `总投入（Total Investment，模型估算）：${fmt(r.estimatedTotalInvestment,2)} USDT`,
    `预计强平价（多）：需账户状态`,`预计强平价（空）：需账户状态`,`保证金模式：全仓（Cross）`,
    `跟随上移：关闭`,`跟随下移：关闭`,`网格启动条件：立即`,`止盈止损：关闭`,
    `停止时平掉全部仓位：关闭`,`档位变化时自动追加保证金：关闭`
  ].join('\n');
  try{await navigator.clipboard.writeText(text);$('copyBtn').textContent='参数已复制';setTimeout(()=>$('copyBtn').textContent='复制币安创建参数',1500)}
  catch(_){$('copyBtn').textContent='复制失败，请手动选择复制'}
});

configureLeverage(Number($('symbol').selectedOptions[0]?.dataset.maxLeverage)||10);
analyze(false);

document.querySelector('.grid-views').addEventListener('click', event => {
  const selected = event.target.closest('[data-grid-view]');
  if (!selected) return;
  for (const button of document.querySelectorAll('[data-grid-view]')) {
    const active = button === selected;
    button.setAttribute('aria-pressed', String(active));
    document.getElementById(button.dataset.gridView).hidden = !active;
  }
});
