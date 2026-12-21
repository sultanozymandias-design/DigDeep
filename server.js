const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

app.use(express.static(path.join(__dirname, 'public')));

const PROMPTS = [
  { q: "Name a country in the world", common: ["usa","united states","canada","france","china","japan","brazil","uk","germany","india","mexico","spain","italy"], rare: ["tuvalu","nauru","palau","vanuatu","eswatini","comoros","suriname","bhutan","lesotho","djibouti","kiribati","maldives"] },
  { q: "Name a chemical element on the periodic table", common: ["oxygen","hydrogen","carbon","gold","silver","iron","helium","nitrogen","sodium","calcium"], rare: ["tennessine","oganesson","praseodymium","dysprosium","ytterbium","astatine","protactinium","rutherfordium","moscovium","nihonium"] },
  { q: "Name a mammal", common: ["dog","cat","lion","elephant","whale","bear","horse","monkey","dolphin","tiger"], rare: ["okapi","pangolin","axolotl","quokka","narwhal","fossa","saola","aye-aye","platypus","echidna","tapir","capybara"] },
  { q: "Name a planet or moon in our solar system", common: ["earth","mars","venus","jupiter","saturn","moon","mercury","neptune","uranus","pluto"], rare: ["enceladus","titan","europa","ganymede","callisto","triton","charon","phobos","deimos","mimas","iapetus","miranda"] },
  { q: "Name a musical instrument", common: ["guitar","piano","drums","violin","flute","trumpet","saxophone","cello","harp"], rare: ["theremin","hurdy-gurdy","didgeridoo","kalimba","balalaika","oud","sitar","zither","nyckelharpa","glass harmonica"] },
  { q: "Name a fruit", common: ["apple","banana","orange","grape","strawberry","mango","pear","peach","watermelon"], rare: ["durian","rambutan","lychee","cherimoya","kiwano","feijoa","jabuticaba","mangosteen","salak","yuzu","kumquat"] },
  { q: "Name a U.S. state capital", common: ["austin","boston","atlanta","denver","phoenix","sacramento","nashville","miami"], rare: ["montpelier","pierre","helena","augusta","frankfort","topeka","lansing","bismarck","olympia","cheyenne","juneau"] }
];

const PLAYER_COLORS = ["#f59e0b", "#38bdf8", "#a855f7", "#10b981", "#f43f5e", "#eab308"];
const rooms = {};

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms[code] ? makeRoomCode() : code;
}

async function judgeAnswer(prompt, answer) {
  const norm = answer.trim().toLowerCase();
  if (GEMINI_API_KEY && typeof fetch === 'function') {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `You are a trivia rarity judge. Prompt: "${prompt.q}". Player answer: "${answer}". Reply ONLY with valid JSON: {"correct": true/false, "rarity": "Common"|"Uncommon"|"Rare"|"Epic"|"Legendary", "meters": number (10-1000), "note": "short reason"}.`
            }]
          }]
        })
      });
      const data = await res.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const match = txt.match(/\{[\s\S]*\}/);
      if (match) return JSON.parse(match[0]);
    } catch (e) {
      console.error("Gemini API error, using fallback:", e.message);
    }
  }

  if (norm.length < 2) return { correct: false, rarity: "Miss", meters: 0, note: "Too short!" };
  if (prompt.rare.includes(norm)) return { correct: true, rarity: "Legendary", meters: 650 + Math.floor(Math.random() * 350), note: "Super obscure pick!" };
  if (prompt.common.includes(norm)) return { correct: true, rarity: "Common", meters: 15 + Math.floor(Math.random() * 35), note: "Very popular answer." };
  const meters = norm.length > 7 ? 320 + Math.floor(Math.random() * 260) : 110 + Math.floor(Math.random() * 170);
  const rarity = meters > 450 ? "Epic" : meters > 220 ? "Rare" : "Uncommon";
  return { correct: true, rarity, meters, note: "Solid dig!" };
}

function getRoomPublicState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    state: room.state,
    round: room.round,
    maxRounds: room.maxRounds,
    prompt: room.currentPrompt ? room.currentPrompt.q : "",
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      depth: p.depth,
      lives: p.lives,
      submitted: !!room.roundSubmissions[p.id]
    })),
    log: room.log.slice(0, 20),
    winner: room.winner
  };
}

