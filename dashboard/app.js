// Token Launch Radar dashboard: renders window.RADAR (written by main.ts) with no network.
// Views: #detail=<slug> opens a protocol, #cat=<category> filters the board.
(function () {
  var R = window.RADAR;
  if (!R) { document.body.innerHTML = '<p>radar data missing</p>'; return; }
  var watch = new Set(R.rows.filter(function (r) { return r.rank <= 40; }).map(function (r) { return r.slug; }));
  var watchSlugs = new Set();
  R.rows.forEach(function (r) { if (r.model && r.rank) watchSlugs.add(r.slug); });

  function fmt$(n) {
    if (n === null || n === undefined) return '—';
    var abs = Math.abs(n);
    if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n;
  }
  function fmtPct(n) { return n === null || n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%'; }
  function fmtAge(n) { return n === null || n === undefined ? '—' : n >= 365 ? (n / 365).toFixed(1) + 'y' : n + 'd'; }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // Header badges.
  var top = R.rows[0];
  document.getElementById('badges').innerHTML =
    '<div class="badge"><b>' + R.board_size + '</b><span>pre-token ranked</span></div>' +
    '<div class="badge"><b>' + R.watchlist_size + '</b><span>watchlist covered</span></div>' +
    '<div class="badge"><b>' + fmt$(top ? top.implied_value_usd : 0) + '</b><span>top implied value</span></div>' +
    '<div class="badge"><b>' + R.validation.in_sample_r2.toFixed(2) + '</b><span>model R² (in-sample)</span></div>';
  document.getElementById('train-n').textContent = R.validation.train_n;
  document.getElementById('pre-n').textContent = R.board_size;
  document.getElementById('asof').textContent = R.as_of;
  document.getElementById('src').textContent = R.source;

  // Validation panel: every coefficient with its standard error, every held-out test.
  var v = R.validation;
  var cells = [
    { label: 'In-sample R² (fit on ' + v.train_n + ' live-token protocols)', value: v.in_sample_r2.toFixed(3), good: v.in_sample_r2 > 0 },
    { label: 'Held-out, hash split A→B', value: v.split_half_hash.fit_a_test_b.toFixed(3), good: v.split_half_hash.fit_a_test_b > 0 },
    { label: 'Held-out, hash split B→A', value: v.split_half_hash.fit_b_test_a.toFixed(3), good: v.split_half_hash.fit_b_test_a > 0 },
    { label: 'Held-out, old cohort→new', value: v.split_half_cohort.fit_old_test_new.toFixed(3), good: v.split_half_cohort.fit_old_test_new > 0 },
    { label: 'Held-out, new cohort→old', value: v.split_half_cohort.fit_new_test_old.toFixed(3), good: v.split_half_cohort.fit_new_test_old > 0 },
    { label: 'Walk-forward fold 1', value: v.walk_forward.fold1_old_half_to_q3.toFixed(3), good: v.walk_forward.fold1_old_half_to_q3 > 0 },
    { label: 'Walk-forward fold 2', value: v.walk_forward.fold2_old_3q_to_newest.toFixed(3), good: v.walk_forward.fold2_old_3q_to_newest > 0 },
    { label: 'Placebo (shuffled target) R²', value: v.placebo_shuffled_r2.toFixed(3), good: v.placebo_shuffled_r2 < 0.05 }
  ];
  var coefRows = v.coefficients.map(function (c) {
    return '<tr><td>' + esc(c.term) + '</td><td class="num">' + c.beta.toFixed(3) + '</td><td class="num">± ' + c.se.toFixed(3) + '</td></tr>';
  }).join('');
  document.getElementById('validation').innerHTML =
    '<table class="coef"><thead><tr><th>Term</th><th class="num">Fitted β</th><th class="num">Std. error</th></tr></thead><tbody>' + coefRows + '</tbody></table>' +
    '<div class="valgrid">' + cells.map(function (c) {
      return '<div class="valcell ' + (c.good ? 'good' : 'bad') + '"><b>' + c.value + '</b><span>' + esc(c.label) + '</span></div>';
    }).join('') + '</div>' +
    '<p class="fine">Reading: every held-out R² above zero means the term predicts unseen protocols, not just the ones it was fitted on. The placebo refits the same model on a shuffled target — its R² near zero says the signal is real, not noise. ' +
    'Held-out splits positive: ' + v.held_out_positive_of_4 + ' of 4; walk-forward folds positive: ' + v.walk_forward_positive_of_2 + ' of 2. The target is winsorized at log ±2 so one 400× outlier cannot dominate the fit.</p>';

  // Filters.
  var cats = Array.from(new Set(R.rows.map(function (r) { return r.category || 'Uncategorised'; }))).sort();
  var chains = Array.from(new Set(R.rows.flatMap(function (r) { return r.chains; }))).sort();
  var catSel = document.getElementById('cat');
  cats.forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; catSel.appendChild(o); });
  var chainSel = document.getElementById('chain');
  chains.forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; chainSel.appendChild(o); });

  var watchlistOnly = false;
  // The watchlist is the 40 names the snapshot lists; the board marks them.
  var watchNames = new Set(R.rows.filter(function (r) { return r.watch; }).map(function (r) { return r.slug; }));
  // main.ts flags watchlist membership on each row as `watch` when present; fall back to top-40 TVL otherwise.
  function isWatch(r) { return watchNames.size ? watchNames.has(r.slug) : r.rank <= 40; }

  function currentRows() {
    var q = document.getElementById('q').value.trim().toLowerCase();
    var cat = catSel.value, chain = chainSel.value;
    var sort = document.getElementById('sort').value;
    var rows = R.rows.filter(function (r) {
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) === -1) return false;
      if (cat && (r.category || 'Uncategorised') !== cat) return false;
      if (chain && r.chains.indexOf(chain) === -1) return false;
      if (watchlistOnly && !isWatch(r)) return false;
      return true;
    });
    if (sort === 'tvl') rows.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    else if (sort === 'growth') rows.sort(function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); });
    else if (sort === 'age') rows.sort(function (a, b) { return (b.age_days || 0) - (a.age_days || 0); });
    else rows.sort(function (a, b) { return a.rank - b.rank; });
    return rows;
  }

  function renderBoard() {
    var rows = currentRows();
    document.getElementById('count').textContent = rows.length + ' of ' + R.board_size + ' pre-token protocols shown · ranked by implied value · click a row for its farm plan';
    document.querySelector('#board tbody').innerHTML = rows.slice(0, 200).map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"><td>' + r.rank + '</td><td><b>' + esc(r.name) + '</b> ' +
        (isWatch(r) ? '<span class="pill watch">watchlist</span>' : '') + '<br><span class="fine">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td><td>' + esc(r.chains.slice(0, 3).join(', ')) + '</td>' +
        '<td class="num">' + fmt$(r.tvl_usd) + '</td><td class="num">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num">' + fmtAge(r.age_days) + '</td><td class="num val">' + fmt$(r.implied_value_usd) + '</td></tr>';
    }).join('') + (rows.length > 200 ? '<tr><td colspan="8" class="fine">Showing the first 200 of ' + rows.length + ' — narrow the filter to see more.</td></tr>' : '');
    document.querySelectorAll('#board tbody tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { location.hash = '#detail=' + tr.getAttribute('data-slug'); });
    });
  }

  function renderDetail(slug) {
    var r = R.rows.find(function (x) { return x.slug === slug; });
    var box = document.getElementById('detail');
    if (!r) { box.innerHTML = '<p class="fine">Click any row to see its farm plan and the model’s working for that protocol.</p>'; return; }
    var m = r.model;
    box.innerHTML =
      '<h3>' + esc(r.name) + ' <span class="fine">#' + r.rank + ' · ' + esc(r.slug) + (isWatch(r) ? ' · <span class="pill watch">watchlist</span>' : '') + '</span></h3>' +
      '<div class="kv"><div><b>' + fmt$(r.implied_value_usd) + '</b><span>implied value</span></div>' +
      '<div><b>' + fmt$(r.tvl_usd) + '</b><span>TVL</span></div>' +
      '<div><b>' + fmtPct(r.change_7d) + '</b><span>TVL change, 7 days</span></div>' +
      '<div><b>' + fmtAge(r.age_days) + '</b><span>tracked, no token</span></div>' +
      '<div><b>' + esc(r.category || '—') + '</b><span>category</span></div>' +
      '<div><b>' + esc(r.chains.join(', ')) + '</b><span>chains</span></div></div>' +
      '<p class="fine">Model working: base multiple ' + m.base_multiple + ' × growth multiplier ' + m.growth_multiplier + ' (7d ' + fmtPct(m.growth_pct) + ') × maturity multiplier ' + m.maturity_multiplier + ' (' + (m.age_days === null ? 'age unknown, 365 days assumed' : m.age_days + ' days tracked') + ') × size multiplier ' + m.size_multiplier + ' (larger protocols carry a lower multiple — the fitted size term) × TVL ' + fmt$(r.tvl_usd) + ' = ' + fmt$(r.implied_value_usd) + '. The base multiple and all three multipliers are the fitted coefficients, with standard errors in the panel above — not chosen by hand.</p>' +
      '<h3>How to farm it</h3><ol class="steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="fine">This protocol records no token in the snapshot. That is the record, not proof it has none — and no launch date is promised. Farm with money you can afford to leave locked for weeks.</p>';
    scrollToEl(document.getElementById('detail-card'));
  }

  // Set-aside table.
  document.getElementById('setaside-n').textContent = R.set_aside_size;
  document.querySelector('#setaside tbody').innerHTML = R.set_aside.map(function (p) {
    return '<tr><td><b>' + esc(p.name) + '</b><br><span class="fine">' + esc(p.slug) + '</span></td><td>' + esc(p.category || '—') + '</td>' +
      '<td class="num">' + fmt$(p.tvl_usd) + '</td><td class="num">' + fmt$(p.implied_value_usd) + '</td>' +
      '<td>' + esc(p.reason) + '</td></tr>';
  }).join('');

  // Live-token table, set apart.
  document.querySelector('#live tbody').innerHTML = R.live.map(function (p) {
    return '<tr><td><b>' + esc(p.name) + '</b><br><span class="fine">' + esc(p.slug) + '</span></td><td>' + esc(p.category || '—') + '</td>' +
      '<td class="num">' + fmt$(p.tvl_usd) + '</td><td class="num">' + fmt$(p.mcap_usd) + '</td>' +
      '<td class="num">' + (p.mcap_usd / p.tvl_usd).toFixed(2) + '×</td></tr>';
  }).join('');

  function route() {
    var h = location.hash || '';
    var m = h.match(/#detail=([\w.-]+)/);
    if (m) { renderDetail(m[1]); return; }
    var c = h.match(/#cat=(.+)/);
    if (c) { catSel.value = decodeURIComponent(c[1]); renderBoard(); scrollToEl(document.getElementById('board-card')); return; }
    if (h === '#board') { renderBoard(); scrollToEl(document.getElementById('board-card')); }
  }

  // Scrolling waits a beat so layout (table rows, detail content) has settled
  // before the viewport moves; an immediate scroll can strand the viewport.
  function scrollToEl(el) {
    if (!el) return;
    setTimeout(function () { el.scrollIntoView({ block: 'start' }); }, 120);
  }

  ['q', 'cat', 'chain', 'sort'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', renderBoard);
    document.getElementById(id).addEventListener('change', renderBoard);
  });
  document.getElementById('watch').addEventListener('change', function (e) { watchlistOnly = e.target.checked; renderBoard(); });
  window.addEventListener('hashchange', route);
  renderBoard();
  route();
})();
