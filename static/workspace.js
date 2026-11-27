'use strict';
const ROWS_PER_PAGE = 100;
(() => {
  const root = document.documentElement;
  const preference = matchMedia('(prefers-color-scheme: dark)');
  function updateLabel() {
    const dark = root.dataset.theme === 'dark';
    document.getElementById('themeLabel').textContent = dark ? '切换浅色' : '切换深色';
  }
  updateLabel();
  document.getElementById('themeButton').addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('optiondata-theme', root.dataset.theme); } catch {}
    updateLabel();
  });
  preference.addEventListener('change', event => {
    try { if (localStorage.getItem('optiondata-theme')) return; } catch {}
    root.dataset.theme = event.matches ? 'dark' : 'light';
    updateLabel();
  });
  const narrow = matchMedia('(max-width: 760px)');
  function setFilterLayout() {
    document.querySelectorAll('details.market-filters').forEach(panel => { panel.open = !narrow.matches; });
  }
  setFilterLayout();
  narrow.addEventListener('change', setFilterLayout);
})();
