'use strict';
/* ============================================================================
   Board & table games — one shared turn engine, ten games.

   Every game plugs into the same shape so the server and the browser only need
   one integration:
     start() · addBot() · action(pid, data) · disconnect(pid) · publicState(id)
   Each game supplies: init(), view(seat), play(seat, data), bot(seat).

   Games: tic-tac-toe, ultimate tic-tac-toe, connect four, checkers, reversi,
          battleship, snakes & ladders, memory match, dots & boxes, blackjack.
   ========================================================================== */

const { BOT_NAMES, BOT_AVATARS } = require('./utils');
const ai = require('./ai');

const STEP = 50;                      // ms between ticks (bot pacing)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rnd = n => Math.floor(Math.random() * n);

class BoardEngine {
  constructor(room, broadcast, kind) {
    this.room = room;
    this.broadcast = broadcast;
    this.kind = kind;
    this.started = false;
    this.phase = 'lobby';             // lobby | playing | over
    this.turn = 0;                    // seat index
    this.winner = '';
    this.message = '';
    this.seats = [];
    this.destroyed = false;
    this.botDueAt = 0;
    this.timer = null;
    this.moveCount = 0;
    this.difficulty = ai.normalizeLevel(room.difficulty);
    this.scores = {};
  }

  /* ---------------- shared plumbing ---------------- */
  log(m) { this.room.log.push(m); if (this.room.log.length > 60) this.room.log.shift(); }
  seatCount() { return clamp(parseInt(this.room.size) || 2, 2, this.maxSeats ? this.maxSeats() : 4); }
  botName() {
    const used = this.room.players.map(p => p.name);
    const free = BOT_NAMES.filter(n => !used.includes(n));
    const name = free.length ? free[rnd(free.length)] : BOT_NAMES[rnd(BOT_NAMES.length)];
    return name;
  }
  addBot() {
    if (this.started || this.room.players.length >= this.seatCount()) return false;
    const name = this.botName();
    this.room.players.push({
      id: 'bot_' + Math.random().toString(36).slice(2, 9), name,
      avatar: BOT_AVATARS[this.room.players.length % BOT_AVATARS.length],
      isBot: true, connected: true, chips: 1000,
      sprite: (this.room.players.length * 3) % 20,
    });
    this.log(`🤖 ${name} takes a seat.`);
    return true;
  }
  start() {
    while (this.room.players.length < this.seatCount()) if (!this.addBot()) break;
    this.seats = this.room.players.slice(0, this.seatCount()).map((p, i) => ({ seat: i, pid: p.id, socketId: p.socketId, name: p.name, isBot: !!p.isBot }));
    this.started = true;
    this.phase = 'playing';
    this.winner = '';
    this.turn = 0;
    this.moveCount = 0;
    this.init();
    this.log(`▶️ ${this.title()} started — ${this.seats.map(s => s.name).join(' vs ')}.`);
    this.broadcast(false);
    this.scheduleBot();
    if (!this.timer) this.timer = setInterval(() => this.tick(), STEP);
  }
  tick() {
    if (this.destroyed) { clearInterval(this.timer); this.timer = null; return; }
    if (this.phase !== 'playing') return;
    if (this.turnTimeout && this.turnStartedAt && Date.now() - this.turnStartedAt > this.turnTimeout) {
      const data = this.bot(this.turn) || (this.fallbackMove ? this.fallbackMove(this.turn) : null);
      if (data) this.play(this.turn, data);
      this.broadcast(true);
      this.scheduleBot();
      return;
    }
    if (this.botDueAt && Date.now() >= this.botDueAt) {
      this.botDueAt = 0;
      this.takeBotTurn();
    }
  }
  scheduleBot() {
    this.botDueAt = 0;
    this.turnStartedAt = Date.now();
    if (this.phase !== 'playing') return;
    const seat = this.seats[this.turn];
    const auto = seat && (seat.isBot || (this.autoPaced && this.autoPaced.has(this.turn)));
    if (auto) this.botDueAt = Date.now() + (this.autoDelay || 700) + Math.random() * 900;
  }
  takeBotTurn() {
    if (this.phase !== 'playing') return;
    const seat = this.seats[this.turn];
    const auto = seat && (seat.isBot || (this.autoPaced && this.autoPaced.has(this.turn)));
    if (!seat || !auto) return;
    const data = this.bot(this.turn) || {};
    const res = this.play(this.turn, data);
    if (!res || !res.ok) {
      // fall back to any legal move so a bot never stalls a game
      const fallback = this.fallbackMove ? this.fallbackMove(this.turn) : null;
      if (fallback) this.play(this.turn, fallback);
      else this.advanceTurn();
    }
    this.broadcast(true);
    this.scheduleBot();
  }
  advanceTurn() {
    this.moveCount++;
    if (this.phase !== 'playing') return;
    let next = this.turn;
    for (let i = 1; i <= this.seats.length; i++) {
      const candidate = (this.turn + i) % this.seats.length;
      if (!this.skipped || !this.skipped.has(candidate)) { next = candidate; break; }
    }
    this.turn = next;
    if (this.onTurnStart) this.onTurnStart();
    this.scheduleBot();
  }
  finish(message) {
    if (this.phase === 'over') return;
    this.phase = 'over';
    this.winner = message;
    this.message = message;
    this.log(`🏁 ${message}`);
    this.botDueAt = 0;
    this.broadcast(false);
  }
  action(pid, data) {
    if (this.phase !== 'playing') return;
    const seat = this.seats.findIndex(s => s.pid === pid);
    if (seat < 0 || seat !== this.turn) return;
    const res = this.play(seat, data || {});
    if (res && !res.ok && res.error) this.sendError(pid, res.error);
    this.broadcast(false);
    this.scheduleBot();
  }
  sendError(pid, message) {
    const p = this.room.players.find(x => x.id === pid);
    if (p && p.socketId && this.io) this.io.to(p.socketId).emit('onlineError', message);
  }
  disconnect(pid) {
    const seat = this.seats.find(s => s.pid === pid);
    if (!seat) return;
    seat.isBot = true;
    this.log(`👋 ${seat.name} left — a bot takes over.`);
    this.scheduleBot();
    this.broadcast(false);
  }
  rankedPlayers() { return this.seats.map(s => ({ seat: s.seat, name: s.name, isBot: s.isBot })); }
  publicState(viewerId) {
    const meSeat = this.seats.find(s => s.pid === viewerId);
    return {
      players: this.room.players.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, isBot: p.isBot, connected: p.connected })),
      game: {
        kind: 'board', game: this.kind, phase: this.phase, turn: this.turn,
        seats: this.rankedPlayers(), mySeat: meSeat ? meSeat.seat : -1,
        myTurn: !!(meSeat && meSeat.seat === this.turn && this.phase === 'playing'),
        winner: this.winner, message: this.message,
        scores: this.scores, view: this.safeView(meSeat ? meSeat.seat : -1),
        title: this.title(),
      },
    };
  }
  safeView(seat) {
    try { return this.view(seat); } catch (_) { return { type: 'grid', cols: 3, rows: 3, cells: [], legend: [], placeholder: true }; }
  }
  title() {
    return {fivegrid:'Five-by-Five',misere4:'Misère Four-by-Four',nimlose:'Last Stone Loses', gomoku:'Gomoku', misere:'Misère Tic-Tac-Toe', fourline:'Four-by-Four', nim:'21 Stones', tictactoe: 'Tic-Tac-Toe', ultimatett: 'Ultimate Tic-Tac-Toe', connect4: 'Connect Four', checkers: 'Checkers', reversi: 'Reversi', battleship: 'Battleship', snakes: 'Snakes & Ladders', memory: 'Memory Match', dots: 'Dots & Boxes', blackjack: 'Blackjack' }[this.kind] || this.kind;
  }
}

