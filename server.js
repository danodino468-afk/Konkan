const express = require('express');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http);
app.use(express.static(__dirname + '/public'));
const rooms = {};
const pts = r => r == 1 || r == 14 ? 11 : r >= 10 ? 10 : r;

// بەهای کۆمەڵەیەک؛ 0 واتە دروست نییە
function value(cs) {
  const n = cs.filter(c => c.r), L = cs.length;
  if (L < 3 || n.length < 2) return 0;
  if (L < 5 && n.every(c => c.r == n[0].r) && new Set(n.map(c => c.s)).size == n.length) return L * pts(n[0].r);
  if (L > 13 || n.some(c => c.s != n[0].s)) return 0;
  let best = 0;
  for (let a = 1; a + L - 1 <= 14; a++) {
    const used = new Set();
    const ok = n.every(c => {
      const p = c.r == 1 && a > 1 ? 14 : c.r;
      if (p < a || p >= a + L || used.has(p)) return false;
      used.add(p); return true;
    });
    if (ok) {
      let v = 0;
      for (let p = a; p < a + L; p++) v += p == 1 ? 1 : pts(p);
      best = Math.max(best, v);
    }
  }
  return best;
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const k = Math.random() * (i + 1) | 0;
    [a[i], a[k]] = [a[k], a[i]];
  }
  return a;
}

function start(g) {
  const d = [];
  let id = 0;
  for (let x = 0; x < 2; x++) {
    for (let s = 0; s < 4; s++) for (let r = 1; r < 14; r++) d.push({ id: id++, r, s });
    d.push({ id: id++, r: 0, s: 0 }, { id: id++, r: 0, s: 1 });
  }
  shuffle(d);
  Object.assign(g, { deck: d, table: [], turn: 0, drew: false, over: false });
  g.players.forEach(p => Object.assign(p, {
    hand: d.splice(0, 14).sort((a, b) => a.s - b.s || a.r - b.r), pending: [], opened: false
  }));
  g.pile = [d.pop()];
}

function send(g, msg) {
  g.players.forEach((p, i) => io.to(p.sid).emit('state', {
    hand: p.hand,
    table: [...g.table, ...p.pending],
    top: g.pile[g.pile.length - 1] || null,
    other: g.players[1 - i].hand.length,
    myTurn: g.turn == i && !g.over,
    msg: msg || (g.turn == i ? 'نۆرەی تۆیە' : 'نۆرەی ئەوی ترە')
  }));
}

function act(g, p, a) {
  const tell = m => io.to(p.sid).emit('note', m);
  const picked = p.hand.filter(c => (a.ids || []).includes(c.id));
  const rest = p.hand.filter(c => !picked.includes(c));
  if (a.type == 'deck' || a.type == 'pile') {
    if (g.drew) return tell('پێشتر کاغەزت کێشاوە');
    if (a.type == 'pile' && (!p.opened || !g.pile.length)) return tell('تا دانەبەزیت ناتوانیت');
    if (a.type == 'deck' && !g.deck.length) g.deck = shuffle(g.pile.splice(0, g.pile.length - 1));
    const c = a.type == 'deck' ? g.deck.pop() : g.pile.pop();
    if (c) p.hand.push(c);
    g.drew = true;
    return send(g);
  }
  if (!g.drew) return tell('سەرەتا کاغەزێک بکێشە');
  if (a.type == 'meld') {
    if (!value(picked) || !rest.length) return tell('ئەم کۆمەڵەیە دروست نییە');
    p.hand = rest;
    picked.sort((x, y) => x.r - y.r);
    if (p.opened) g.table.push(picked);
    else {
      p.pending.push(picked);
      const sum = p.pending.reduce((s, m) => s + value(m), 0);
      if (sum >= 51) { g.table.push(...p.pending); p.pending = []; p.opened = true; }
      else tell('کۆی خاڵ: ' + sum + ' لە ٥١');
    }
    return send(g);
  }
  if (a.type == 'add') {
    const m = g.table[a.index];
    if (!p.opened || !m || !picked.length || !rest.length || !value([...m, ...picked]))
      return tell('ناتوانرێت زیاد بکرێت');
    m.push(...picked);
    m.sort((x, y) => x.r - y.r);
    p.hand = rest;
    return send(g);
  }
  if (a.type == 'discard') {
    if (picked.length != 1) return tell('یەک کاغەز هەڵبژێرە');
    p.hand = rest;
    g.pile.push(picked[0]);
    if (p.pending.length) {
      p.hand.push(...p.pending.flat());
      p.pending = [];
      tell('نەگەیشتیتە ٥١، کاغەزەکان گەڕانەوە');
    }
    g.drew = false;
    if (!p.hand.length) { g.over = true; return send(g, 'یاری تەواو بوو 🎉'); }
    g.turn = 1 - g.turn;
    send(g);
  }
}

io.on('connection', socket => {
  let code;
  socket.on('join', room => {
    if (code) return;
    room = String(room).slice(0, 20);
    const g = rooms[room] = rooms[room] || { players: [] };
    if (g.players.length >= 2) return socket.emit('note', 'ژوورەکە پڕە');
    code = room;
    g.players.push({ sid: socket.id, hand: [] });
    if (g.players.length == 2) { start(g); send(g); }
    else socket.emit('note', 'چاوەڕێی هاوڕێکەت بکە…');
  });
  socket.on('action', a => {
    const g = rooms[code];
    if (!g || !a || g.players.length < 2 || g.over) return;
    const p = g.players[g.turn];
    if (p.sid != socket.id) return socket.emit('note', 'نۆرەی تۆ نییە');
    act(g, p, a);
  });
  socket.on('disconnect', () => {
    const g = rooms[code];
    if (!g) return;
    g.players.forEach(p => io.to(p.sid).emit('note', 'هاوڕێکەت چووە دەرەوە. پەڕەکە نوێ بکەرەوە'));
    delete rooms[code];
  });
});

http.listen(process.env.PORT || 3000, () => console.log('کۆنکان کار دەکات'));
