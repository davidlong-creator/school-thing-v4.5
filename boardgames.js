'use strict';
/* ============================================================================
   Browser renderer for the ten board & table games.
   One screen builder handles grids (tic-tac-toe, connect four, checkers,
   reversi, snakes & ladders, memory, dots & boxes), the dual battleship
   boards, and blackjack.
   ========================================================================== */
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const fx = n => { if (window.GameFX) window.GameFX.play(n); };

  const CSS = `
    .bg-board { display: grid; gap: 3px; margin: 12px auto; padding: 10px; background: #fff;
      border: 1px solid #dfe5ee; border-radius: 16px; box-shadow: 0 10px 26px rgba(16,24,40,.08); width: fit-content; max-width: 100%; }
    .bg-cell { display: flex; align-items: center; justify-content: center; border-radius: 8px;
      font-weight: 800; cursor: default; user-select: none; transition: background .12s, transform .08s; }
    .bg-cell.playable { cursor: pointer; }
    .bg-cell.playable:hover { transform: scale(1.04); }
    .bg-cell.tile { background: #f4f6fa; color: #141a24; }
    .bg-cell.tile.playable { background: #e8efff; box-shadow: inset 0 0 0 2px #2f6bff; }
    .bg-cell.dot { background: transparent; }
    .bg-cell.dot::after { content: ""; width: 7px; height: 7px; border-radius: 99px; background: #98a2b3; }
    .bg-cell.dark { background: #dbe3ef; }
    .bg-cell.knight { }
    .bg-cell.gap { background: transparent; cursor: pointer; }
    .bg-cell.gap::after { content: ""; display: block; background: #d7dee9; border-radius: 99px; }
    .bg-cell.gap.h::after { width: 82%; height: 6px; }
    .bg-cell.gap.v::after { width: 6px; height: 82%; }
    .bg-cell.gap:hover::after { background: #b9c4d6; }
    .bg-cell.edge { background: transparent; }
    .bg-cell.edge::after { content: ""; display: block; background: #2f6bff; border-radius: 99px; }
    .bg-cell.edge.h::after { width: 90%; height: 6px; }
    .bg-cell.edge.v::after { width: 6px; height: 90%; }
    .bg-cell.box { background: #f8fafc; }
    .bg-cell.filled { background: #dbeafe; color: #1e40af; font-size: 14px; }
    .bg-board.big { position: relative; gap: 4px; }
    .bg-board.big::after { content: ""; position: absolute; inset: 8px; pointer-events: none;
      background-image: linear-gradient(#8296b4,#8296b4), linear-gradient(#8296b4,#8296b4),
                        linear-gradient(#8296b4,#8296b4), linear-gradient(#8296b4,#8296b4);
      background-size: 100% 5px, 100% 5px, 5px 100%, 5px 100%;
      background-position: 0 calc(33.33% - 1px), 0 calc(66.66% - 1px), calc(33.33% - 1px) 0, calc(66.66% - 1px) 0;
      background-repeat: no-repeat; background-color: transparent; }
    .bg-cell.utile { background: #f4f6fa; color: #141a24; border-radius: 6px; }
    .bg-cell.utile.focus { background: #eaf1ff; }
    .bg-cell.utile.won { background: #e6f6ee; color: #0f7a52; }
    .bg-cell.utile.playable { background: #fff; box-shadow: inset 0 0 0 2px #2f6bff; cursor: pointer; }
    .bg-cell.utile.playable:hover { background: #eaf1ff; }
    .bg-cell.own1 { color: #2f6bff; }
    .ut-wrap { display: grid; gap: 10px; margin: 14px auto; padding: 12px; width: fit-content; max-width: 100%;
      background: #fff; border: 1px solid #dfe5ee; border-radius: 18px; box-shadow: 0 10px 26px rgba(16,24,40,.08); }
    .ut-board { position: relative; display: grid; grid-template-columns: repeat(3, auto); gap: 3px; padding: 5px;
      border-radius: 12px; background: #f4f7fc; transition: background .15s, box-shadow .15s; }
    .ut-board.focus { background: #e8efff; box-shadow: inset 0 0 0 2px #2f6bff; }
    .ut-board.frozen { background: #f0f2f6; opacity: .55; }
    .ut-board.won { background: #e6f6ee; opacity: 1; }
    .ut-board.won .ut-cell { color: #0f7a52; }
    .ut-cell { display: flex; align-items: center; justify-content: center; border-radius: 7px; background: #fff;
      border: 1px solid #e3e9f2; font-weight: 800; color: #141a24; cursor: default; user-select: none; }
    .ut-cell.playable { border-color: #2f6bff; box-shadow: 0 0 0 2px rgba(47,107,255,.18); cursor: pointer; }
    .ut-cell.playable:hover { background: #dfe9ff; }
    .ut-board.won .ut-cell { background: #d8f2e3; border-color: #b6e6cb; }
    .ut-stamp { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      font-size: 46px; color: rgba(18,133,91,.35); pointer-events: none; }
    .bg-cell.snake { background: #fdeceb; }
    .bg-cell.ladder { background: #e8f7ee; }
    .bg-turn { text-align: center; font-weight: 800; font-size: 16px; margin: 6px 0; }
    .bg-sub { text-align: center; color: #667085; font-size: 13px; margin-bottom: 6px; }
    .bg-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin: 12px 0; }
    .bg-seat { display: inline-flex; align-items: center; gap: 6px; background: #fff; border: 1px solid #dfe5ee;
      border-radius: 999px; padding: 6px 12px; font-size: 13px; font-weight: 700; color: #141a24; }
    .bg-seat.active { border-color: #2f6bff; box-shadow: 0 0 0 3px rgba(47,107,255,.16); }
    .bg-dual { display: flex; gap: 18px; justify-content: center; flex-wrap: wrap; margin: 12px 0; }
    .bg-dual h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .5px; color: #667085; text-align: center; margin-bottom: 6px; }
    .bg-waters { display: grid; gap: 2px; background: #dbeafe; padding: 8px; border-radius: 12px; }
    .bg-waters-wrap { display: grid; grid-template-columns: 18px auto; grid-template-rows: 16px auto; gap: 2px; }
    .bg-waters-cols { display: grid; grid-template-columns: repeat(10, 28px); gap: 2px; }
    .bg-waters-rows { display: grid; grid-template-rows: repeat(10, 28px); gap: 2px; }
    .bg-coord { display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; color: #94a3b8; }
    .bg-waters { position: relative; }
    .bg-waters .bg-cell { font-size: 13px; color: #1e3a8a; background: #eff6ff; border-radius: 5px; position: relative; }
    .bg-waters .bg-cell.group { background: #dbeafe; }
    .bg-waters .bg-cell.playable { background: #dbeafe; box-shadow: inset 0 0 0 1px #93c5fd; }
    .bg-waters .bg-cell.playable:hover { background: #bfdbfe; box-shadow: inset 0 0 0 2px #2f6bff; }
    .bg-waters .bg-cell.hit { background: #fecaca; }
    .bg-waters .bg-cell.hit::after { content: "✸"; color: #b42318; font-size: 15px; line-height: 1; }
    .bg-waters .bg-cell.miss::after { content: ""; width: 6px; height: 6px; border-radius: 99px; background: #94a3b8; }
    .bg-waters .bg-cell.ship { background: #93c5fd; box-shadow: inset 0 0 0 1px #60a5fa; }
    .bj-table { background: #177a52; border-radius: 18px; padding: 18px; color: #fff; margin: 12px 0; }
    .bj-row { display: flex; gap: 6px; justify-content: center; flex-wrap: wrap; margin: 8px 0; }
    .bj-card { width: 46px; height: 64px; background: #fff; color: #141a24; border-radius: 8px;
      display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 19px; box-shadow: 0 4px 10px rgba(0,0,0,.25); }
    .bj-card.red { color: #cf2b36; }
    .bj-card.hidden { background: repeating-linear-gradient(45deg, #2f6bff, #2f6bff 5px, #4b82ff 5px, #4b82ff 10px); color: transparent; }
    .bj-hand { background: rgba(0,0,0,.18); border-radius: 12px; padding: 10px; margin: 8px 0; }
    .bj-hand.mine { outline: 2px solid #ffd94d; }
    .bj-name { font-weight: 700; font-size: 13px; }
    .bj-result { font-weight: 800; }
    .bj-win { color: #7ee2a0; } .bj-lose { color: #ffb4a8; } .bj-push { color: #ffe98a; }
  `;

  function ensureCSS() {
    if ($('bgStyle')) return;
    const style = document.createElement('style');
    style.id = 'bgStyle';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function seatChips(g) {
    if (!g.seats) return '';
    return `<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin:8px 0;">
      ${g.seats.map((s, i) => `<span class="bg-seat ${g.turn === i && g.phase === 'playing' ? 'active' : ''}">${s.isBot ? '🤖' : '🧑'} ${esc(s.name)}${g.mySeat === i ? ' (you)' : ''}</span>`).join('')}
    </div>`;
  }

  function turnLine(g) {
    if (g.phase === 'over') return `<div class="bg-turn" style="color:#12855b;">🏁 ${esc(g.winner || 'Game over')}</div>`;
    const s = g.seats[g.turn];
    const mine = g.mySeat === g.turn;
    return `<div class="bg-turn">${mine ? '🟢 Your turn' : `${s ? esc(s.name) : ''} ${s && s.isBot ? '🤖' : ''} is thinking…`}</div>`;
  }

  /* ---------------- grid games ---------------- */
  function renderGrid(g, send) {
    const v = g.view;
    const cols = v.cols, rows = v.rows;
    const cellPx = cols >= 10 ? 30 : cols >= 8 ? 40 : cols === 7 ? 48 : cols === 6 ? 52 : cols === 9 ? 36 : 64;
    let size = cols >= 10 ? 28 : cols === 5 ? 40 : cellPx;
    // keep big boards inside a phone screen
    const avail = Math.max(240, Math.min(window.innerWidth - 76, 900));
    const limit = Math.floor((avail - (cols - 1) * 3 - 26) / cols);
    if (limit > 12) size = Math.min(size, limit);
    const playableSet = new Set();
    if (v.legal) v.legal.forEach(([r, c]) => playableSet.add(`${r},${c}`));
    if (v.dropColumns) v.dropColumns.forEach(c => playableSet.add(`-1,${c}`));
    if (v.cells) v.cells.forEach(cell => { if (cell.playable) playableSet.add(`${cell.r},${cell.c}`); });
    const myTurn = g.mySeat === g.turn && g.phase === 'playing';

    // remember which mini-board the player must move in (ultimate tic-tac-toe)
    let liveBoard = null;
    if (v.bigGrid) {
      const live = v.cells.filter(cell => cell.playable);
      if (live.length && live.every(cell => cell.group === live[0].group)) liveBoard = live[0].group;
    }
    const cellsHTML = v.cells.map(cell => {
      const playable = v.legal ? playableSet.has(`${cell.r},${cell.c}`)
        : v.dropColumns ? false
          : v.board ? false
            : v.memory ? (!cell.matched && myTurn)
              : v.dots ? (cell.v === 'gap' && myTurn)
                : (cell.playable && myTurn) || false;
      const shape = v.dots
        ? (cell.v === 'dot' ? 'dot' : cell.v === 'gap' ? `gap ${cell.edge}` : cell.v === 'edge' ? `edge ${cell.edge}` : cell.v === 'filled' ? 'filled' : 'box')
        : v.bigGrid ? 'utile' : 'tile';
      const special = v.board ? (cell.snakes ? 'snake' : cell.ladders ? 'ladder' : '') : '';
      let extra = '';
      if (cell.dark) extra += 'dark ';
      if (v.bigGrid) {
        const brd = cell.group;
        if (v.groups && v.groups[brd]) extra += 'own1 ';
        if (cell.playable) extra += 'live ';
        if (cell.groupWin) extra += 'won ';
        if (liveBoard !== null && brd === liveBoard) extra += 'focus ';
      }
      const classes = ['bg-cell', shape, special, extra, playable ? 'playable clickable' : ''].filter(Boolean).join(' ');
      let label = cell.label || '';
      if (v.board) label = `${cell.label}${cell.snakes ? ' 🐍' : cell.ladders ? ' 🪜' : ''}${cell.players && cell.players.length ? '<br>' + cell.players.map(n => esc(n.slice(0, 6))).join(' ') : ''}`;
      const data = v.dots ? `data-edge="${cell.edge}" data-br="${cell.br}" data-bc="${cell.bc}"`
        : v.memory ? `data-index="${cell.r * cols + cell.c}"`
          : `data-r="${cell.r}" data-c="${cell.c}"`;
      const tint = v.bigGrid && v.groups && v.groups[cell.group] ? 'background:#eef4ff;' : '';
      return `<div class="${classes}" ${playable ? data : ''} style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.52)}px;${v.board ? 'font-size:11px;line-height:1.15;' : ''}${tint}">${label}</div>`;
    }).join('');

    const dropRow = v.dropColumns ? `<div class="bg-board" style="grid-template-columns:repeat(${cols},${48}px);padding:4px;box-shadow:none;border:0;margin:0 auto 0;">${v.dropColumns.map(c => `<div class="bg-cell tile playable" data-drop="${c}" style="width:48px;height:30px;font-size:16px;">▼</div>`).join('')}</div>` : '';

    return `
      ${turnLine(g)}
      ${v.hint ? `<div class="bg-sub">${esc(v.hint)}</div>` : ''}
      ${v.counts ? `<div class="bg-sub">⚫ ${v.counts[1]} · ⚪ ${v.counts[2]}</div>` : ''}
      ${v.scores ? `<div class="bg-sub">Boxes — ${esc(g.seats[0] ? g.seats[0].name : 'P1')}: ${v.scores[0] || 0} · ${esc(g.seats[1] ? g.seats[1].name : 'P2')}: ${v.scores[1] || 0}</div>` : ''}
      ${v.dice ? `<div class="bg-sub">${v.lastRoll ? `🎲 ${esc((g.seats[v.lastRoll.seat] || {}).name || '')} rolled ${v.lastRoll.roll}` : 'Roll the dice →'}</div>` : ''}
      ${dropRow}
      <div class="bg-board${v.bigGrid ? ' big' : ''}" style="grid-template-columns:repeat(${cols},${size}px);">${cellsHTML}</div>
      ${v.dice ? `<div class="bg-actions bj-actions"><button class="btn-gold" id="bgRoll" style="width:auto;opacity:${g.myTurn ? 1 : .55};">🎲 Roll the dice</button></div>` : ''}
      ${v.memory ? `<div class="bg-actions" style="gap:16px;">${g.seats.map((s, i) => `<span class="bg-seat ${g.turn === i ? 'active' : ''}">${esc(s.name)}: ${v.matches[i] || 0} pairs</span>`).join('')}</div>` : ''}
    `;
  }

  /* ---------------- ultimate tic-tac-toe ---------------- */
  function renderUltimate(g, send) {
    const v = g.view;
    const myTurn = g.mySeat === g.turn && g.phase === 'playing';
    const live = new Set(v.cells.filter(c => c.playable).map(c => c.group));
    const focus = live.size === 1 ? [...live][0] : null;
    const avail = Math.max(240, Math.min(window.innerWidth - 76, 620));
    const cellPx = Math.max(22, Math.min(42, Math.floor((Math.min(avail, 470) - 27 - 3 * 16) / 9)));
    const boards = [];
    for (let b = 0; b < 9; b++) {
      const cells = v.cells.filter(c => c.group === b).map(cell => {
        const playable = myTurn && cell.playable;
        const cls = ['ut-cell', playable ? 'playable clickable' : ''].filter(Boolean).join(' ');
        return `<div class="${cls}" ${playable ? `data-r="${cell.r}" data-c="${cell.c}"` : ''} style="width:${cellPx}px;height:${cellPx}px;font-size:${Math.round(cellPx * 0.56)}px;">${cell.label || ''}</div>`;
      }).join('');
      const win = v.groups && v.groups[b];
      const state = win ? 'won' : focus === null ? '' : (focus === b ? 'focus' : 'frozen');
      boards.push(`<div class="ut-board ${state}">${cells}${win ? `<div class="ut-stamp">${win === 'X' ? '✕' : '◯'}</div>` : ''}</div>`);
    }
    return `
      ${turnLine(g)}
      <div class="bg-sub">${esc(v.hint || '')}</div>
      <div class="ut-wrap" style="grid-template-columns:repeat(3, auto);">${boards.join('')}</div>`;
  }

  /* ---------------- battleship ---------------- */
  const SHIP_ROWS = 'ABCDEFGHIJ';
  function gridHTML(grid, playable) {
    const cells = grid.cells.map(cell => {
      const cls = ['bg-cell', cell.hit ? 'hit' : cell.miss ? 'miss' : cell.ship ? 'ship' : '',
        cell.group ? 'group' : '',
        playable && !cell.v ? 'playable clickable' : ''].filter(Boolean).join(' ');
      return `<div class="${cls}" ${playable && !cell.v ? `data-r="${cell.r}" data-c="${cell.c}"` : ''} style="width:28px;height:28px;"></div>`;
    }).join('');
    const cols = grid.cells.slice(0, 10).map(c => `<div class="bg-coord">${c.c + 1}</div>`).join('');
    const rows = grid.cells.filter(c => c.c === 0).map(c => `<div class="bg-coord">${SHIP_ROWS[c.r]}</div>`).join('');
    return `<div class="bg-waters-wrap">
      <div class="bg-waters-corner"></div>
      <div class="bg-waters-cols">${cols}</div>
      <div class="bg-waters-rows">${rows}</div>
      <div class="bg-waters" style="grid-template-columns:repeat(10,28px);">${cells}</div>
    </div>`;
  }
  function renderBattleship(g, send) {
    const v = g.view;
    return `
      ${turnLine(g)}
      <div class="bg-sub">Ships still afloat — you ${v.shipsLeft[g.mySeat] || 0} squares · enemy ${v.shipsLeft[1 - g.mySeat] || 0} squares</div>
      <div class="bg-dual">
        <div><h4>Your fleet</h4>${gridHTML(v.mine, false)}</div>
        <div><h4>Enemy waters — tap to fire</h4>${gridHTML(v.theirs, g.myTurn)}</div>
      </div>
    `;
  }

  /* ---------------- blackjack ---------------- */
  const RANK = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  function cardHTML(c) {
    if (!c) return '<div class="bj-card hidden">?</div>';
    const red = c.suit === 'h' || c.suit === 'd';
    return `<div class="bj-card ${red ? 'red' : ''}">${RANK[c.rank] || c.rank}${SUIT[c.suit]}</div>`;
  }
  function renderBlackjack(g, send) {
    const v = g.view;
    return `
      <div class="bj-table">
        <div style="text-align:center;font-weight:800;margin-bottom:4px;">Dealer ${v.dealer.total !== null ? `— ${v.dealer.total}` : ''}</div>
        <div class="bj-row">${v.dealer.cards.map(cardHTML).join('')}</div>
        ${v.hands.map(h => `
          <div class="bj-hand ${h.isMe ? 'mine' : ''}">
            <div class="bj-name">${esc(h.name)} ${h.isMe ? '(you)' : ''} — ${h.total} ${h.busted ? '· bust 💥' : h.standing ? '· standing' : ''}</div>
            <div class="bj-row">${h.cards.map(cardHTML).join('')}</div>
          </div>`).join('')}
        ${v.results ? `<div style="text-align:center;margin-top:10px;">
          ${v.results.map(r => `<div class="bj-result ${r.outcome === 'win' ? 'bj-win' : r.outcome === 'lose' || r.outcome === 'bust' ? 'bj-lose' : 'bj-push'}">
            ${esc(r.name)}: ${r.player} vs dealer ${r.dealer} — ${r.outcome.toUpperCase()}
          </div>`).join('')}
        </div>` : ''}
        ${g.phase === 'over' ? `<div style="text-align:center;margin-top:10px;font-weight:800;">🏁 ${esc(g.winner)}</div>` : ''}
        ${g.phase === 'playing' ? `<div class="bg-sub" style="color:#d9efe4;margin-top:8px;">${g.mySeat === g.turn ? 'Your call — hit or stand (auto-plays after 30s).' : `Waiting on ${esc((g.seats[g.turn] || {}).name || 'the table')}…`}</div>` : ''}
      </div>
      ${g.phase === 'playing' && v.canAct ? `<div class="bg-actions bj-actions">
        <button class="btn-green" id="bjHit" style="width:auto;padding:13px 26px;">👊 Hit</button>
        <button class="btn-ghost" id="bjStand" style="width:auto;padding:13px 26px;">✋ Stand</button>
      </div>` : ''}
      ${g.phase === 'over' ? `<div class="bg-actions bj-actions"><button class="btn-gold" id="bjAgain" style="width:auto;">🔁 Deal again</button></div>` : ''}
    `;
  }

  function render({ screen, state, socket, topbarHTML, wireTopbar, logHTML, chatHTML, wireChat }) {
    ensureCSS();
    const g = state.game;
    const view = g.view || {};
    const send = payload => socket.emit('gameAction', payload);

    const body = g.game === 'battleship' ? renderBattleship(g, send)
      : g.game === 'blackjack' ? renderBlackjack(g, send)
        : g.game === 'ultimatett' ? renderUltimate(g, send)
          : renderGrid(g, send);

    screen.innerHTML = `${topbarHTML(`🎲 <b>${esc(g.title || g.game)}</b>`)}
      <div class="panel" style="padding:16px !important;">
        <div class="bg-turn" style="color:#2f6bff;">${esc(g.title || '')}</div>
        ${seatChips(g)}
        ${body}
      </div>
      ${chatHTML ? chatHTML() : ''}
      ${logHTML ? logHTML() : ''}`;
    if (wireTopbar) wireTopbar();
    if (wireChat) wireChat();

    // --- wire clicks ---
    screen.querySelectorAll('[data-r][data-c]').forEach(el => {
      el.addEventListener('click', () => {
        const r = Number(el.dataset.r), c = Number(el.dataset.c);
        if (view.dropColumns) return send({ type: 'move', c });
        if (view.type === 'dual') return send({ type: 'move', r, c });
        if (view.dots) return;
        send({ type: 'move', r, c });
        fx('click');
      });
    });
    screen.querySelectorAll('[data-drop]').forEach(el => {
      el.addEventListener('click', () => { send({ type: 'move', c: Number(el.dataset.drop) }); fx('chip'); });
    });
    screen.querySelectorAll('[data-edge]').forEach(el => {
      el.addEventListener('click', () => {
        send({ type: 'move', edge: el.dataset.edge, br: Number(el.dataset.br), bc: Number(el.dataset.bc) });
        fx('click');
      });
    });
    screen.querySelectorAll('[data-index]').forEach(el => {
      el.addEventListener('click', () => { send({ type: 'move', index: Number(el.dataset.index) }); fx('card'); });
    });
    const rollBtn = $('bgRoll');
    if (rollBtn) rollBtn.onclick = () => { send({ type: 'move', roll: 1 + Math.floor(Math.random() * 6) }); fx('shuffle'); };
    const hit = $('bjHit');
    if (hit) hit.onclick = () => { send({ type: 'move', action: 'hit' }); fx('card'); };
    const stand = $('bjStand');
    if (stand) stand.onclick = () => { send({ type: 'move', action: 'stand' }); fx('click'); };
    const again = $('bjAgain');
    if (again) again.onclick = () => { socket.emit('gameAction', { type: 'nextRound' }); fx('shuffle'); };
  }

  window.BoardGamesUI = { render };
})();