/* ------------------------------------------------------------------ *
 * 1. Tic-Tac-Toe — perfect play available
 * ------------------------------------------------------------------ */
class TicTacToeEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'tictactoe'); }
  init() { this.board = Array(9).fill(null); this.phase = 'playing'; }
  view() {
    return { type: 'grid', cols: 3, rows: 3, cells: this.board.map((v, i) => ({ r: Math.floor(i / 3), c: i % 3, v, label: v === 'X' ? '✕' : v === 'O' ? '◯' : '' })), legend: ['✕', '◯'] };
  }
  play(seat, d) {
    const i = d.index !== undefined ? d.index : (d.r * 3 + d.c);
    if (i == null || i < 0 || i > 8 || this.board[i]) return { ok: false, error: 'That square is taken.' };
    this.board[i] = seat === 0 ? 'X' : 'O';
    const w = tttWinner(this.board);
    if (w) { this.scores[seat] = 1; return this.finish(`${this.seats[seat].name} wins! 🏆`) || { ok: true }; }
    if (this.board.every(Boolean)) return this.finish('A perfect draw! 🤝') || { ok: true };
    this.advanceTurn();
    return { ok: true };
  }
  bot(seat) {
    const level = ai.adaptiveLevel(this.difficulty, 0);
    const empty = this.board.map((v, i) => v ? null : i).filter(v => v !== null);
    if (level === 'easy' && Math.random() < 0.5) return { index: empty[rnd(empty.length)] };
    return { index: this.board.every(Boolean) ? 0 : bestTTTMove(this.board, seat === 0 ? 'X' : 'O') };
  }
  fallbackMove() { const empty = this.board.map((v, i) => v ? null : i).filter(v => v !== null); return empty.length ? { index: empty[0] } : null; }
}

function tttWinner(b) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a, c, d] of lines) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
  return null;
}
function bestTTTMove(board, me) {
  const other = me === 'X' ? 'O' : 'X';
  const empties = () => board.map((v, i) => v ? -1 : i).filter(i => i >= 0);
  const minimax = (b, turn, depth) => {
    const w = tttWinner(b);
    if (w) return w === me ? 10 - depth : depth - 10;
    if (b.every(Boolean)) return 0;
    let best = turn === me ? -Infinity : Infinity;
    for (const i of b.map((v, idx) => v ? -1 : idx).filter(idx => idx >= 0)) {
      b[i] = turn;
      const score = minimax(b, turn === me ? other : me, depth + 1);
      b[i] = null;
      best = turn === me ? Math.max(best, score) : Math.min(best, score);
    }
    return best;
  };
  let bestScore = -Infinity, bestMove = empties()[0];
  for (const i of empties()) {
    board[i] = me;
    const score = minimax(board, other, 1);
    board[i] = null;
    if (score > bestScore) { bestScore = score; bestMove = i; }
  }
  return bestMove;
}

/* ------------------------------------------------------------------ *
 * 2. Ultimate Tic-Tac-Toe
 * ------------------------------------------------------------------ */
class UltimateTTTEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'ultimatett'); }
  maxSeats() { return 2; }
  init() {
    this.sub = Array.from({ length: 9 }, () => Array(9).fill(null));
    this.subWinner = Array(9).fill(null);
    this.forceBoard = null;
    this.phase = 'playing';
  }
  view() {
    const cells = [];
    for (let br = 0; br < 3; br++) for (let bc = 0; bc < 3; bc++) {
      const b = br * 3 + bc;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        cells.push({
          r: br * 3 + r, c: bc * 3 + c,
          v: this.sub[b][r * 3 + c], label: this.sub[b][r * 3 + c] === 'X' ? '✕' : this.sub[b][r * 3 + c] === 'O' ? '◯' : '',
          group: b, groupWin: this.subWinner[b], playable: this.isPlayable(br * 3 + r, bc * 3 + c),
        });
      }
    }
    return {
      type: 'grid', cols: 9, rows: 9, cells, bigGrid: true,
      groups: Array.from({ length: 9 }, (_, i) => this.subWinner[i]),
      hint: this.forceBoard === null ? 'Play anywhere you like — the open board is highlighted.' : `You must play in the highlighted board (board ${this.forceBoard + 1}).`,
    };
  }
  isPlayable(bigR, bigC) {
    const b = Math.floor(bigR / 3) * 3 + Math.floor(bigC / 3);
    if (this.subWinner[b]) return false;
    if (this.forceBoard !== null && this.forceBoard !== b) return false;
    if (this.sub[b][(bigR % 3) * 3 + (bigC % 3)]) return false;
    return true;
  }
  play(seat, d) {
    const { r, c } = d;
    if (r == null || c == null) return { ok: false, error: 'Pick a square.' };
    if (!this.isPlayable(r, c)) return { ok: false, error: 'That square is not available right now.' };
    const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
    const inner = (r % 3) * 3 + (c % 3);
    this.sub[b][inner] = seat === 0 ? 'X' : 'O';
    const w = tttWinner(this.sub[b]);
    if (w) this.subWinner[b] = w;
    const overall = tttWinner(this.subWinner.map(v => v || null));
    if (overall) { this.scores[seat] = 1; return this.finish(`${this.seats[seat].name} wins the big board! 🏆`) || { ok: true }; }
    if (this.subWinner.every(Boolean)) return this.finish('Every board is decided — it\'s a draw! 🤝') || { ok: true };
    const nextBoard = inner;
    this.forceBoard = this.subWinner[nextBoard] ? null : nextBoard;
    this.advanceTurn();
    return { ok: true };
  }
  bot(seat) {
    const me = seat === 0 ? 'X' : 'O';
    const moves = [];
    for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) if (this.isPlayable(r, c)) moves.push({ r, c });
    if (!moves.length) return {};
    // prefer completing a local board, otherwise take the centre square of a free board
    for (const m of moves) {
      const b = Math.floor(m.r / 3) * 3 + Math.floor(m.c / 3);
      const copy = [...this.sub[b]];
      copy[(m.r % 3) * 3 + (m.c % 3)] = me;
      if (tttWinner(copy) === me) return m;
    }
    const centre = moves.find(m => m.r % 3 === 1 && m.c % 3 === 1);
    if (this.difficulty !== 'easy' && centre) return centre;
    return moves[rnd(moves.length)];
  }
  fallbackMove() {
    for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) if (this.isPlayable(r, c)) return { r, c };
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 3. Connect Four
 * ------------------------------------------------------------------ */