function startNextRound(room) {
  const alive = room.players.filter(p => p.lives > 0);
  if (alive.length === 0 || room.round >= room.maxRounds) {
    room.state = 'gameover';
    const sorted = [...room.players].sort((a, b) => b.depth - a.depth);
    room.winner = sorted[0] ? sorted[0].name : null;
    io.to(room.code).emit('roomUpdate', getRoomPublicState(room));
    return;
  }
  room.round += 1;
  room.currentPrompt = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
  room.roundSubmissions = {};
  room.state = 'playing';
  io.to(room.code).emit('roomUpdate', getRoomPublicState(room));
  io.to(room.code).emit('status', `Round ${room.round}: Enter your rarest answer!`);
}

io.on('connection', (socket) => {
  socket.on('createRoom', ({ name, maxRounds }) => {
    const code = makeRoomCode();
    const player = {
      id: socket.id,
      name: (name || 'Host').trim().slice(0, 16),
      color: PLAYER_COLORS[0],
      depth: 0,
      lives: 3
    };
    rooms[code] = {
      code,
      hostId: socket.id,
      state: 'lobby',
      round: 0,
      maxRounds: Math.min(10, Math.max(1, parseInt(maxRounds, 10) || 5)),
      currentPrompt: null,
      players: [player],
      usedAnswers: new Set(),
      roundSubmissions: {},
      log: [],
      winner: null
    };
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit('joined', { code, playerId: socket.id });
    io.to(code).emit('roomUpdate', getRoomPublicState(rooms[code]));
  });

  socket.on('joinRoom', ({ code, name }) => {
    const roomCode = (code || '').trim().toUpperCase();
    const room = rooms[roomCode];
    if (!room) return socket.emit('errorMsg', 'Room not found.');
    if (room.state !== 'lobby') return socket.emit('errorMsg', 'Game already in progress.');
    if (room.players.length >= 6) return socket.emit('errorMsg', 'Room is full (max 6).');

    const player = {
      id: socket.id,
      name: (name || `Player ${room.players.length + 1}`).trim().slice(0, 16),
      color: PLAYER_COLORS[room.players.length % PLAYER_COLORS.length],
      depth: 0,
      lives: 3
    };
    room.players.push(player);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.emit('joined', { code: roomCode, playerId: socket.id });
    io.to(roomCode).emit('roomUpdate', getRoomPublicState(room));
  });

  socket.on('startGame', () => {
    const room = rooms[socket.data.roomCode];
    if (!room || room.hostId !== socket.id) return;
    room.round = 0;
    room.usedAnswers.clear();
    room.log = [];
    room.winner = null;
    room.players.forEach(p => { p.depth = 0; p.lives = 3; });
    startNextRound(room);
  });

  socket.on('submitAnswer', async ({ answer }) => {
    const room = rooms[socket.data.roomCode];
    if (!room || room.state !== 'playing') return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player || player.lives <= 0) return;
    if (room.roundSubmissions[socket.id]) return;

    const clean = (answer || '').trim();
    if (!clean) return;
    const norm = clean.toLowerCase();
    if (room.usedAnswers.has(norm)) {
      return socket.emit('errorMsg', 'Already dug! Pick a different answer.');
    }

    room.roundSubmissions[socket.id] = clean;
    io.to(room.code).emit('roomUpdate', getRoomPublicState(room));

    const result = await judgeAnswer(room.currentPrompt, clean);
    if (result.correct) {
      room.usedAnswers.add(norm);
      player.depth += result.meters;
      room.log.unshift({ player: player.name, answer: clean, rarity: result.rarity, dist: `+${result.meters}m` });
      io.to(room.code).emit('digEffect', { playerId: player.id, meters: result.meters, color: player.color });
      io.to(room.code).emit('status', `${player.name}: ${result.rarity}! +${result.meters}m — ${result.note}`);
    } else {
      player.lives -= 1;
      room.log.unshift({ player: player.name, answer: clean, rarity: "Miss", dist: "0m" });
      io.to(room.code).emit('status', `${player.name} missed! ${result.note}`);
    }

    const alive = room.players.filter(p => p.lives > 0);
    const allSubmitted = alive.every(p => room.roundSubmissions[p.id]);
    if (allSubmitted) {
      io.to(room.code).emit('roomUpdate', getRoomPublicState(room));
      setTimeout(() => {
        if (rooms[room.code]) startNextRound(rooms[room.code]);
      }, 1500);
    } else {
      io.to(room.code).emit('roomUpdate', getRoomPublicState(room));
    }
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    const room = rooms[code];
    if (!room) return;
    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      delete rooms[code];
      return;
    }
    if (room.hostId === socket.id) {
      room.hostId = room.players[0].id;
    }
    io.to(code).emit('roomUpdate', getRoomPublicState(room));
  });
});

server.listen(PORT, () => {
  console.log(`Core Digger Online server running on http://localhost:${PORT}`);
});
