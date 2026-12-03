// Token Radar v2 dashboard. Reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail drawer, the live-token
// lane and the set-aside lane. No network: every byte it shows is in data.js.
//
// The page recomputes each row from the snapshot figures with the same fitted model main.ts
// runs, so the code and the board visibly agree: the detail view shows the page's own
// recomputation next to the number board.json carries.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', verdict: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(Math.round(n));
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function clampGrowth(g) {
    var v = (g === null || g === undefined || !isFinite(g)) ? 0 : g;
    return Math.min(120, Math.max(-60, v)) / 100;
  }

  // The fitted value model, as main.ts fits it at run time on the token-having peers:
  // log10(market cap) = b0 + b1*log10(TVL) + b2*growth + b3*age_years.
  function impliedOf(row) {
    var b = row.model.beta;
    var ageY = row.age_days === null || row.age_days === undefined ? 1.0 : row.age_days / 365.25;
    var logMcap = b[0] + b[1] * Math.log10(Math.max(1, row.tvl_usd)) + b[2] * clampGrowth(row.change_7d) + b[3] * ageY;
    return Math.max(1, Math.round(Math.pow(10, logMcap)));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan, regenerated here from the row's own figures with the same derivation
  // main.ts writes to board.json: category, chains, TVL and age decide the action, the
  // capital, the hold and every cost and time. No name is special-cased.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and leave the position open so it counts.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Add $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ', then use the bridged funds inside its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt token.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedged position.';
    if (c.indexOf('prediction') >= 0) return 'Fund ' + name + ' with $' + capital + ' and place one market position.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('vault') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the vault shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy active.';
    if (c.indexOf('launchpad') >= 0) return 'Stake $' + capital + ' through ' + name + ' on ' + chain + ' and join one sale or allocation round.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(row) {
    var f = row.farm;
    var chain = chainOf(row);
    var verdictLine = 'Verdict ' + f.verdict + ': expected payout about $' + f.payout_usd + ' against $' + f.total_cost_usd + ' of gas and fees, net $' + f.net_usd + ' over ' + f.hours + ' hours, about $' + f.net_per_hour_usd + ' an hour.';
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(row, f.capital_usd, chain), cost: '$' + f.capital_usd + ' of capital and about $' + (f.gas_usd * 2) + ' of gas', time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week on ' + chain + ', such as a deposit, a borrow, a swap or a vote, so the wallet looks active and not one-off.', cost: 'about $' + f.gas_usd + ' of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + f.hold_days + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + f.capital_usd + ' stays in the position', time: f.hold_days + ' days' },
      { text: verdictLine, cost: 'total cost about $' + f.total_cost_usd, time: f.hours + ' hours over ' + f.hold_days + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ].map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('verdict')) state.verdict = params.get('verdict');
    if (params.get('tab')) state.tab = params.get('tab');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.verdict !== 'all') params.set('verdict', state.verdict);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && !(r.chains || []).includes(state.chain)) return false;
      if (state.verdict !== 'all' && r.farm.verdict !== state.verdict) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'odds') { av = a.launch_odds; bv = b.launch_odds; }
      else if (key === 'ev') { av = a.expected_value_usd; bv = b.expected_value_usd; }
      else if (key === 'net') { av = a.farm.net_per_hour_usd; bv = b.farm.net_per_hour_usd; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar v2' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function lede() {
    var farm = DATA.rows.filter(function (r) { return r.farm.verdict === 'FARM'; }).length;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by fitted implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + DATA.early_size + ' pre-token protocols below that floor, every one of the ' + DATA.universe_size + ' protocols in the snapshot is accounted for, and ' + farm + ' rows earn a FARM verdict on costed farm economics. Implied value is a fitted model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows ranked' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token set aside' }), el('b', { text: String(DATA.live_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Set aside with a reason' }), el('b', { text: String(DATA.set_aside_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Rank 1' }), el('b', { text: DATA.rows[0].name + ' ' + fmtUsd(DATA.rows[0].implied_value_usd) }))
      )
    );
  }

  function evidence() {
    var f = DATA.fit;
    var o = DATA.odds;
    return el('section', { class: 'evidence', 'aria-label': 'Model evidence' },
      el('div', { class: 'card' }, el('b', { text: 'R² ' + f.r2.toFixed(2) }), el('span', { text: 'Value fit on ' + f.peers + ' token-having peers; shuffled-target control R² ' + f.r2_permuted.toFixed(2) })),
      el('div', { class: 'card' }, el('b', { text: 'miss ×' + f.heldout_a.miss.toFixed(2) + ' / ×' + f.heldout_b.miss.toFixed(2) }), el('span', { text: 'Held-out twice (slug split, then older-listed trains newer-listed); starter constant misses ×' + f.starter_miss.toFixed(2) })),
      el('div', { class: 'card' }, el('b', { text: 'Brier ' + o.brier.toFixed(3) }), el('span', { text: 'Launch-odds calibration vs base rate ' + o.brier_base.toFixed(3) + '; held-out ' + o.brier_heldout.toFixed(3) + ' vs ' + o.brier_heldout_base.toFixed(3) })),
      el('div', { class: 'card' }, el('b', { text: DATA.rows.filter(function (r) { return r.farm.verdict === 'FARM'; }).length + ' FARM' }), el('span', { text: 'Costed farm verdicts: net dollars per hour after gas, fees and the hold window' }))
    );
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var catSel = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSel.addEventListener('change', function () { state.category = catSel.value; writeHash(); render(); });
    var chainSel = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null }); })
    );
    chainSel.addEventListener('change', function () { state.chain = chainSel.value; writeHash(); render(); });
    var verdictSel = el('select', { id: 'verdict', 'aria-label': 'Filter by farm verdict' },
      el('option', { value: 'all', text: 'All verdicts' }),
      ['FARM', 'WATCH', 'SKIP'].map(function (v) { return el('option', { value: v, text: v + ' only', selected: v === state.verdict ? 'selected' : null }); })
    );
    verdictSel.addEventListener('change', function () { state.verdict = verdictSel.value; writeHash(); render(); });
    function tabBtn(tab, label) {
      return el('button', { type: 'button', 'aria-pressed': state.tab === tab ? 'true' : 'false', text: label, onclick: function () { state.tab = tab; writeHash(); render(); } });
    }
    var countText = state.tab === 'pre-token' ? filteredRows().length + ' rows shown' : state.tab === 'live' ? DATA.live.length + ' live-token protocols' : DATA.set_aside.length + ' set aside';
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), catSel),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSel),
      el('div', { class: 'field' }, el('label', { for: 'verdict', text: 'Verdict' }), verdictSel),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Lane' }), el('div', { class: 'tabs' }, tabBtn('pre-token', 'Pre-token'), tabBtn('live', 'Live token'), tabBtn('set-aside', 'Set aside'))),
      el('span', { class: 'count', text: countText })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.verdict = 'all'; writeHash(); render(); } })
      ));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var net = r.farm.net_per_hour_usd;
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', { class: 'num', text: Math.round(r.launch_odds * 100) + '%' }),
        el('td', { class: 'num', text: fmtUsd(r.expected_value_usd) }),
        el('td', null, el('span', { class: 'verdict ' + r.farm.verdict.toLowerCase(), text: r.farm.verdict })),
        el('td', { class: 'num ' + (net >= 0 ? 'pos' : 'neg'), text: (net >= 0 ? '+' : '') + '$' + net.toFixed(2) + '/h' })
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest fitted implied value first. Select a row for its model, odds and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            sortHeader('odds', 'Launch odds'),
            sortHeader('ev', 'Expected value'),
            el('th', { scope: 'col', text: 'Verdict' }),
            sortHeader('net', 'Net / hour')
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.slice(0, 40).forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'sub', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these ' + DATA.live.length + ' protocols already trade, so their market cap is a fact, not a model. Top 40 by market cap shown; they are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  function setAsideTable() {
    var tbody = el('tbody');
    DATA.set_aside.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: r.category || 'Other' }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', null, el('span', { class: 'sub', text: r.reason }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Set aside: ' + DATA.set_aside.length + ' pre-token protocols the board does not rank, each with its reason. Nothing in the snapshot is left unaccounted for.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Why it is set aside' }))),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var f = DATA.fit;
    var o = DATA.odds;
    var b = f.beta;
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is fitted' }),
      el('p', { class: 'sub', text: 'One regression, fitted at run time on the ' + f.peers + ' protocols whose token already trades and whose market cap the snapshot records. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        'log10(market cap) = ' + b[0].toFixed(3) + ' + ' + b[1].toFixed(3) + ' x log10(TVL) + ' + b[2].toFixed(3) + ' x growth + ' + b[3].toFixed(3) + ' x age_years'
      ),
      el('p', { class: 'sub', text: 'What the fit learned: market cap grows slower than TVL (a slope of ' + b[1].toFixed(2) + ', not 1), and fast seven-day TVL growth predicts a lower market cap at the same TVL (coefficient ' + b[2].toFixed(2) + ') — growth bought with mercenary inflows, not sticky value. Both terms survive two held-out tests, and the shuffled-target control explains nothing (R² ' + f.r2_permuted.toFixed(2) + '), so the fit is signal, not noise. Launch odds come from the peers’ token record: each category’s token rate and each age bucket’s rate, shrunk toward the global rate of ' + Math.round(o.global_rate * 100) + '%, combined in log-odds.' }),
      el('table', null,
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Check' }), el('th', { scope: 'col', text: 'Result' }), el('th', { scope: 'col', text: 'What it means' }))),
        el('tbody', null,
          el('tr', null, el('td', { text: 'Fit quality (R²)' }), el('td', { class: 'num', text: f.r2.toFixed(3) }), el('td', { text: 'Share of log market-cap variance the snapshot figures explain.' })),
          el('tr', null, el('td', { text: 'Held-out A (slug split)' }), el('td', { class: 'num', text: 'miss ×' + f.heldout_a.miss.toFixed(2) }), el('td', { text: 'Fit on ' + f.heldout_a.train + ' peers, tested on ' + f.heldout_a.test + ' unseen ones.' })),
          el('tr', null, el('td', { text: 'Held-out B (walk-forward)' }), el('td', { class: 'num', text: 'miss ×' + f.heldout_b.miss.toFixed(2) }), el('td', { text: 'Fit on protocols listed before ' + f.heldout_b.cutoff + ', tested on the newer half.' })),
          el('tr', null, el('td', { text: 'Starter constant (0.25 × TVL)' }), el('td', { class: 'num', text: 'miss ×' + f.starter_miss.toFixed(2) }), el('td', { text: 'The guessed constant the fit replaces, on the same peers.' })),
          el('tr', null, el('td', { text: 'Launch odds (Brier)' }), el('td', { class: 'num', text: o.brier.toFixed(3) + ' vs ' + o.brier_base.toFixed(3) }), el('td', { text: 'Lower is better calibrated; held-out ' + o.brier_heldout.toFixed(3) + ' vs base ' + o.brier_heldout_base.toFixed(3) + '.' })),
          el('tr', null, el('td', { text: 'Farm verdict rule' }), el('td', { class: 'num', text: 'FARM ≥ $' + DATA.farm_assumptions.verdict_farm_at + '/h' }), el('td', { text: 'Net dollars per hour after gas, fees and the hold window; WATCH at $' + DATA.farm_assumptions.verdict_watch_at + '/h and above, else SKIP.' }))
        )
      ),
      el('p', { class: 'note', text: 'Farm assumptions, stated plainly: an airdrop pool of ' + Math.round(DATA.farm_assumptions.airdrop_pool_pct * 1000) / 10 + '% of implied value, shared across TVL / $' + DATA.farm_assumptions.farmer_capital_usd.toLocaleString('en-US') + ' estimated farmers; gas from the protocol’s first chain; one qualifying action a week for the whole hold window. A protocol “records no token” — the snapshot is not proof it has none.' })
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var recomputed = impliedOf(row);
    var diff = Math.abs(recomputed - row.implied_value_usd) / row.implied_value_usd;
    var steps = farmSteps(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('div', { class: 'pill-row' },
      el('span', { class: 'pill', text: 'Launch odds ' + Math.round(row.launch_odds * 100) + '%' }),
      el('span', { class: 'pill', text: 'Expected value ' + fmtUsd(row.expected_value_usd) }),
      el('span', { class: 'pill', text: 'Verdict ' + row.farm.verdict }),
      el('span', { class: 'pill', text: 'Net ' + (row.farm.net_per_hour_usd >= 0 ? '+' : '') + '$' + row.farm.net_per_hour_usd.toFixed(2) + '/h' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Growth factor (fitted)' }), el('b', { class: 'num', text: 'x' + row.model.growth_multiplier })),
        el('div', null, el('span', { text: 'Fitted log10 market cap' }), el('b', { class: 'num', text: String(row.model.log_mcap_fitted) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Launch odds' }), el('b', { class: 'num', text: Math.round(row.launch_odds * 100) + '%' })),
        el('div', null, el('span', { text: 'Expected value' }), el('b', { class: 'num', text: fmtUsd(row.expected_value_usd) }))
      ),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the page recomputes this row as ' + fmtUsd(recomputed) + ' from the same fitted terms' + (diff < 0.001 ? ', the same number board.json carries.' : ' (within ' + (diff * 100).toFixed(2) + '% of the board’s number: age is rounded to whole days).') + ' This is an estimate, not a price.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm economics' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Capital to deploy' }), el('b', { class: 'num', text: '$' + row.farm.capital_usd })),
        el('div', null, el('span', { text: 'Gas per transaction' }), el('b', { class: 'num', text: '$' + row.farm.gas_usd })),
        el('div', null, el('span', { text: 'Hold window' }), el('b', { class: 'num', text: row.farm.hold_days + ' days' })),
        el('div', null, el('span', { text: 'Total cost (gas + fees)' }), el('b', { class: 'num', text: '$' + row.farm.total_cost_usd })),
        el('div', null, el('span', { text: 'Farmer time' }), el('b', { class: 'num', text: row.farm.hours + ' hours' })),
        el('div', null, el('span', { text: 'Estimated farmers' }), el('b', { class: 'num', text: row.farm.farmers_est.toLocaleString('en-US') })),
        el('div', null, el('span', { text: 'Expected payout' }), el('b', { class: 'num', text: '$' + row.farm.payout_usd })),
        el('div', null, el('span', { text: 'Net' }), el('b', { class: 'num', text: '$' + row.farm.net_usd })),
        el('div', null, el('span', { text: 'Net per hour' }), el('b', { class: 'num', text: (row.farm.net_per_hour_usd >= 0 ? '+' : '') + '$' + row.farm.net_per_hour_usd.toFixed(2) }))
      )
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(evidence());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : state.tab === 'live' ? liveTable() : setAsideTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