class Connect4Engine extends BoardEngine {
  constructor(room, b) { super(room, b, 'connect4'); }
  maxSeats() { return 2; }
  init() { this.grid = Array.from({ length: 6 }, () => Array(7).fill(null)); this.phase = 'playing'; }
  view() {
    const cells = [];
    for (let r = 0; r < 6; r++) for (let c = 0; c < 7; c++) cells.push({ r, c, v: this.grid[r][c], label: this.grid[r][c] === 1 ? '🔴' : this.grid[r][c] === 2 ? '🟡' : '' });
    return { type: 'grid', cols: 7, rows: 6, cells, dropColumns: this.openColumns() };
  }
  openColumns() { const out = []; for (let c = 0; c < 7; c++) if (!this.grid[0][c]) out.push(c); return out; }
  drop(col, who) {
    for (let r = 5; r >= 0; r--) if (!this.grid[r][col]) { this.grid[r][col] = who; return r; }
    return -1;
  }
  play(seat, d) {
    const col = d.c;
    if (!this.openColumns().includes(col)) return { ok: false, error: 'That column is full.' };
    this.drop(col, seat + 1);
    if (c4Win(this.grid, seat + 1)) { this.scores[seat] = 1; return this.finish(`${this.seats[seat].name} connects four! 🏆`) || { ok: true }; }
    if (!this.openColumns().length) return this.finish('Board full — a draw! 🤝') || { ok: true };
    this.advanceTurn();
    return { ok: true };
  }
  bot(seat) {
    const level = ai.adaptiveLevel(this.difficulty, 0);
    const cols = this.openColumns();
    if (level === 'easy') return { c: cols[rnd(cols.length)] };
    const depth = level === 'normal' ? 3 : level === 'hard' ? 5 : 6;
    return { c: c4Best(this.grid, seat + 1, depth) };
  }
  fallbackMove() { const cols = this.openColumns(); return cols.length ? { c: cols[0] } : null; }
}

const C4_ROWS = 6, C4_COLS = 7;
function c4Win(grid, who) {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < C4_ROWS; r++) for (let c = 0; c < C4_COLS; c++) {
    if (grid[r][c] !== who) continue;
    for (const [dr, dc] of dirs) {
      let n = 1;
      for (let k = 1; k < 4; k++) {
        const rr = r + dr * k, cc = c + dc * k;
        if (rr < 0 || rr >= C4_ROWS || cc < 0 || cc >= C4_COLS || grid[rr][cc] !== who) break;
        n++;
      }
      if (n >= 4) return true;
    }
  }
  return false;
}
function c4Drop(grid, col, who) {
  const g = grid.map(row => [...row]);
  for (let r = C4_ROWS - 1; r >= 0; r--) if (!g[r][col]) { g[r][col] = who; return g; }
  return null;
}
function c4Open(grid) { const o = []; for (let c = 0; c < C4_COLS; c++) if (!grid[0][c]) o.push(c); return o; }
function c4Score(grid, me) {
  // centre control + simple pattern weighting
  let score = 0;
  for (let r = 0; r < C4_ROWS; r++) for (let c = 0; c < C4_COLS; c++) {
    if (grid[r][c] !== me) continue;
    score += 4 - Math.abs(3 - c) * 0.5;
  }
  for (let r = 0; r < C4_ROWS; r++) for (let c = 0; c < C4_COLS - 3; c++) {
    const win = [grid[r][c], grid[r][c + 1], grid[r][c + 2], grid[r][c + 3]];
    score += windowScore(win, me);
  }
  for (let c = 0; c < C4_COLS; c++) for (let r = 0; r < C4_ROWS - 3; r++) {
    score += windowScore([grid[r][c], grid[r + 1][c], grid[r + 2][c], grid[r + 3][c]], me);
  }
  for (let r = 0; r < C4_ROWS - 3; r++) for (let c = 0; c < C4_COLS - 3; c++) {
    score += windowScore([grid[r][c], grid[r + 1][c + 1], grid[r + 2][c + 2], grid[r + 3][c + 3]], me);
    score += windowScore([grid[r][c + 3], grid[r + 1][c + 2], grid[r + 2][c + 1], grid[r + 3][c]], me);
  }
  return score;
}
function windowScore(cells, me) {
  const mine = cells.filter(v => v === me).length;
  const theirs = cells.filter(v => v && v !== me).length;
  if (mine && theirs) return 0;
  if (mine === 3) return 50;
  if (mine === 2) return 8;
  if (mine === 1) return 1;
  if (theirs === 3) return -55;
  if (theirs === 2) return -9;
  if (theirs === 1) return -1;
  return 0;
}
function c4Best(grid, me, depth) {
  const other = me === 1 ? 2 : 1;
  const moves = c4Open(grid);
  if (!moves.length) return 0;
  let best = moves[0], bestScore = -Infinity;
  for (const col of moves) {
    const g = c4Drop(grid, col, me);
    const score = c4Win(g, me) ? 100000 : -c4Minimax(g, other, me, depth - 1, -Infinity, Infinity);
    if (score > bestScore) { bestScore = score; best = col; }
  }
  return best;
}
function c4Minimax(grid, turn, me, depth, alpha, beta) {
  const other = turn === 1 ? 2 : 1;
  const moves = c4Open(grid);
  if (!moves.length || depth <= 0) return c4Score(grid, me);
  if (turn === me) {
    let best = -Infinity;
    for (const col of moves) {
      const g = c4Drop(grid, col, turn);
      const v = c4Win(g, turn) ? 100000 : c4Minimax(g, other, me, depth - 1, alpha, beta);
      best = Math.max(best, v); alpha = Math.max(alpha, v);
      if (alpha >= beta) break;
    }
    return best;
  }
  let best = Infinity;
  for (const col of moves) {
    const g = c4Drop(grid, col, turn);
    const v = c4Win(g, turn) ? -100000 : c4Minimax(g, other, me, depth - 1, alpha, beta);
    best = Math.min(best, v); beta = Math.min(beta, v);
    if (alpha >= beta) break;
  }
  return best;
}

/* ------------------------------------------------------------------ *
 * 4. Checkers
 * ------------------------------------------------------------------ */
class CheckersEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'checkers'); }
  maxSeats() { return 2; }
  init() {
    this.grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      if ((r + c) % 2 === 0) continue;
      if (r < 3) this.grid[r][c] = { p: 2, k: false };
      if (r > 4) this.grid[r][c] = { p: 1, k: false };
    }
    this.chain = null;              // seat that must continue a jump
    this.quietMoves = 0;            // moves without a capture, for the draw rule
    this.phase = 'playing';
  }
  view() {
    const cells = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const cell = this.grid[r][c];
      cells.push({
        r, c, dark: (r + c) % 2 === 1,
        v: cell ? cell.p : null, king: !!(cell && cell.k),
        label: cell ? (cell.p === 1 ? (cell.k ? '⛃' : '⛀') : (cell.k ? '⛁' : '⛂')) : '',
      });
    }
    const moves = this.movesFor(this.turn);
    return { type: 'grid', cols: 8, rows: 8, cells, legal: moves.map(m => [m.tr, m.tc]), source: moves.map(m => [m.fr, m.fc]), checkers: true };
  }
  pieces(seat) {
    const out = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const cell = this.grid[r][c];
      if (cell && cell.p === seat + 1) out.push({ r, c, k: cell.k });
    }
    return out;
  }
  movesFor(seat) {
    const who = seat + 1, jumps = [], steps = [];
    for (const { r, c, k } of this.pieces(seat)) {
      const dirs = k ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : (who === 1 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]);
      for (const [dr, dc] of dirs) {
        const mr = r + dr, mc = c + dc, jr = r + dr * 2, jc = c + dc * 2;
        if (jr >= 0 && jr < 8 && jc >= 0 && jc < 8) {
          const mid = this.grid[mr] && this.grid[mr][mc];
          if (mid && mid.p !== who && !this.grid[jr][jc]) jumps.push({ fr: r, fc: c, tr: jr, tc: jc });
        }
        if (mr >= 0 && mr < 8 && mc >= 0 && mc < 8 && !this.grid[mr][mc]) steps.push({ fr: r, fc: c, tr: mr, tc: mc });
      }
    }
    // captures are mandatory
    if (jumps.length) return jumps;
    if (this.chain === seat) return [];
    return steps;
  }
  play(seat, d) {
    if (this.chain !== null && this.chain !== seat) return { ok: false, error: 'Wait for the jump chain to finish.' };
    const moves = this.movesFor(seat);
    const m = moves.find(x => x.fr === d.r && x.fc === d.c && x.tr === d.tr && x.tc === d.tc)
      || moves.find(x => x.tr === d.tr && x.tc === d.tc && (d.r == null || x.fr === d.r));
    if (!m) return { ok: false, error: 'That move is not legal.' };
    const piece = this.grid[m.fr][m.fc];
    const jumped = Math.abs(m.tr - m.fr) === 2;
    if (jumped) { this.grid[(m.fr + m.tr) / 2][(m.fc + m.tc) / 2] = null; this.quietMoves = 0; }
    else this.quietMoves = (this.quietMoves || 0) + 1;
    // 60 quiet moves with material still on the board is a draw
    if (this.quietMoves >= 60) { this.finish('Draw — 60 moves without a capture. 🤝'); return { ok: true }; }
    this.grid[m.tr][m.tc] = piece;
    this.grid[m.fr][m.fc] = null;
    // promotion
    if (!piece.k && ((piece.p === 1 && m.tr === 0) || (piece.p === 2 && m.tr === 7))) { piece.k = true; this.log(`👑 ${this.seats[seat].name} crowned a king.`); }
    // continue a chain if another jump is available from the landing square
    if (jumped) {
      const more = this.jumpsFrom(seat, m.tr, m.tc, piece);
      if (more.length) { this.chain = seat; this.broadcast(false); return { ok: true }; }
    }
    this.chain = null;
    if (!this.pieces(1 - seat).length) { this.scores[seat] = 1; this.finish(`${this.seats[seat].name} wins — all pieces captured! 🏆`); return { ok: true }; }
    const otherMoves = this.movesFor(1 - seat);
    if (!otherMoves.length) { this.scores[seat] = 1; this.finish(`${this.seats[seat].name} wins — ${this.seats[1 - seat].name} has no moves! 🏆`); return { ok: true }; }
    this.advanceTurn();
    return { ok: true };
  }
  jumpsFrom(seat, r, c, piece) {
    const who = seat + 1, out = [];
    const dirs = piece.k ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : (who === 1 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]);
    for (const [dr, dc] of dirs) {
      const mr = r + dr, mc = c + dc, jr = r + dr * 2, jc = c + dc * 2;
      if (jr < 0 || jr > 7 || jc < 0 || jc > 7) continue;
      const mid = this.grid[mr] && this.grid[mr][mc];
      if (mid && mid.p !== who && !this.grid[jr][jc]) out.push({ fr: r, fc: c, tr: jr, tc: jc });
    }
    return out;
  }
  bot(seat) {
    const moves = this.movesFor(seat);
    if (!moves.length) return {};
    const level = ai.adaptiveLevel(this.difficulty, 0);
    if (level === 'easy') return moves[rnd(moves.length)];
    const scored = moves.map(m => {
      const jump = Math.abs(m.tr - m.fr) === 2;
      let score = jump ? 10 : 0;
      if (m.tr === 0 || m.tr === 7) score += 6;                 // promotion
      score += (3.5 - Math.abs(3.5 - m.tc)) * 0.6;              // centre control
      if (level !== 'normal') score += Math.random() * 0.4;
      return { m, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0].m;
  }
  fallbackMove() { const m = this.movesFor(this.turn); return m.length ? m[0] : null; }
}

/* ------------------------------------------------------------------ *
 * 5. Reversi
 * ------------------------------------------------------------------ */
class ReversiEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'reversi'); }
  maxSeats() { return 2; }
  init() {
    this.grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    this.grid[3][3] = 2; this.grid[4][4] = 2;
    this.grid[3][4] = 1; this.grid[4][3] = 1;
    this.phase = 'playing';
  }
  view() {
    const counts = this.count();
    const cells = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      cells.push({ r, c, v: this.grid[r][c], label: this.grid[r][c] === 1 ? '⚫' : this.grid[r][c] === 2 ? '⚪' : '' });
    }
    return { type: 'grid', cols: 8, rows: 8, cells, legal: this.legalMoves(this.turn).map(([r, c]) => [r, c]), othello: true, counts };
  }
  count() {
    let a = 0, b = 0;
    this.grid.forEach(row => row.forEach(v => { if (v === 1) a++; if (v === 2) b++; }));
    return { 1: a, 2: b };
  }
  flipsFor(seat, r, c) {
    const who = seat + 1, other = who === 1 ? 2 : 1;
    if (this.grid[r][c]) return [];
    const flips = [];
    for (const [dr, dc] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]) {
      const line = [];
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && this.grid[rr][cc] === other) { line.push([rr, cc]); rr += dr; cc += dc; }
      if (line.length && rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && this.grid[rr][cc] === who) flips.push(...line);
    }
    return flips;
  }
  legalMoves(seat) {
    const out = [];
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (this.flipsFor(seat, r, c).length) out.push([r, c]);
    return out;
  }
  play(seat, d) {
    const flips = this.flipsFor(seat, d.r, d.c);
    if (!flips.length) return { ok: false, error: 'You cannot place there.' };
    this.grid[d.r][d.c] = seat + 1;
    flips.forEach(([r, c]) => { this.grid[r][c] = seat + 1; });
    const next = 1 - seat;
    const nextMoves = this.legalMoves(next);
    if (!nextMoves.length) {
      const mine = this.legalMoves(seat);
      if (!mine.length) return this.settleScore() || { ok: true };
      this.message = `${this.seats[next].name} has no legal move — goes again.`;
      this.broadcast(false);
      return { ok: true };   // turn stays with the same player
    }
    this.advanceTurn();
    return { ok: true };
  }
  settleScore() {
    const counts = this.count();
    if (counts[1] === counts[2]) { this.finish(`Draw at ${counts[1]} discs each! 🤝`); return { ok: true }; }
    const winSeat = counts[1] > counts[2] ? 0 : 1;
    this.scores[winSeat] = Math.max(counts[1], counts[2]);
    this.finish(`${this.seats[winSeat].name} wins ${Math.max(counts[1], counts[2])}–${Math.min(counts[1], counts[2])}! 🏆`);
    return { ok: true };
  }
  bot(seat) {
    const moves = this.legalMoves(seat);
    if (!moves.length) return {};
    const level = ai.adaptiveLevel(this.difficulty, 0);
    const scored = moves.map(([r, c]) => {
      const flips = this.flipsFor(seat, r, c).length;
      let score = flips;
      if ((r === 0 || r === 7) && (c === 0 || c === 7)) score += 6;   // corners are gold
      else if (r === 0 || r === 7 || c === 0 || c === 7) score -= 2;
      return { r, c, score: level === 'easy' ? Math.random() * 10 : score };
    }).sort((a, b) => b.score - a.score);
    return { r: scored[0].r, c: scored[0].c };
  }
  fallbackMove() { const m = this.legalMoves(this.turn); return m.length ? { r: m[0][0], c: m[0][1] } : null; }
}

