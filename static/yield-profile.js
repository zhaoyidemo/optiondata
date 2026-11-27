'use strict';
function renderYieldProfile(container, peaks) {
  const entries = Array.from(peaks).sort(([a], [b]) => a.localeCompare(b));
  const signature = JSON.stringify(entries);
  if (container.dataset.points === signature) return;
  container.dataset.points = signature;
  const bars = container.querySelector('.profile-bars');
  const output = container.querySelector('output');
  const axis = container.querySelectorAll('.profile-axis span');
  bars.replaceChildren();
  output.textContent = entries.length ? '' : '暂无可比报价';
  axis[0].textContent = entries[0]?.[0] || '';
  axis[1].textContent = entries.length > 1 ? entries.at(-1)[0] : '';
  if (!entries.length) return;
  const rates = entries.map(entry => entry[1]);
  const low = Math.min(0, ...rates), high = Math.max(0, ...rates);
  const range = high - low || 1;
  const fragment = document.createDocumentFragment();
  for (const [expiry, rate] of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    const label = expiry + ' · ' + (rate * 100).toFixed(2) + '%';
    button.setAttribute('aria-label', label);
    button.title = label;
    const bar = document.createElement('i');
    if (rate < 0) bar.className = 'loss';
    bar.style.height = (100 * Math.abs(rate) / range) + '%';
    bar.style.bottom = (100 * (Math.min(0, rate) - low) / range) + '%';
    button.append(bar);
    const show = () => { output.textContent = label; };
    button.addEventListener('focus', show);
    button.addEventListener('pointerenter', show);
    button.addEventListener('click', show);
    fragment.append(button);
  }
  bars.append(fragment);
}