/* ------------------------------------------------------------------ *
 * 6. Battleship
 * ------------------------------------------------------------------ */
const SHIPS = [5, 4, 3, 3, 2];
class BattleshipEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'battleship'); }
  maxSeats() { return 2; }
  init() {
    this.grids = [this.emptyGrid(), this.emptyGrid()];     // 10 = ship, 11 = hit ship, 12 = miss
    this.ready = [false, false];
    this.phase = 'playing';
    this.placeFleet(0); this.placeFleet(1);                // bots/humans both get a random fleet, humans may re-roll
    this.stage = 'battle';
  }
  emptyGrid() { return Array.from({ length: 10 }, () => Array(10).fill(0)); }
  placeFleet(seat) {
    const g = this.emptyGrid();
    for (const size of SHIPS) {
      let placed = false, guard = 0;
      while (!placed && guard++ < 400) {
        const horiz = Math.random() < 0.5;
        const r = rnd(10 - (horiz ? 0 : size)), c = rnd(10 - (horiz ? size : 0));
        const cells = Array.from({ length: size }, (_, i) => horiz ? [r, c + i] : [r + i, c]);
        if (cells.every(([rr, cc]) => g[rr][cc] === 0)) { cells.forEach(([rr, cc]) => { g[rr][cc] = 10; }); placed = true; }
      }
    }
    this.grids[seat] = g;
  }
  view(seat) {
    if (seat < 0) seat = 0;
    const enemy = this.grids[1 - seat], mine = this.grids[seat];
    const mk = (grid, hideShips) => {
      const cells = [];
      for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) {
        const v = grid[r][c];
        cells.push({
          r, c,
          v: v === 12 ? 'miss' : v === 11 ? 'hit' : v === 10 ? 'ship' : null,
          miss: v === 12, hit: v === 11, ship: v === 10 && !hideShips, group: !!hideShips || (r + c) % 2 === 1,
        });
      }
      return { cols: 10, rows: 10, cells };
    };
    return {
      type: 'dual',
      mine: mk(mine, false),
      theirs: mk(enemy, true),
      myTurn: seat === this.turn,
      shipsLeft: [this.shipsLeft(0), this.shipsLeft(1)],
      labels: ['Your fleet', this.seats[1 - seat] ? `${this.seats[1 - seat].name}'s waters` : 'Enemy waters'],
    };
  }
  shipsLeft(seat) {
    let n = 0;
    this.grids[seat].forEach(row => row.forEach(v => { if (v === 10) n++; }));
    return n;
  }
  play(seat, d) {
    const { r, c } = d;
    if (r == null || c == null || r < 0 || r > 9 || c < 0 || c > 9) return { ok: false, error: 'Pick a square in enemy waters.' };
    const target = this.grids[1 - seat];
    if (target[r][c] === 11 || target[r][c] === 12) return { ok: false, error: 'You already fired there.' };
    const hit = target[r][c] === 10;
    target[r][c] = hit ? 11 : 12;
    this.log(hit ? `💥 ${this.seats[seat].name} hits at ${String.fromCharCode(65 + c)}${r + 1}!` : `🌊 ${this.seats[seat].name} misses at ${String.fromCharCode(65 + c)}${r + 1}.`);
    if (!this.shipsLeft(1 - seat)) {
      this.scores[seat] = 1;
      this.finish(`${this.seats[seat].name} sinks the whole fleet and wins! 🏆`);
      return { ok: true };
    }
    this.advanceTurn();
    return { ok: true };
  }
  bot(seat) {
    const target = this.grids[1 - seat];     // only read fired/ship-hit marks, never hidden ships
    const open = [];
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) if (target[r][c] === 0 || target[r][c] === 10) open.push([r, c]);
    if (!open.length) return {};
    if (this.difficulty !== 'easy') {
      const hits = [];
      for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) if (target[r][c] === 11) hits.push([r, c]);
      if (hits.length) {
        // finish a wounded ship: keep firing along the line already found
        const rowHit = hits.find(([r]) => hits.some(([r2, c2]) => r2 === r && c2 !== target[r].indexOf(11)));
        void rowHit;
        const candidates = [];
        for (const [hr, hc] of hits) for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const rr = hr + dr, cc = hc + dc;
          if (rr >= 0 && rr < 10 && cc >= 0 && cc < 10 && (target[rr][cc] === 0 || target[rr][cc] === 10)) candidates.push([rr, cc]);
        }
        if (candidates.length) {
          // extend in the same direction as an existing pair when possible
          const scored = candidates.map(([r, c]) => {
            let s2 = 0;
            if (candidates.some(([r2, c2]) => r2 === r && Math.abs(c2 - c) === 1)) s2 += 2;
            if (candidates.some(([r2, c2]) => c2 === c && Math.abs(r2 - r) === 1)) s2 += 2;
            return { r, c, s2 };
          }).sort((a, b) => b.s2 - a.s2);
          return { r: scored[0].r, c: scored[0].c };
        }
      }
      // hunt mode: checkerboard pattern halves the wasted shots
      const par = open.filter(([r, c]) => (r + c) % 2 === 0);
      const pool = par.length ? par : open;
      const [r, c] = pool[rnd(pool.length)];
      return { r, c };
    }
    const [r, c] = open[rnd(open.length)];
    return { r, c };
  }
  fallbackMove() {
    const target = this.grids[1 - this.turn];
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) if (target[r][c] === 0 || target[r][c] === 10) return { r, c };
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 7. Snakes & Ladders
 * ------------------------------------------------------------------ */
const SNAKES = { 16: 6, 47: 26, 49: 11, 56: 53, 62: 19, 64: 60, 87: 24, 93: 73, 95: 75, 98: 78 };
const LADDERS = { 1: 38, 4: 14, 9: 31, 21: 42, 28: 84, 36: 44, 51: 67, 71: 91, 80: 100 };
class SnakesEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'snakes'); }
  maxSeats() { return 4; }
  init() {
    this.pos = this.seats.map(() => 0);
    this.lastRoll = null;
    this.phase = 'playing';
  }
  cellFor(n) {
    // 10x10 boustrophedon board, 1 at bottom-left
    const idx = n - 1;
    const row = Math.floor(idx / 10);
    const col = (row % 2 === 0) ? idx % 10 : 9 - (idx % 10);
    return { r: 9 - row, c: col };
  }
  view() {
    const cells = [];
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) {
      const n = this.numberAt(r, c);
      const here = this.seats.map((s, i) => this.pos[i] === n ? s.name : null).filter(Boolean);
      cells.push({ r, c, v: n, label: String(n), snakes: !!SNAKES[n], ladders: !!LADDERS[n], players: here, tokens: here.length });
    }
    return { type: 'grid', cols: 10, rows: 10, cells, board: true, positions: this.pos.slice(), lastRoll: this.lastRoll, dice: true };
  }
  numberAt(r, c) {
    const row = 9 - r;
    const idx = row * 10 + (row % 2 === 0 ? c : 9 - c);
    return idx + 1;
  }
  play(seat, d) {
    if (seat !== this.turn) return { ok: false, error: 'Wait for your turn to roll.' };
    const roll = d.roll ? clamp(parseInt(d.roll), 1, 6) : 1 + rnd(6);
    this.lastRoll = { seat, roll };
    let target = this.pos[seat] + roll;
    if (target > 100) target = this.pos[seat];           // must land exactly
    let note = '';
    if (SNAKES[target]) { note = ` 🐍 snake down to ${SNAKES[target]}`; target = SNAKES[target]; }
    else if (LADDERS[target]) { note = ` 🪜 ladder up to ${LADDERS[target]}`; target = LADDERS[target]; }
    this.pos[seat] = target;
    this.log(`🎲 ${this.seats[seat].name} rolls ${roll}${note} — now on ${target}.`);
    if (target === 100) {
      this.scores[seat] = 1;
      this.finish(`${this.seats[seat].name} reaches 100 and wins! 🏆`);
      return { ok: true };
    }
    this.advanceTurn();
    return { ok: true };
  }
  bot() { return { roll: 1 + rnd(6) }; }
}

/* ------------------------------------------------------------------ *
 * 8. Memory Match
 * ------------------------------------------------------------------ */
class MemoryEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'memory'); }
  maxSeats() { return 4; }
  init() {
    const symbols = ['🍒', '🍋', '🍇', '🍉', '🥝', '🍑', '🍍', '🥥', '🌽'];
    const deck = [];
    symbols.forEach(s => { deck.push(s); deck.push(s); });
    for (let i = deck.length - 1; i > 0; i--) { const j = rnd(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    this.cards = deck.map((symbol, i) => ({ i, symbol, matched: false, open: false }));
    this.flipped = [];
    this.scores = {};
    this.seats.forEach((s, i) => { this.scores[i] = 0; });
    this.phase = 'playing';
  }
  view() {
    const cells = this.cards.map((card, i) => ({
      r: Math.floor(i / 6), c: i % 6,
      v: card.matched ? 'matched' : (card.open ? 'open' : 'back'),
      label: card.matched || card.open ? card.symbol : '❔',
      matched: card.matched,
    }));
    return { type: 'grid', cols: 6, rows: 3, cells, memory: true, matches: this.scores };
  }
  play(seat, d) {
    if (this.pendingReveal) return { ok: false, error: 'Give it a moment…' };
    if (this.flipped.length >= 2) return { ok: false, error: 'Give it a moment…' };
    const card = this.cards[d.index];
    if (!card || card.matched || card.open) return { ok: false, error: 'Pick a face-down card.' };
    card.open = true;
    this.flipped.push(card.i);
    if (this.flipped.length === 2) {
      const [a, b] = this.flipped.map(i => this.cards[i]);
      if (a.symbol === b.symbol) {
        a.matched = b.matched = true;
        a.open = b.open = false;
        this.scores[seat] = (this.scores[seat] || 0) + 1;
        this.flipped = [];
        this.log(`✨ ${this.seats[seat].name} finds a pair of ${a.symbol}.`);
        if (this.cards.every(c => c.matched)) {
          const best = Object.entries(this.scores).sort((x, y) => y[1] - x[1])[0];
          this.scores[Number(best[0])] = this.scores[Number(best[0])];
          this.finish(`${this.seats[Number(best[0])].name} wins with ${best[1]} pairs! 🏆`);
        }
        return { ok: true };   // a match means another go
      }
      // mismatch: keep both cards visible for a moment, then pass the turn
      this.pendingReveal = { at: Date.now() + 1400, ids: [a.i, b.i] };
      this.message = 'No match — turn passes.';
      return { ok: true };
    }
    return { ok: true };
  }
  bot(seat) {
    const hidden = this.cards.filter(c => !c.matched && !c.open);
    if (!hidden.length) return {};
    if (this.difficulty !== 'easy' && this.flipped.length === 0) {
      // remember a known pair from earlier reveals
      const known = this.memoryKnown || {};
      const pairs = Object.entries(known).filter(([, idx]) => idx.length >= 2 && idx.every(i => !this.cards[i].matched));
      if (pairs.length) {
        const [sym, idx] = pairs[0];
        this.pendingSymbol = sym;
        return { index: idx[0] };
      }
    }
    if (this.flipped.length === 1 && this.difficulty === 'expert') {
      const first = this.cards[this.flipped[0]];
      const match = hidden.find(c => c.symbol === first.symbol);
      if (match) return { index: match.i };
    }
    return { index: hidden[rnd(hidden.length)].i };
  }
  /** Called by the shared tick so mismatches resolve without relying on timers. */
  tick() {
    if (this.pendingReveal && Date.now() >= this.pendingReveal.at) {
      const [x, y] = this.pendingReveal.ids;
      if (this.cards[x]) this.cards[x].open = false;
      if (this.cards[y]) this.cards[y].open = false;
      this.pendingReveal = null;
      this.flipped = [];
      this.advanceTurn();
      this.broadcast(false);
      this.scheduleBot();
    }
    super.tick();
  }
  onTurnStart() {
    // remember revealed cards for future bot turns
    if (!this.memoryKnown) this.memoryKnown = {};
    this.cards.forEach(c => {
      if (!this.memoryKnown[c.symbol]) this.memoryKnown[c.symbol] = [];
      if (!this.memoryKnown[c.symbol].includes(c.i)) this.memoryKnown[c.symbol].push(c.i);
    });
  }
  fallbackMove() { const hidden = this.cards.filter(c => !c.matched && !c.open); return hidden.length ? { index: hidden[0].i } : null; }
}

/* ------------------------------------------------------------------ *
 * 9. Dots & Boxes
 * ------------------------------------------------------------------ */
class DotsEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'dots'); }
  maxSeats() { return 2; }
  init() {
    this.n = 5;                       // 5x5 dots → 4x4 boxes
    this.h = Array.from({ length: this.n }, () => Array(this.n - 1).fill(false));   // horizontal edges
    this.v = Array.from({ length: this.n - 1 }, () => Array(this.n).fill(false));   // vertical edges
    this.owner = Array.from({ length: this.n - 1 }, () => Array(this.n - 1).fill(null));
    this.scores = { 0: 0, 1: 0 };
    this.phase = 'playing';
  }
  boxesDone() { return this.owner.flat().filter(v => v !== null).length; }
  view() {
    const cells = [];
    for (let r = 0; r < this.n * 2 - 1; r++) for (let c = 0; c < this.n * 2 - 1; c++) {
      const evenR = r % 2 === 0, evenC = c % 2 === 0;
      if (evenR && evenC) { cells.push({ r, c, v: 'dot' }); continue; }
      if (evenR) { // horizontal edge between dots
        const br = r / 2, bc = (c - 1) / 2;
        cells.push({ r, c, v: this.h[br][bc] ? 'edge' : 'gap', edge: 'h', br, bc, owner: this.h[br][bc] ? 'on' : null });
      } else if (evenC) {
        const br = (r - 1) / 2, bc = c / 2;
        cells.push({ r, c, v: this.v[br][bc] ? 'edge' : 'gap', edge: 'v', br, bc, owner: this.v[br][bc] ? 'on' : null });
      } else {
        const br = (r - 1) / 2, bc = (c - 1) / 2;
        const o = this.owner[br][bc];
        cells.push({ r, c, v: o === null ? 'box' : 'filled', owner: o, label: o === 0 ? '1' : o === 1 ? '2' : '' });
      }
    }
    return { type: 'grid', cols: this.n * 2 - 1, rows: this.n * 2 - 1, cells, dots: true, scores: this.scores };
  }
  play(seat, d) {
    const { edge, br, bc } = d;
    if (edge === 'h') { if (this.h[br][bc]) return { ok: false, error: 'That line is already drawn.' }; this.h[br][bc] = true; }
    else if (edge === 'v') { if (this.v[br][bc]) return { ok: false, error: 'That line is already drawn.' }; this.v[br][bc] = true; }
    else return { ok: false, error: 'Pick a line.' };
    let claimed = 0;
    for (let r = 0; r < this.n - 1; r++) for (let c = 0; c < this.n - 1; c++) {
      if (this.owner[r][c] !== null) continue;
      if (this.h[r][c] && this.h[r + 1][c] && this.v[r][c] && this.v[r][c + 1]) { this.owner[r][c] = seat; claimed++; }
    }
    if (claimed) this.scores[seat] = (this.scores[seat] || 0) + claimed;
    if (this.boxesDone() === (this.n - 1) * (this.n - 1)) {
      const a = this.scores[0] || 0, b = this.scores[1] || 0;
      if (a === b) { this.finish(`Draw — ${a} boxes each! 🤝`); return { ok: true }; }
      const winSeat = a > b ? 0 : 1;
      this.scores[winSeat] = Math.max(a, b);
      this.finish(`${this.seats[winSeat].name} wins ${Math.max(a, b)}–${Math.min(a, b)}! 🏆`);
      return { ok: true };
    }
    if (!claimed) this.advanceTurn();
    return { ok: true };   // claiming a box keeps your turn
  }
  bot(seat) {
    const options = [];
    for (let r = 0; r < this.n; r++) for (let c = 0; c < this.n - 1; c++) if (!this.h[r][c]) options.push({ edge: 'h', br: r, bc: c });
    for (let r = 0; r < this.n - 1; r++) for (let c = 0; c < this.n; c++) if (!this.v[r][c]) options.push({ edge: 'v', br: r, bc: c });
    if (!options.length) return {};
    if (this.difficulty === 'easy') return options[rnd(options.length)];
    // take a box if available, otherwise prefer lines that do not hand one over
    const safe = options.filter(o => !this.givesBox(o));
    const scoring = options.filter(o => this.completesBox(o));
    if (scoring.length) return scoring[0];
    const pool = safe.length ? safe : options;
    return pool[rnd(pool.length)];
  }
  edgeOn(edge, r, c) {
    if (edge === 'h') return r >= 0 && r < this.n && c >= 0 && c < this.n - 1 && this.h[r][c];
    return r >= 0 && r < this.n - 1 && c >= 0 && c < this.n && this.v[r][c];
  }
  completesBox(o) {
    const test = this.boxesAfter(o);
    return test.completed > 0;
  }
  givesBox(o) {
    return this.boxesAfter(o).given > 0;
  }
  boxesAfter(o) {
    const h = this.h.map(r => [...r]), v = this.v.map(r => [...r]);
    if (o.edge === 'h') h[o.br][o.bc] = true; else v[o.br][o.bc] = true;
    let completed = 0, given = 0;
    for (let r = 0; r < this.n - 1; r++) for (let c = 0; c < this.n - 1; c++) {
      if (this.owner[r][c] !== null) continue;
      const before = this.h[r][c] && this.h[r + 1][c] && this.v[r][c] && this.v[r][c + 1];
      const after = h[r][c] && h[r + 1][c] && v[r][c] && v[r][c + 1];
      if (!before && after && (!this.owner[r][c] && this.owner[r][c] !== 0)) { completed++; given++; }
    }
    return { completed, given };
  }
  fallbackMove() { const o = []; for (let r = 0; r < this.n; r++) for (let c = 0; c < this.n - 1; c++) if (!this.h[r][c]) o.push({ edge: 'h', br: r, bc: c }); for (let r = 0; r < this.n - 1; r++) for (let c = 0; c < this.n; c++) if (!this.v[r][c]) o.push({ edge: 'v', br: r, bc: c }); return o.length ? o[0] : null; }
}

/* ------------------------------------------------------------------ *
 * 10. Blackjack (everyone against the dealer)
 * ------------------------------------------------------------------ */
class BlackjackEngine extends BoardEngine {
  constructor(room, b) { super(room, b, 'blackjack'); }
  maxSeats() { return 4; }
  init() {
    this.deck = freshDeck();
    this.hands = this.seats.map(() => []);
    this.standing = this.seats.map(() => false);
    this.busted = this.seats.map(() => false);
    this.dealer = [];
    this.stage = 'playing';
    this.scores = {};
    this.seats.forEach((s, i) => { this.scores[i] = 0; });
    this.turnTimeout = 30000;         // a stalling player never freezes the table
    this.deal();
    this.phase = 'playing';
  }
  deal() {
    this.seats.forEach((s, i) => { this.hands[i] = [this.draw(), this.draw()]; });
    this.dealer = [this.draw(), this.draw()];
    if (bjValue(this.dealer) === 21) this.dealerDone = true;
  }
  draw() {
    if (!this.deck.length) this.deck = freshDeck();
    return this.deck.pop();
  }
  view(seat) {
    const dealerVisible = this.stage === 'done';
    return {
      type: 'blackjack',
      dealer: { cards: this.dealer.map((c, i) => (i === 1 && !dealerVisible) ? null : c), total: dealerVisible ? bjValue(this.dealer) : null },
      hands: this.hands.map((h, i) => ({ seat: i, name: this.seats[i].name, cards: h, total: bjValue(h), standing: this.standing[i], busted: this.busted[i], isMe: i === seat })),
      mySeat: seat,
      canAct: seat === this.turn && this.stage === 'playing' && !this.standing[seat] && !this.busted[seat] && this.hands[seat].length > 0,
      results: this.results || null,
      wins: this.scores,
    };
  }
  play(seat, d) {
    if (this.stage !== 'playing') return { ok: false, error: 'The hand is finished.' };
    if (d.action === 'hit') {
      this.hands[seat].push(this.draw());
      if (bjValue(this.hands[seat]) > 21) {
        this.busted[seat] = true;
        this.log(`💥 ${this.seats[seat].name} busts with ${bjValue(this.hands[seat])}.`);
        this.advanceTurn();
      }
      this.checkDone();
      return { ok: true };
    }
    if (d.action === 'stand') {
      this.standing[seat] = true;
      this.log(`✋ ${this.seats[seat].name} stands on ${bjValue(this.hands[seat])}.`);
      this.advanceTurn();
      this.checkDone();
      return { ok: true };
    }
    return { ok: false, error: 'Choose hit or stand.' };
  }
  checkDone() {
    if (this.stage !== 'playing') return;
    const stillPlaying = this.seats.some((s, i) => !this.standing[i] && !this.busted[i]);
    if (stillPlaying) return;
    this.stage = 'done';
    // dealer draws to 17
    while (bjValue(this.dealer) < 17) this.dealer.push(this.draw());
    const dv = bjValue(this.dealer);
    this.results = this.seats.map((s, i) => {
      const pv = bjValue(this.hands[i]);
      const outcome = this.busted[i] ? 'bust' : dv > 21 ? 'win' : pv > dv ? 'win' : pv === dv ? 'push' : 'lose';
      if (outcome === 'win') this.scores[i] = (this.scores[i] || 0) + 1;
      return { seat: i, name: s.name, player: pv, dealer: dv, outcome };
    });
    const winners = this.results.filter(r => r.outcome === 'win');
    this.log(`🃏 Dealer finishes on ${dv}.`);
    if (!winners.length) { this.finish('The dealer takes that hand.'); return; }
    if (winners.length === 1) { this.scores[winners[0].seat] = this.scores[winners[0].seat]; this.finish(`${winners[0].name} beats the dealer! 🏆`); return; }
    this.finish(`${winners.map(w => w.name).join(' & ')} beat the dealer! 🏆`);
  }
  bot(seat) {
    const total = bjValue(this.hands[seat]);
    // simple but sound basic-strategy rule: hit to 17, stand on 17+
    if (total < 17 && Math.random() < (this.difficulty === 'easy' ? 0.7 : 0.95)) return { action: 'hit' };
    return { action: 'stand' };
  }
  restartRound() {
    this.deck = freshDeck();
    this.standing = this.seats.map(() => false);
    this.busted = this.seats.map(() => false);
    this.results = null;
    this.stage = 'playing';
    this.phase = 'playing';
    this.turn = 0;
    this.deal();
    this.broadcast(false);
    this.scheduleBot();
  }
}
function freshDeck() {
  const deck = [];
  for (const suit of ['s', 'h', 'd', 'c']) for (let rank = 2; rank <= 14; rank++) deck.push({ suit, rank });
  for (let i = deck.length - 1; i > 0; i--) { const j = rnd(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return deck;
}
function bjValue(cards) {
  let total = 0, aces = 0;
  for (const c of cards) {
    if (!c) continue;
    if (c.rank === 14) { total += 11; aces++; }
    else total += Math.min(10, c.rank);
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}


/* Additional strategy games share a compact accessible board renderer. */
class LineGame extends BoardEngine {
  constructor(room,b,kind){super(room,b,kind)}
  maxSeats(){return 2}
  init(){this.n=this.kind==='gomoku'?9:this.kind==='fivegrid'?5:(this.kind==='fourline'||this.kind==='misere4')?4:3;this.goal=this.kind==='gomoku'?5:this.kind==='fivegrid'?4:3;this.board=Array(this.n*this.n).fill(null);this.phase='playing'}
  view(){return {type:'grid',rows:this.n,cols:this.n,hint:(this.kind==='misere'||this.kind==='misere4')?'Avoid making three in a row: the player who makes a line loses.':`Make ${this.goal} in a row to win.`,cells:this.board.map((v,i)=>({r:Math.floor(i/this.n),c:i%this.n,label:v===1?'✕':v===2?'◯':'',playable:!v}))}}
  line(i,v){let r=Math.floor(i/this.n),c=i%this.n;return [[1,0],[0,1],[1,1],[1,-1]].some(([dr,dc])=>{let count=1;for(const sign of [-1,1]){let y=r+dr*sign,x=c+dc*sign;while(y>=0&&y<this.n&&x>=0&&x<this.n&&this.board[y*this.n+x]===v){count++;y+=dr*sign;x+=dc*sign}}return count>=this.goal})}
  play(seat,d){let r=Number(d.r),c=Number(d.c);if(!Number.isInteger(r)||!Number.isInteger(c)||r<0||c<0||r>=this.n||c>=this.n||this.board[r*this.n+c])return {ok:false,error:'Choose an empty square.'};let i=r*this.n+c;this.board[i]=seat+1;if(this.line(i,seat+1)){let winner=(this.kind==='misere'||this.kind==='misere4')?1-seat:seat;this.scores[winner]=1;this.finish(`${this.seats[winner].name} wins! 🏆`);return {ok:true}}if(this.board.every(Boolean)){this.finish('Draw! 🤝');return {ok:true}}this.advanceTurn();return {ok:true}}
  bot(seat){let empty=this.board.map((v,i)=>v?-1:i).filter(i=>i>=0);if(!empty.length)return null;let score=i=>{let own=seat+1,opp=2-seat;this.board[i]=own;let win=this.line(i,own);this.board[i]=opp;let block=this.line(i,opp);this.board[i]=null;let r=Math.floor(i/this.n),c=i%this.n;let near=0;for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=1;dc++){let y=r+dr,x=c+dc;if(y>=0&&x>=0&&y<this.n&&x<this.n&&this.board[y*this.n+x])near++}return ((this.kind==='misere'||this.kind==='misere4')?(win?-10000:0):(win?10000:0)+(block?5000:0))+near*5-Math.abs(r-(this.n-1)/2)-Math.abs(c-(this.n-1)/2)+Math.random()*3};let i=(this.difficulty==='easy'&&Math.random()<.45)?empty[rnd(empty.length)]:empty.sort((a,b)=>score(b)-score(a))[0];return {r:Math.floor(i/this.n),c:i%this.n}}
}
class NimEngine extends BoardEngine {
 constructor(room,b,kind='nim'){super(room,b,kind)} maxSeats(){return 2} init(){this.remaining=21;this.phase='playing'}
 view(){return {type:'grid',rows:3,cols:7,hint:`${this.remaining} stones remain. Take 1, 2 or 3 by tapping one of the last three. ${this.kind==='nimlose'?'Take the last stone and you lose.':'Take the last stone to win.'}`,cells:Array.from({length:21},(_,i)=>({r:Math.floor(i/7),c:i%7,label:i<this.remaining?'●':'',playable:i<this.remaining&&i>=this.remaining-3}))}}
 play(seat,d){let r=Number(d.r),c=Number(d.c),i=r*7+c;if(!Number.isInteger(r)||!Number.isInteger(c)||r<0||r>=3||c<0||c>=7||i>=this.remaining||i<this.remaining-3)return {ok:false,error:'Take one to three stones.'};this.remaining=i;if(!i){let winner=this.kind==='nimlose'?1-seat:seat;this.scores[winner]=1;this.finish(`${this.seats[winner].name} wins! 🏆`)}else this.advanceTurn();return {ok:true}}
 bot(){let take=(this.kind==='nimlose'?(this.remaining-1)%4:this.remaining%4)||1;if(this.difficulty==='easy'&&Math.random()<.5)take=1+rnd(Math.min(3,this.remaining));let i=this.remaining-take;return {r:Math.floor(i/7),c:i%7}}
}
class NimLoseEngine extends NimEngine {constructor(r,b){super(r,b,'nimlose')}}
class FiveGridEngine extends LineGame {constructor(r,b){super(r,b,'fivegrid')}}
class Misere4Engine extends LineGame {constructor(r,b){super(r,b,'misere4')}}
class GomokuEngine extends LineGame {constructor(r,b){super(r,b,'gomoku')}}
class MisereEngine extends LineGame {constructor(r,b){super(r,b,'misere')}}
class FourLineEngine extends LineGame {constructor(r,b){super(r,b,'fourline')}}
module.exports = {
  BoardEngine,
  TicTacToeEngine, UltimateTTTEngine, Connect4Engine, CheckersEngine, ReversiEngine,
  BattleshipEngine, SnakesEngine, MemoryEngine, DotsEngine, BlackjackEngine,
  GAMES: {
    fivegrid: FiveGridEngine, misere4: Misere4Engine, nimlose: NimLoseEngine, gomoku: GomokuEngine, misere: MisereEngine, fourline: FourLineEngine, nim: NimEngine,
    tictactoe: TicTacToeEngine, ultimatett: UltimateTTTEngine, connect4: Connect4Engine,
    checkers: CheckersEngine, reversi: ReversiEngine, battleship: BattleshipEngine,
    snakes: SnakesEngine, memory: MemoryEngine, dots: DotsEngine, blackjack: BlackjackEngine,
  },
};
