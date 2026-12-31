'use strict';
/* ==========================================================================
   BRMATCHED — Servidor de Salas Multiplayer Online (v5.0 Retrocompatível)
   Node.js >= 18 • Zero dependências externas • Pronto para Local/LAN e Render/Railway
   Protocolo: REST + Server-Sent Events (SSE) em tempo real com privacidade de mão.
   Retrocompatibilidade:
     - protocolVersion 4 (Beta 4.0): 12 heróis, 7 arenas (nunca sorteia Beta 5.0)
     - protocolVersion 5 (Beta 5.0): 16 heróis, 8 arenas (+Aquiles, Bloody Mary, Sun Wukong, Yennenga e Jardins Suspensos)
   ========================================================================== */

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const APP_ROOT = path.resolve(__dirname, '..');
const SERVE_STATIC = process.env.SERVE_STATIC !== 'false';
const ROOM_TTL_MS = 1000 * 60 * 90; // 90 min de inatividade

const SAFE_STATIC_EXT = new Set([
  '.html', '.css', '.js', '.json', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.mp3', '.ogg', '.wav', '.ico'
]);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
};

const VALID_MAPS_BETA4 = new Set([
  'marmoreal', 'sarpedon', 'floresta_sherwood', 'yukon', 'soho', 'mansao_baskerville', 'heorot'
]);
const VALID_MAPS_BETA5 = new Set([
  ...VALID_MAPS_BETA4, 'jardins_suspensos'
]);
const VALID_MAPS_BETA6 = new Set([
  ...VALID_MAPS_BETA5, 'mina_rei_salomao'
]);
const VALID_MAPS_BETA7 = new Set([
  ...VALID_MAPS_BETA6, 'point_pleasant', 'mcminnville'
]);
const VALID_MAPS_BETA8 = new Set([
  ...VALID_MAPS_BETA7, 'castelo_azuchi'
]);
const VALID_MAPS_BETA9 = new Set([
  ...VALID_MAPS_BETA8, 'recinto_trex', 'recinto_raptores', 'vale_primitivo'
]);
const VALID_MAPS_BETA10 = new Set([
  ...VALID_MAPS_BETA9, 'teatro_globe'
]);
const VALID_MAPS = VALID_MAPS_BETA10;

const VALID_HEROES_BETA4 = new Set([
  'medusa', 'arthur', 'alice', 'sinbad', 'bigfoot', 'robinhood',
  'sherlock', 'dracula', 'invisible', 'jekyll', 'beowulf', 'littlered'
]);
const VALID_HEROES_BETA5 = new Set([
  ...VALID_HEROES_BETA4,
  'aquiles', 'maria_sangrenta', 'sun_wukong', 'yennenga'
]);
const VALID_HEROES_BETA6 = new Set([
  ...VALID_HEROES_BETA5,
  'houdini', 'genio'
]);
const VALID_HEROES_BETA7 = new Set([
  ...VALID_HEROES_BETA6,
  'nikola_tesla', 'jill_trent', 'annie_christmas', 'fantomas'
]);
const VALID_HEROES_BETA8 = new Set([
  ...VALID_HEROES_BETA7,
  'oda_nobunaga', 'tomoe_gozen'
]);
const VALID_HEROES_BETA9 = new Set([
  ...VALID_HEROES_BETA8,
  't_rex', 'raptors', 'chefe_neandertal', 'mulher_lagarto'
]);
const VALID_HEROES_BETA10 = new Set([
  ...VALID_HEROES_BETA9,
  'shakespeare', 'hamlet', 'titania', 'irmas_perdidas'
]);
const VALID_HEROES = VALID_HEROES_BETA10;

function getHeroSetForRoom(room) {
  const p = Number(room?.protocolVersion || 4);
  if (p >= 10) return VALID_HEROES_BETA10;
  if (p >= 9) return VALID_HEROES_BETA9;
  if (p >= 8) return VALID_HEROES_BETA8;
  if (p >= 7) return VALID_HEROES_BETA7;
  if (p >= 6) return VALID_HEROES_BETA6;
  return p >= 5 ? VALID_HEROES_BETA5 : VALID_HEROES_BETA4;
}
function getMapSetForRoom(room) {
  const p = Number(room?.protocolVersion || 4);
  if (p >= 10) return VALID_MAPS_BETA10;
  if (p >= 9) return VALID_MAPS_BETA9;
  if (p >= 8) return VALID_MAPS_BETA8;
  if (p >= 7) return VALID_MAPS_BETA7;
  if (p >= 6) return VALID_MAPS_BETA6;
  return p >= 5 ? VALID_MAPS_BETA5 : VALID_MAPS_BETA4;
}
const VALID_TURN_TIMERS = new Set([0, 60, 90]);
const MAX_SPECTATORS = 6;
function pickRandomFromSet(set, exclude = null) {
  const arr = [...set].filter((x) => x !== exclude);
  const pool = arr.length ? arr : [...set];
  return pool[crypto.randomInt(pool.length)];
}

/** @type {Map<string, any>} */
const rooms = new Map();
const rateMap = new Map();

// ==================== MURAL PÚBLICO DE BUGS, OPINIÕES & RESPOSTAS DO ADM ====================
const REPORTS_DATA_DIR = path.join(__dirname, 'data');
const REPORTS_FILE = path.join(REPORTS_DATA_DIR, 'bug_reports.json');
const LEADERBOARD_FILE = path.join(REPORTS_DATA_DIR, 'leaderboard.json');
const ADMIN_KEY = String(process.env.BRM_ADMIN_KEY || 'brmatched-adm-2026').trim();
const VALID_REPORT_CATEGORIES = new Set(['bug', 'erro_carta', 'online', 'sugestao']);
const VALID_REPORT_STATUSES = new Set(['novo', 'em_analise', 'em_correcao', 'corrigido']);

function loadLeaderboardStore() {
  try {
    if (fs.existsSync(LEADERBOARD_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEADERBOARD_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          totalMatches: Number(parsed.totalMatches || 0),
          updatedAt: parsed.updatedAt || null,
          players: (parsed.players && typeof parsed.players === 'object') ? parsed.players : {},
          heroes: (parsed.heroes && typeof parsed.heroes === 'object') ? parsed.heroes : {},
        };
      }
    }
  } catch (err) {
    console.warn('[LEADERBOARD] Falha ao carregar leaderboard.json:', err.message);
  }
  return { totalMatches: 0, updatedAt: null, players: {}, heroes: {} };
}

let leaderboardStore = loadLeaderboardStore();

function saveLeaderboardStore() {
  try {
    if (!fs.existsSync(REPORTS_DATA_DIR)) fs.mkdirSync(REPORTS_DATA_DIR, { recursive: true });
    fs.writeFileSync(LEADERBOARD_FILE, JSON.stringify(leaderboardStore, null, 2), 'utf8');
  } catch (err) {
    console.warn('[LEADERBOARD] Falha ao salvar leaderboard.json:', err.message);
  }
}

function recordLeaderboardMatch(room, winnerSeat) {
  if (!room || (winnerSeat !== 1 && winnerSeat !== 2)) return;
  const p1 = room.players?.[1];
  const p2 = room.players?.[2];
  if (!p1 || !p2) return;
  const nowIso = new Date().toISOString();
  const entries = [
    { seat: 1, name: sanitizeName(p1.name, 'Jogador 1'), heroId: String(room.gameState?.fighter1?.id || p1.heroId || ''), won: winnerSeat === 1 },
    { seat: 2, name: sanitizeName(p2.name, 'Jogador 2'), heroId: String(room.gameState?.fighter2?.id || p2.heroId || ''), won: winnerSeat === 2 },
  ];
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (!leaderboardStore.players[key]) {
      leaderboardStore.players[key] = {
        name: e.name, wins: 0, losses: 0, matches: 0, points: 0, heroes: {}, lastPlayedAt: nowIso,
      };
    }
    const rec = leaderboardStore.players[key];
    rec.name = e.name;
    rec.matches = Number(rec.matches || 0) + 1;
    if (e.won) rec.wins = Number(rec.wins || 0) + 1;
    else rec.losses = Number(rec.losses || 0) + 1;
    rec.points = rec.wins * 3 + rec.losses * 1;
    if (e.heroId && HERO_LABELS[e.heroId]) {
      rec.heroes = rec.heroes || {};
      rec.heroes[e.heroId] = Number(rec.heroes[e.heroId] || 0) + 1;
    }
    rec.lastPlayedAt = nowIso;

    if (e.heroId && HERO_LABELS[e.heroId]) {
      if (!leaderboardStore.heroes[e.heroId]) {
        leaderboardStore.heroes[e.heroId] = { heroId: e.heroId, name: HERO_LABELS[e.heroId], wins: 0, losses: 0, matches: 0 };
      }
      const hRec = leaderboardStore.heroes[e.heroId];
      hRec.name = HERO_LABELS[e.heroId];
      hRec.matches = Number(hRec.matches || 0) + 1;
      if (e.won) hRec.wins = Number(hRec.wins || 0) + 1;
      else hRec.losses = Number(hRec.losses || 0) + 1;
    }
  }
  leaderboardStore.totalMatches = Number(leaderboardStore.totalMatches || 0) + 1;
  leaderboardStore.updatedAt = nowIso;
  saveLeaderboardStore();
}

function getLeaderboardPublicView() {
  const topPlayers = Object.values(leaderboardStore.players || {})
    .filter(p => p && Number(p.matches) > 0)
    .map(p => {
      const favEntry = Object.entries(p.heroes || {}).sort((a, b) => b[1] - a[1])[0];
      const favoriteHeroId = favEntry ? favEntry[0] : '';
      return {
        name: p.name,
        wins: Number(p.wins || 0),
        losses: Number(p.losses || 0),
        matches: Number(p.matches || 0),
        winRate: p.matches > 0 ? Math.round((Number(p.wins || 0) / Number(p.matches)) * 100) : 0,
        points: Number(p.points || 0),
        favoriteHeroId,
        favoriteHero: HERO_LABELS[favoriteHeroId] || '—',
        lastPlayedAt: p.lastPlayedAt || null,
      };
    })
    .sort((a, b) => (b.points - a.points) || (b.wins - a.wins) || (b.winRate - a.winRate))
    .slice(0, 25);

  const topHeroes = Object.values(leaderboardStore.heroes || {})
    .filter(h => h && Number(h.matches) > 0)
    .map(h => ({
      heroId: h.heroId,
      name: HERO_LABELS[h.heroId] || h.name || h.heroId,
      wins: Number(h.wins || 0),
      losses: Number(h.losses || 0),
      matches: Number(h.matches || 0),
      winRate: h.matches > 0 ? Math.round((Number(h.wins || 0) / Number(h.matches)) * 100) : 0,
    }))
    .sort((a, b) => (b.winRate - a.winRate) || (b.wins - a.wins) || (b.matches - a.matches));

  return {
    ok: true,
    totalMatches: Number(leaderboardStore.totalMatches || 0),
    updatedAt: leaderboardStore.updatedAt || null,
    topPlayers,
    topHeroes,
  };
}

// ==================== NOTIFICAÇÕES AUTOMÁTICAS DISCORD (WEBHOOKS) ====================
const HERO_LABELS = {
  medusa: 'Medusa',
  arthur: 'Rei Arthur',
  alice: 'Alice',
  sinbad: 'Sinbad',
  bigfoot: 'Pé-Grande',
  robinhood: 'Robin Hood',
  sherlock: 'Sherlock Holmes',
  dracula: 'Drácula',
  invisible: 'Homem Invisível',
  jekyll: 'Jekyll & Hyde',
  beowulf: 'Beowulf',
  littlered: 'Chapeuzinho Vermelho',
  aquiles: 'Aquiles & Pátroclo',
  maria_sangrenta: 'Bloody Mary',
  sun_wukong: 'Sun Wukong',
  yennenga: 'Yennenga',
  houdini: 'Houdini & Bess',
  genio: 'O Gênio',
  nikola_tesla: 'Nikola Tesla',
  jill_trent: 'Dra. Jill Trent & Daisy',
  annie_christmas: 'Annie Christmas & Charlie',
  fantomas: 'Fantomas',
  oda_nobunaga: 'Oda Nobunaga & Guarda de Honra',
  tomoe_gozen: 'Tomoe Gozen',
  t_rex: 'T-Rex',
  raptors: 'Raptors',
  chefe_neandertal: 'Chefe Neandertal',
  mulher_lagarto: 'Mulher-Lagarto',
  shakespeare: 'Shakespeare',
  hamlet: 'Hamlet',
  titania: 'Titânia',
  irmas_perdidas: 'As Irmãs Perdidas',
};

const MAP_LABELS = {
  marmoreal: 'Marmoreal',
  sarpedon: 'Sarpedon',
  floresta_sherwood: 'Floresta de Sherwood',
  yukon: 'Yukon',
  soho: 'Soho',
  mansao_baskerville: 'Mansão Baskerville',
  heorot: 'Heorot',
  jardins_suspensos: 'Jardins Suspensos',
  mina_rei_salomao: 'Mina do Rei Salomão',
  point_pleasant: 'Point Pleasant',
  mcminnville: 'McMinnville',
  castelo_azuchi: 'Castelo de Azuchi',
  recinto_trex: 'Recinto do T-Rex',
  recinto_raptores: 'Recinto dos Raptores',
  vale_primitivo: 'Vale Primitivo',
  teatro_globe: 'Teatro Globe',
};

const REPORT_CATEGORY_META = {
  bug: { label: '🐛 Bug no Jogo', color: 0xe62429 },
  erro_carta: { label: '🃏 Erro em Carta / Regra', color: 0xff7a18 },
  online: { label: '🌐 Online 24h', color: 0x24d1ff },
  sugestao: { label: '💡 Sugestão / Melhoria', color: 0xf5c542 },
};

const REPORT_STATUS_LABELS = {
  novo: '🆕 Novo',
  em_analise: '🔎 Em Análise',
  em_correcao: '🛠️ Em Correção',
  corrigido: '✅ Corrigido',
};

function getRoomsWebhookUrl() {
  return String(process.env.DISCORD_ROOMS_WEBHOOK_URL || '').trim();
}

function getBugsWebhookUrl() {
  return String(process.env.DISCORD_BUGS_WEBHOOK_URL || '').trim();
}

function isAllowedWebhookUrl(url) {
  return (
    /^https:\/\/(?:ptb\.|canary\.)?(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/.test(url) ||
    /^http:\/\/127\.0\.0\.1:\d+\//.test(url)
  );
}

async function postDiscordWebhook(url, payload) {
  if (!url || !isAllowedWebhookUrl(url)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function notifyDiscordPublicRoom(room) {
  const url = getRoomsWebhookUrl();
  if (!url || !room?.isPublic) return;
  const p1 = room.players?.[1];
  const heroName = HERO_LABELS[p1?.heroId] || p1?.heroId || 'Herói';
  const mapName = MAP_LABELS[room.mapId] || room.mapId || 'Arena';
  const timerLabel = room.turnTimerSec ? `⏱️ ${room.turnTimerSec}s por turno` : '♾️ Tempo Livre';
  const isBo3 = room.seriesFormat === 'bo3';
  const isBanMode = room.banMode === 'ban';
  const formatLabel = (isBo3 ? '🏆 Melhor de 3 (MD3)' : '⚔️ Duelo Livre') + (isBanMode ? ' · 🚫 Modo Ban (3/jog.)' : '');
  void postDiscordWebhook(url, {
    username: 'BRMatched • Salas Online 24h',
    avatar_url: 'https://brmatched.github.io/images/brmatched-logo-sm.png',
    embeds: [
      {
        title: isBo3
          ? '🏆 Nova Sala Pública MD3 (Melhor de 3) Aberta no Online 24h!'
          : '⚔️ Nova Sala Pública Aberta no Online 24h!',
        description:
          `**${p1?.name || 'Um duelista'}** abriu uma sala pública${isBo3 ? ' em formato **Melhor de 3 (MD3)**' : ''} e está aguardando adversário!\n` +
          'Abra o **BRMatched → Online 24h → Salas Públicas** para entrar em 1 clique ou digite o código abaixo.',
        color: isBo3 ? 0xf5c542 : 0x10d876,
        fields: [
          { name: '🔑 Código da Sala', value: `\`${room.code}\``, inline: true },
          { name: '🛡️ Herói', value: heroName, inline: true },
          { name: '🗺️ Arena', value: mapName, inline: true },
          { name: '🏆 Formato', value: formatLabel, inline: true },
          { name: '⏱️ Relógio', value: timerLabel, inline: true },
          { name: '📦 Versão', value: room.protocolVersion >= 10 ? 'Beta 10.0' : (room.protocolVersion >= 9 ? 'Beta 9.0' : (room.protocolVersion >= 8 ? 'Beta 8.0' : (room.protocolVersion >= 7 ? 'Beta 7.0' : (room.protocolVersion >= 6 ? 'Beta 6.0' : (room.protocolVersion >= 5 ? 'Beta 5.0' : 'Beta 4.0'))))), inline: true },
        ],
        footer: { text: 'BRMatched Online 24h • https://brmatched.github.io/' },
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

function notifyDiscordNewReport(report) {
  const url = getBugsWebhookUrl();
  if (!url || !report) return;
  const meta = REPORT_CATEGORY_META[report.category] || REPORT_CATEGORY_META.bug;
  const desc = String(report.description || '').slice(0, 420);
  void postDiscordWebhook(url, {
    username: 'BRMatched • Mural de Bugs',
    avatar_url: 'https://brmatched.github.io/images/brmatched-logo-sm.png',
    embeds: [
      {
        title: `${meta.label} — #${report.id}: ${String(report.title || '').slice(0, 120)}`,
        url: 'https://brmatched.github.io/bugs',
        description: desc.length < String(report.description || '').length ? `${desc}...` : desc,
        color: meta.color,
        fields: [
          { name: '👤 Autor', value: report.author || 'Duelista', inline: true },
          { name: '🛡️ Herói', value: report.hero || 'Geral', inline: true },
          { name: '📦 Versão', value: report.version || 'v5.0.23', inline: true },
          { name: '📌 Status', value: REPORT_STATUS_LABELS[report.status] || '🆕 Novo', inline: true },
        ],
        footer: { text: 'Opine ou responda no site: https://brmatched.github.io/bugs' },
        timestamp: report.createdAt || new Date().toISOString(),
      },
    ],
  });
}

function notifyDiscordNewComment(report, comment) {
  const url = getBugsWebhookUrl();
  if (!url || !report || !comment) return;
  const isAdm = !!comment.isAdmin;
  const text = String(comment.text || '').slice(0, 380);
  void postDiscordWebhook(url, {
    username: 'BRMatched • Mural de Bugs',
    avatar_url: 'https://brmatched.github.io/images/brmatched-logo-sm.png',
    embeds: [
      {
        title: isAdm
          ? `🛡️ Resposta Oficial do ADM no relato #${report.id}`
          : `💬 Nova opinião no relato #${report.id}`,
        url: 'https://brmatched.github.io/bugs',
        description:
          `**Relato:** ${String(report.title || '').slice(0, 110)}\n\n` +
          `> ${text.replace(/\n/g, '\n> ')}`,
        color: isAdm ? 0xf5c542 : 0x38bdf8,
        fields: [
          { name: isAdm ? '🛡️ Respondido por' : '👤 Opinião de', value: comment.author || 'Duelista', inline: true },
          { name: '📌 Status atual', value: REPORT_STATUS_LABELS[report.status] || report.status, inline: true },
        ],
        footer: { text: 'Veja a discussão completa em https://brmatched.github.io/bugs' },
        timestamp: comment.createdAt || new Date().toISOString(),
      },
    ],
  });
}

function isValidAdminRequest(req, explicitKey = null) {
  const provided = String(explicitKey ?? req.headers['x-admin-key'] ?? '').trim();
  if (!provided || !ADMIN_KEY) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(ADMIN_KEY, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeLongText(raw, maxLen = 1500) {
  return String(raw || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F<>]/g, '').trim().slice(0, maxLen);
}

function createInitialBugReportsStore() {
  const now = new Date().toISOString();
  return {
    nextReportId: 2,
    nextCommentId: 2,
    reports: [
      {
        id: 1,
        category: 'bug',
        status: 'em_analise',
        pinned: true,
        hero: 'Geral',
        version: 'v5.0.23',
        title: 'Bem-vindo ao Mural Oficial de Bugs & Opiniões do BRMatched!',
        description:
          'Encontrou algum erro em carta, travamento de combate, problema no Online 24h ou tem uma sugestão para melhorar o jogo? Clique em "Reportar Erro / Bug" acima! Todos os jogadores podem comentar, opinar e votar nos relatos, e a equipe ADM responde aqui mesmo acompanhando o status até a correção.',
        author: 'ADM • BRMATCHED',
        isAdminAuthor: true,
        votes: 1,
        voters: ['seed-adm'],
        createdAt: now,
        updatedAt: now,
        comments: [
          {
            id: 1,
            author: 'ADM • BRMATCHED',
            isAdmin: true,
            text: 'Dica: se o erro aconteceu em uma carta ou mapa específico, diga qual Herói e Arena estavam em jogo — assim corrigimos e liberamos no Live Patch ainda mais rápido!',
            createdAt: now,
          },
        ],
      },
    ],
  };
}

let reportsStore = createInitialBugReportsStore();

function loadReportsStore() {
  try {
    if (fs.existsSync(REPORTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(REPORTS_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.reports)) {
        reportsStore = {
          nextReportId: Math.max(1, Number(parsed.nextReportId) || (parsed.reports.length + 1)),
          nextCommentId: Math.max(1, Number(parsed.nextCommentId) || 1),
          reports: parsed.reports,
        };
      }
    }
  } catch (err) {
    console.warn('[BRMATCHED Reports] Falha ao carregar bug_reports.json:', err?.message || err);
  }
}

let gistSyncTimer = null;
function saveReportsStore() {
  try {
    fs.mkdirSync(REPORTS_DATA_DIR, { recursive: true });
    fs.writeFileSync(REPORTS_FILE, JSON.stringify(reportsStore, null, 2), 'utf8');
  } catch (err) {
    console.warn('[BRMATCHED Reports] Falha ao salvar bug_reports.json:', err?.message || err);
  }
  // Espelhamento opcional em GitHub Gist (zero perda de dados em reinícios do Render)
  const ghToken = process.env.GITHUB_TOKEN;
  const gistId = process.env.REPORTS_GIST_ID;
  if (ghToken && gistId && typeof fetch === 'function') {
    clearTimeout(gistSyncTimer);
    gistSyncTimer = setTimeout(() => {
      fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'brmatched-online-server',
        },
        body: JSON.stringify({
          files: { 'bug_reports.json': { content: JSON.stringify(reportsStore, null, 2) } },
        }),
      }).catch(() => {});
    }, 800);
  }
}

async function hydrateReportsFromGistIfConfigured() {
  const ghToken = process.env.GITHUB_TOKEN;
  const gistId = process.env.REPORTS_GIST_ID;
  if (!ghToken || !gistId || typeof fetch !== 'function') return;
  try {
    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'brmatched-online-server',
      },
    });
    if (!res.ok) return;
    const data = await res.json();
    const raw = data?.files?.['bug_reports.json']?.content;
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.reports) && parsed.reports.length > 0) {
      reportsStore = parsed;
      saveReportsStore();
    }
  } catch {}
}

function publicReportView(report, voterId = '') {
  const voters = Array.isArray(report.voters) ? report.voters : [];
  return {
    id: report.id,
    category: report.category,
    status: report.status,
    pinned: !!report.pinned,
    hero: report.hero || 'Geral',
    version: report.version || 'v5.0.23',
    title: report.title,
    description: report.description,
    author: report.author,
    isAdminAuthor: !!report.isAdminAuthor,
    votes: Number(report.votes || voters.length || 0),
    votedByMe: !!(voterId && voters.includes(voterId)),
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
    comments: (Array.isArray(report.comments) ? report.comments : []).map((c) => ({
      id: c.id,
      author: c.author,
      isAdmin: !!c.isAdmin,
      text: c.text,
      createdAt: c.createdAt,
    })),
  };
}

loadReportsStore();
hydrateReportsFromGistIfConfigured();

function randomCode() {
  // Código numérico de 6 dígitos (100000–999999): fácil de ditar e digitar
  return String(crypto.randomInt(100000, 1000000));
}

function randomToken() {
  return crypto.randomBytes(24).toString('hex');
}

function sanitizeName(name, fallback) {
  const clean = String(name || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 22);
  return clean || fallback;
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  return {
    'Access-Control-Allow-Origin': origin && origin !== 'null' ? origin : '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
    'Access-Control-Max-Age': '86400',
    'X-Content-Type-Options': 'nosniff',
  };
}

function sendJson(req, res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...corsHeaders(req),
  });
  res.end(JSON.stringify(payload));
}

function checkRate(req, res, bucket, maxPerMin) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'local';
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  let rec = rateMap.get(key);
  if (!rec || now - rec.t > 60000) { rec = { t: now, n: 0 }; rateMap.set(key, rec); }
  if (++rec.n > maxPerMin) {
    sendJson(req, res, 429, { error: 'Muitas requisições. Aguarde alguns segundos.' });
    return true;
  }
  if (rateMap.size > 4000) {
    for (const [k, v] of rateMap) if (now - v.t > 60000) rateMap.delete(k);
  }
  return false;
}

async function readBody(req, maxBytes = 512 * 1024) {
  let raw = '';
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const err = new Error('Payload excede o limite permitido.');
      err.status = 413;
      throw err;
    }
    raw += chunk.toString('utf8');
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    const err = new Error('JSON inválido.');
    err.status = 400;
    throw err;
  }
}

function deepClone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

function maskFighterPrivate(fighter, allowRevealHand = false) {
  if (!fighter) return fighter;
  const copy = deepClone(fighter);
  if (!allowRevealHand && Array.isArray(copy.hand)) {
    copy.hand = copy.hand.map((_, idx) => ({ hidden: true, hiddenIndex: idx, name: 'Carta Oculta', type: 'HIDDEN', val: 0, boost: 0 }));
  }
  if (Array.isArray(copy.deck)) {
    copy.deck = copy.deck.map((_, idx) => ({ hidden: true, hiddenIndex: idx, name: 'Baralho', type: 'HIDDEN', val: 0, boost: 0 }));
  }
  return copy;
}

/**
 * Gera a visão segura do estado de partida para um assento específico (1 ou 2).
 * Garante que nenhum jogador receba as cartas reais da mão/baralho do adversário,
 * exceto quando há revelação legítima ativa (ex.: Métodos de Estudo / Eliminar o Impossível).
 */
function buildStateForSeat(room, seat) {
  if (!room.gameState) return null;
  const st = deepClone(room.gameState);
  if (seat === 0) {
    // Modo Espectador: ambas as mãos e baralhos permanecem privados
    st.fighter1 = maskFighterPrivate(st.fighter1, false);
    st.fighter2 = maskFighterPrivate(st.fighter2, false);
  } else {
    const b5RevealState = st.interactionState === 'B5_MARY_STOLEN_MEMORIES_PICK' || st.interactionState === 'B5_WUKONG_FIERY_EYES_PICK';
    const revealForSeat = st.revealHandToSeat === seat || (b5RevealState && seat === getControllingSeat(st));
    if (seat === 1) {
      st.fighter2 = maskFighterPrivate(st.fighter2, revealForSeat);
    } else {
      st.fighter1 = maskFighterPrivate(st.fighter1, revealForSeat);
    }
  }
  // Carta de ataque comprometida oculta para o defensor (e espectadores) enquanto escolhe defesa (ou Encanto do Ciúme da Titânia)
  if (st.interactionState === 'DEFEND_SELECT_CARD' || (st.interactionState === 'ONLINE_DEFENDER_COMBAT_CHOICE' && st.pendingOnlineEffect?.type === 'B10_GLAMOUR_JEALOUSY')) {
    const attackerSeat = st.activePlayer === 1 ? 1 : 2;
    const attackerKey = attackerSeat === 1 ? 'fighter1' : 'fighter2';
    if (seat !== attackerSeat) {
      // Anti-vazamento: remove de log/histórico/banner qualquer menção ao nome da carta oculta (ataque/reforço secreto)
      const secretNames = [st.pendingAttackCard, st.pendingArthurBoostCard]
        .filter(c => c && !c.hidden && !c.isBonusAttack && !c.faceUpAttack)
        .flatMap(c => [c.name, c.titlePt]).filter(n => typeof n === 'string' && n.length >= 3);
      if (secretNames.length) {
        const leaks = (txt) => typeof txt === 'string' && secretNames.some(n => txt.includes(n));
        if (Array.isArray(st.battleHistory)) st.battleHistory = st.battleHistory.filter(e => !leaks(e && e.text));
        if (leaks(st.bannerText)) st.bannerText = '';
        if (st.mvpStats && st.mvpStats.bestHit && leaks(st.mvpStats.bestHit.card)) st.mvpStats.bestHit = Object.assign({}, st.mvpStats.bestHit, { card: '' });
      }
      const atkDiscard = Array.isArray(st[attackerKey]?.discard) ? st[attackerKey].discard : null;
      const hideFromDiscard = (cardObj) => {
        // Clientes novos (v8.0.25+) mantêm a carta FORA do descarte até a revelação: nada a esconder.
        // Remover aqui uma cópia homônima já descartada revelaria o nome do ataque ao defensor.
        if (!atkDiscard || !cardObj?.name || cardObj._brmHeldOutOfDiscard) return;
        for (let i = atkDiscard.length - 1; i >= 0; i--) {
          if (atkDiscard[i] && atkDiscard[i].name === cardObj.name) {
            atkDiscard.splice(i, 1);
            break;
          }
        }
      };
      if (st.pendingAttackCard && !st.pendingAttackCard.isBonusAttack && !st.pendingAttackCard.faceUpAttack) {
        hideFromDiscard(st.pendingAttackCard);
        st.pendingAttackCard = { hidden: true, name: 'Carta Oculta', type: 'HIDDEN', val: 0, boost: 0 };
      }
      if (st.pendingArthurBoostCard) {
        // Reforço secreto do Rei Arthur nunca entra no descarte antes da revelação: apenas mascara.
        st.pendingArthurBoostCard = { hidden: true, name: 'Reforço Oculto', type: 'HIDDEN', val: 0, boost: 0 };
      }
    }
  }
  return st;
}

/**
 * Mescla o estado enviado por um jogador mantendo intactas as cartas reais
 * (hand e deck) do adversário armazenadas no servidor.
 */
function mergeGameState(room, senderSeat, incomingState, opponentOps = []) {
  const prev = room.gameState;
  const next = deepClone(incomingState);
  const oppKey = senderSeat === 1 ? 'fighter2' : 'fighter1';
  const myKey = senderSeat === 1 ? 'fighter1' : 'fighter2';

  if (prev && prev[oppKey] && next[oppKey]) {
    const incomingOppHand = Array.isArray(next[oppKey].hand) ? next[oppKey].hand : [];
    const incomingOppDeck = Array.isArray(next[oppKey].deck) ? next[oppKey].deck : [];
    const hasOppHandOp = Array.isArray(opponentOps) && opponentOps.some(op => op && (op.type === 'discardIndex' || op.type === 'discardRandom' || op.type === 'draw' || op.type === 'putBottomDeck'));
    const hasOppDeckOp = Array.isArray(opponentOps) && opponentOps.some(op => op && (op.type === 'draw' || op.type === 'discardTopDeck' || op.type === 'putBottomDeck' || op.type === 'reorderTopDeck'));
    const oppHandMasked = incomingOppHand.some(c => c && c.hidden) || (hasOppHandOp && Array.isArray(prev[oppKey].hand) && prev[oppKey].hand.length > 0);
    const oppDeckMasked = incomingOppDeck.some(c => c && c.hidden) || (hasOppDeckOp && Array.isArray(prev[oppKey].deck) && prev[oppKey].deck.length > 0);

    // Restaura a mão real do adversário caso o remetente só tivesse a versão mascarada
    let realOppHand = oppHandMasked ? deepClone(prev[oppKey].hand || []) : incomingOppHand;
    let realOppDeck = oppDeckMasked ? deepClone(prev[oppKey].deck || []) : incomingOppDeck;

    // Aplica operações explícitas no adversário (ex.: compra, descarte aleatório ou por índice)
    if (Array.isArray(opponentOps)) {
      for (const op of opponentOps) {
        if (!op || typeof op !== 'object') continue;
        if (op.type === 'draw') {
          const count = Math.max(0, Math.min(10, Number(op.count) || 1));
          for (let i = 0; i < count; i++) {
            if (realOppDeck.length) realOppHand.push(realOppDeck.pop());
          }
        } else if (op.type === 'discardIndex' && Number.isInteger(op.index) && realOppHand[op.index]) {
          const removed = realOppHand.splice(op.index, 1)[0];
          next[oppKey].discard = Array.isArray(next[oppKey].discard) ? next[oppKey].discard : [];
          const topDisc = next[oppKey].discard.length > 0 ? next[oppKey].discard[next[oppKey].discard.length - 1] : null;
          const alreadyPushed = !!(op.alreadyInDiscard && op.cardName && topDisc && topDisc.name === op.cardName);
          if (!alreadyPushed && removed) {
            next[oppKey].discard.push(removed);
          }
          if (next[oppKey]?.id === 'houdini' && removed?.name === 'And the Beautiful Bess!' && realOppDeck.length) {
            realOppHand.push(realOppDeck.pop());
          }
        } else if (op.type === 'discardRandom' && realOppHand.length) {
          const idx = crypto.randomInt(realOppHand.length);
          const removed = realOppHand.splice(idx, 1)[0];
          next[oppKey].discard = Array.isArray(next[oppKey].discard) ? next[oppKey].discard : [];
          next[oppKey].discard.push(removed);
          next.lastServerRandomDiscard = removed;
          if (next[oppKey]?.id === 'houdini' && removed?.name === 'And the Beautiful Bess!' && realOppDeck.length) {
            realOppHand.push(realOppDeck.pop());
          }
        } else if (op.type === 'putBottomDeck' && Number.isInteger(op.index) && realOppHand[op.index]) {
          // Beta 5.0 (Sun Wukong — Fiery Eyes That See): move carta escolhida da mão do oponente para o FUNDO do baralho dele
          const removed = realOppHand.splice(op.index, 1)[0];
          if (removed) realOppDeck.unshift(removed);
        } else if (op.type === 'shuffleToDeck' && Number.isInteger(op.index) && realOppHand[op.index]) {
          // Beta 10.0 (Titânia — Como São Tolos os Mortais): embaralha carta escolhida da mão do oponente de volta no baralho dele
          const removed = realOppHand.splice(op.index, 1)[0];
          if (removed) {
            realOppDeck.push(removed);
            for (let i = realOppDeck.length - 1; i > 0; i--) {
              const j = crypto.randomInt(i + 1);
              [realOppDeck[i], realOppDeck[j]] = [realOppDeck[j], realOppDeck[i]];
            }
          }
        } else if (op.type === 'discardTopDeck' && realOppDeck.length) {
          const removed = realOppDeck.pop();
          next[oppKey].discard = Array.isArray(next[oppKey].discard) ? next[oppKey].discard : [];
          const alreadyPushed = op.cardName && next[oppKey].discard.length > 0 && next[oppKey].discard[next[oppKey].discard.length - 1]?.name === op.cardName;
          if (!alreadyPushed && removed) {
            next[oppKey].discard.push(removed);
          }
        } else if (op.type === 'reorderTopDeck' && realOppDeck.length) {
          const cnt = Math.min(3, Math.max(1, Number(op.count) || 0), realOppDeck.length);
          const pulled = [];
          for (let i = 0; i < cnt; i++) pulled.push(realOppDeck.pop());
          const bIdx = Number.isInteger(op.bottomOrigIdx) ? op.bottomOrigIdx : -1;
          if (bIdx >= 0 && bIdx < pulled.length && pulled[bIdx]) {
            realOppDeck.unshift(pulled[bIdx]);
          }
          const used = new Set(bIdx >= 0 ? [bIdx] : []);
          const order = Array.isArray(op.topOrigOrder) ? op.topOrigOrder : [];
          for (const idx of order) {
            if (Number.isInteger(idx) && idx >= 0 && idx < pulled.length && !used.has(idx) && pulled[idx]) {
              used.add(idx);
              realOppDeck.push(pulled[idx]);
            }
          }
          for (let i = 0; i < pulled.length; i++) {
            if (!used.has(i) && pulled[i]) realOppDeck.push(pulled[i]);
          }
        }
      }
    }

    // Reconcilia contagem se o remetente tinha versão mascarada mas o tamanho do baralho mudou (ex.: compra em efeito)
    if (oppHandMasked && oppDeckMasked && (!opponentOps || !opponentOps.length)) {
      const prevDeckLen = (prev[oppKey].deck || []).length;
      const diffDraw = prevDeckLen - incomingOppDeck.length;
      if (diffDraw > 0 && diffDraw <= 10) {
        for (let i = 0; i < diffDraw; i++) {
          if (realOppDeck.length) realOppHand.push(realOppDeck.pop());
        }
      }
    }

    next[oppKey].hand = realOppHand;
    next[oppKey].deck = realOppDeck;
  }

  // Preserva carta oculta do atacante (e seu descarte real) quando o defensor envia sua escolha de defesa
  if (prev && prev.pendingAttackCard && next.pendingAttackCard?.hidden) {
    next.pendingAttackCard = deepClone(prev.pendingAttackCard);
    if (prev[oppKey] && next[oppKey] && Array.isArray(prev[oppKey].discard)) {
      next[oppKey].discard = deepClone(prev[oppKey].discard);
    }
  }
  if (prev && prev.pendingArthurBoostCard && next.pendingArthurBoostCard?.hidden) {
    next.pendingArthurBoostCard = deepClone(prev.pendingArthurBoostCard);
  }

  // Valida que mão e baralho do remetente não venham mascarados por engano
  if (prev && prev[myKey] && Array.isArray(next[myKey]?.hand) && next[myKey].hand.some(c => c && c.hidden)) {
    next[myKey].hand = deepClone(prev[myKey].hand || []);
  }
  if (prev && prev[myKey] && Array.isArray(next[myKey]?.deck) && next[myKey].deck.some(c => c && c.hidden)) {
    next[myKey].deck = deepClone(prev[myKey].deck || []);
  }

  return next;
}

function getControllingSeat(gs) {
  if (!gs || typeof gs !== 'object') return 0;
  const st = gs.interactionState || 'IDLE';
  if (st === 'ONLINE_RESOLVE_COMBAT' || st === 'ONLINE_TURN_START' || st === 'ONLINE_B5_RESUME_COMBAT_AFTER_SPLIT') return gs.activePlayer || 1;
  if (gs.pendingOnlineEffect?.controllerPlayer) return gs.pendingOnlineEffect.controllerPlayer;
  // Beta 5.0 — estados interativos dedicados
  if (st === 'B5_YENNENGA_SPLIT_DAMAGE' || st === 'B5_MARY_BROKEN_GLASS' || st === 'B5_WUKONG_OPP_BOOST' || st === 'B5_WUKONG_SLY_MONKEY_PLACE' || st === 'B5_WUKONG_72_TRANS' || st === 'B5_ACHILLES_BATTLE_HARDENED') {
    if (gs.b5ChoiceOwnerSeat === 1 || gs.b5ChoiceOwnerSeat === 2) return gs.b5ChoiceOwnerSeat;
  }
  if (st === 'B5_BONUS_ATTACK_DEFENSE' || st === 'B5_ACHILLES_HELM_SWAP' || st === 'B5_WUKONG_TAUNT_CHOICE' || st === 'B5_MARY_STOLEN_MEMORIES_RESPOND') {
    return gs.tempTarget?.player || (gs.activePlayer === 1 ? 2 : 1);
  }
  if (st === 'B5_WUKONG_SUMMON_CLONE' || st === 'B5_ACHILLES_DOOM_CHOICE' || st === 'B5_YENNENGA_SHIELD_CHOICE' || st === 'B5_MARY_STOLEN_MEMORIES_PICK' || st === 'B5_WUKONG_FIERY_EYES_PICK' || st === 'B5_YENNENGA_SURPRISE_VOLLEY') {
    return gs.activePlayer || 1;
  }
  if (st === 'POST_COMBAT_MOVE' && Array.isArray(gs.postCombatQueue) && gs.postCombatQueue.length > 0) {
    return gs.postCombatQueue[0].controllerPlayer || gs.postCombatQueue[0].unit?.player || gs.activePlayer || 1;
  }
  if (st === 'WINGED_FRENZY_REVIVE' && gs.pendingWingedFrenzyRevive?.player) return gs.pendingWingedFrenzyRevive.player;
  if (st === 'SETUP_SIDEKICKS' || st === 'SETUP_ALICE_SIZE' || st === 'SETUP_FOG' || st === 'SETUP_MULLIGAN') return gs.currentSetupTask?.player || 1;
  if (st === 'DEFEND_SELECT_CARD' && gs.tempTarget?.player) return gs.tempTarget.player;
  if (st === 'LOOKING_GLASS_TELEPORT' && gs.pendingTeleportController) return gs.pendingTeleportController;
  if (st === 'ONLINE_LOOKING_GLASS' && gs.pendingLookingGlassPlayer) return gs.pendingLookingGlassPlayer;
  if (st === 'CHOOSE_COMBAT_MOVER' && gs.pendingCombatMoveChoice?.controllerPlayer) return gs.pendingCombatMoveChoice.controllerPlayer;
  if (st === 'BIGFOOT_ZONE_SELECT' && gs.pendingBigfootZoneSelection?.ownerPlayer) return gs.pendingBigfootZoneSelection.ownerPlayer;
  return gs.activePlayer || 1;
}

function publicRoomView(room, seat) {
  const specs = room.spectators ? [...room.spectators.values()] : [];
  return {
    code: room.code,
    phase: room.phase, // 'LOBBY' | 'PLAYING' | 'FINISHED'
    isPublic: !!room.isPublic,
    protocolVersion: Number(room.protocolVersion || 4),
    mapId: room.mapId,
    revision: room.revision,
    matchSeed: room.matchSeed,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    serverNow: Date.now(),
    yourSeat: seat,
    isSpectator: seat === 0,
    score: { 1: Number(room.score?.[1] || 0), 2: Number(room.score?.[2] || 0) },
    seriesFormat: room.seriesFormat === 'bo3' ? 'bo3' : 'free',
    seriesTargetWins: room.seriesFormat === 'bo3' ? 2 : 0,
    seriesWinnerSeat: Number(room.seriesWinnerSeat || 0),
    banMode: room.banMode === 'ban' ? 'ban' : 'free',
    maxBansPerPlayer: 3,
    bans: {
      1: Array.isArray(room.bans?.[1]) ? [...room.bans[1]] : [],
      2: Array.isArray(room.bans?.[2]) ? [...room.bans[2]] : [],
    },
    banConfirmed: {
      1: !!room.banConfirmed?.[1],
      2: !!room.banConfirmed?.[2],
    },
    bannedHeroes: room.banMode === 'ban'
      ? [...new Set([...(room.bans?.[1] || []), ...(room.bans?.[2] || [])])]
      : [],
    bansComplete: room.banMode !== 'ban' || (!!room.banConfirmed?.[1] && !!room.banConfirmed?.[2]),
    turnTimerSec: Number(room.turnTimerSec || 0),
    turnStartedAt: room.turnStartedAt || null,
    consecutiveTimeouts: { 1: Number(room.consecutiveTimeouts?.[1] || 0), 2: Number(room.consecutiveTimeouts?.[2] || 0) },
    rematchInstantId: room.rematchInstantId || null,
    spectatorsCount: specs.length,
    spectators: specs.map(s => ({ name: s.name, connected: s.clients.size > 0 })),
    players: [1, 2].map(s => {
      const p = room.players[s];
      return p ? {
        seat: s,
        name: p.name,
        heroId: p.heroId,
        ready: !!p.ready,
        connected: p.clients.size > 0,
        offlineSec: (p.clients.size === 0 && p.disconnectedAt) ? Math.max(0, Math.floor((Date.now() - p.disconnectedAt) / 1000)) : 0,
        rematchMode: p.rematchMode || null,
      } : null;
    }),
    chat: room.chat.slice(-40),
    gameState: buildStateForSeat(room, seat),
  };
}

function listPublicRooms(maxProtocol = 8) {
  const now = Date.now();
  const cap = Math.min(10, Math.max(4, Math.floor(Number(maxProtocol) || 8)));
  const list = [];
  for (const room of rooms.values()) {
    if (!room || !room.isPublic || !room.players?.[1]) continue;
    if (room.phase === 'FINISHED') continue;
    const proto = Number(room.protocolVersion || 4);
    if (proto > cap) continue;
    // Oculta salas LOBBY abandonadas sem host conectado há mais de 5 minutos
    if (room.phase === 'LOBBY' && room.players[1].clients.size === 0 && (now - (room.updatedAt || room.createdAt || now)) > 1000 * 60 * 5) {
      continue;
    }
    const specsCount = room.spectators ? room.spectators.size : 0;
    const canJoin = room.phase === 'LOBBY' && !room.players[2];
    const canSpectate = specsCount < MAX_SPECTATORS;
    if (!canJoin && !(room.phase === 'PLAYING' && canSpectate)) continue;
    list.push({
      code: room.code,
      hostName: room.players[1].name,
      guestName: room.players[2]?.name || null,
      mapId: room.mapId,
      protocolVersion: proto,
      phase: room.phase,
      playersCount: room.players[2] ? 2 : 1,
      maxPlayers: 2,
      spectatorsCount: specsCount,
      canJoin,
      canSpectate,
      seriesFormat: room.seriesFormat === 'bo3' ? 'bo3' : 'free',
      banMode: room.banMode === 'ban' ? 'ban' : 'free',
      turnTimerSec: Number(room.turnTimerSec || 0),
      hostConnected: room.players[1].clients.size > 0,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    });
  }
  list.sort((a, b) => {
    if (a.canJoin !== b.canJoin) return a.canJoin ? -1 : 1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  return list.slice(0, 40);
}

function sendSse(res, event, data) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcastRoom(room, event = 'room') {
  room.updatedAt = Date.now();
  for (const seat of [1, 2]) {
    const player = room.players[seat];
    if (!player) continue;
    const payload = publicRoomView(room, seat);
    for (const res of player.clients) {
      sendSse(res, event, payload);
    }
  }
  if (room.spectators && room.spectators.size > 0) {
    const specPayload = publicRoomView(room, 0);
    for (const spec of room.spectators.values()) {
      for (const res of spec.clients) {
        sendSse(res, event, specPayload);
      }
    }
  }
}

function getAuthRoom(req, code, queryToken = null) {
  const cleanCode = String(code || '').toUpperCase().trim();
  const room = rooms.get(cleanCode);
  if (!room) {
    const err = new Error('Sala não encontrada ou expirada.');
    err.status = 404;
    throw err;
  }
  let token = queryToken;
  if (!token) {
    const m = String(req.headers.authorization || '').match(/^Bearer\s+([a-f0-9]{48})$/i);
    token = m ? m[1] : null;
  }
  if (!token) {
    const err = new Error('Token de acesso ausente.');
    err.status = 401;
    throw err;
  }
  const seat = room.players[1]?.token === token ? 1 : (room.players[2]?.token === token ? 2 : 0);
  if (seat) {
    return { room, seat, isSpectator: false, player: room.players[seat] };
  }
  const spectator = room.spectators?.get(token) || null;
  if (spectator) {
    return { room, seat: 0, isSpectator: true, player: spectator };
  }
  const err = new Error('Token inválido para esta sala.');
  err.status = 403;
  throw err;
}

function serveStatic(req, res, u) {
  if (!SERVE_STATIC) {
    if (u.pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      return sendJson(req, res, 200, {
        ok: true,
        service: 'brmatched-online',
        version: '5.0.0',
        mode: 'api',
        roomsActive: rooms.size,
        protocolVersions: [4, 5, 6, 7],
        health: '/api/health',
      });
    }
    return sendJson(req, res, 404, { error: 'Servidor em modo API.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(req, res, 405, { error: 'Método não permitido.' });
  let decoded;
  try { decoded = decodeURIComponent(u.pathname); } catch { return sendJson(req, res, 400, { error: 'Caminho inválido.' }); }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) {
    return sendJson(req, res, 403, { error: 'Acesso negado.' });
  }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const parts = rel.split('/');
  if (parts.some(x => !x || x.startsWith('.')) || ['multiplayer-server', 'server', 'scripts', 'testes', 'node_modules', 'electron', 'dist-beta-2.0'].includes(parts[0])) {
    return sendJson(req, res, 404, { error: 'Arquivo não encontrado.' });
  }
  const ext = path.extname(rel).toLowerCase();
  if (!SAFE_STATIC_EXT.has(ext)) return sendJson(req, res, 404, { error: 'Arquivo não encontrado.' });
  const abs = path.resolve(APP_ROOT, rel);
  if (!abs.startsWith(APP_ROOT + path.sep)) return sendJson(req, res, 403, { error: 'Acesso negado.' });
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return sendJson(req, res, 404, { error: 'Arquivo não encontrado.' });
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': rel.endsWith('.html') ? 'no-cache' : 'public, max-age=120',
      ...corsHeaders(req),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(abs).pipe(res);
  });
}

function cleanupExpiredRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    let specConns = 0;
    if (room.spectators) for (const s of room.spectators.values()) specConns += s.clients.size;
    const activeConns = (room.players[1]?.clients.size || 0) + (room.players[2]?.clients.size || 0) + specConns;
    if (activeConns === 0 && now - room.updatedAt > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}

function createOnlineServer() {
  const cleanupTimer = setInterval(cleanupExpiredRooms, 1000 * 60 * 5);
  cleanupTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(req));
      res.end();
      return;
    }

    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (!u.pathname.startsWith('/api/')) {
      return serveStatic(req, res, u);
    }

    try {
      // Saúde do servidor
      if (req.method === 'GET' && u.pathname === '/api/health') {
        let connectedPlayers = 0;
        let publicRoomsOpen = 0;
        for (const r of rooms.values()) {
          connectedPlayers += (r.players[1]?.clients.size ? 1 : 0) + (r.players[2]?.clients.size ? 1 : 0);
          if (r.isPublic && r.phase === 'LOBBY' && !r.players[2]) publicRoomsOpen++;
        }
        return sendJson(req, res, 200, {
          ok: true,
          service: 'brmatched-online',
          version: '9.0.0',
          roomsActive: rooms.size,
          publicRoomsOpen,
          connectedPlayers,
          reportsCount: reportsStore.reports.length,
          rankedMatchesCount: leaderboardStore.totalMatches,
          heroesCount: VALID_HEROES_BETA9.size,
          mapsCount: VALID_MAPS_BETA9.size,
          protocolVersions: [4, 5, 6, 7, 8, 9, 10],
          features: ['publicRooms', 'instantRematch', 'quickEmotes', 'afkTurnTimer', 'bugReportsBoard', 'discordWebhooks', 'beta6HoudiniGenio', 'beta7TalesToAmaze', 'beta8TokyoOrigin', 'beta9Primal', 'banMode', 'autoReconnect', 'communityLeaderboard', 'bestOf3Series'],
          webhooks: {
            rooms: Boolean(getRoomsWebhookUrl()),
            bugs: Boolean(getBugsWebhookUrl()),
          },
          retrocompat: {
            beta4: { heroes: VALID_HEROES_BETA4.size, maps: VALID_MAPS_BETA4.size },
            beta5: { heroes: VALID_HEROES_BETA5.size, maps: VALID_MAPS_BETA5.size },
            beta6: { heroes: VALID_HEROES_BETA6.size, maps: VALID_MAPS_BETA6.size },
            beta7: { heroes: VALID_HEROES_BETA7.size, maps: VALID_MAPS_BETA7.size },
            beta8: { heroes: VALID_HEROES_BETA8.size, maps: VALID_MAPS_BETA8.size },
            beta9: { heroes: VALID_HEROES_BETA9.size, maps: VALID_MAPS_BETA9.size },
          },
        });
      }

      // ==================== PLACAR COMUNITÁRIO ONLINE 24H ====================
      if (req.method === 'GET' && u.pathname === '/api/leaderboard') {
        if (checkRate(req, res, 'leaderboard', 120)) return;
        return sendJson(req, res, 200, getLeaderboardPublicView());
      }

      // ==================== ROTAS DO MURAL DE BUGS & OPINIÕES ====================
      if (req.method === 'POST' && u.pathname === '/api/reports/admin/auth') {
        if (checkRate(req, res, 'adm_auth', 20)) return;
        const data = await readBody(req, 1024);
        if (!isValidAdminRequest(req, data.adminKey)) {
          return sendJson(req, res, 401, { error: 'Chave de ADM inválida.' });
        }
        return sendJson(req, res, 200, { ok: true, role: 'admin', label: 'ADM • BRMATCHED' });
      }

      if (req.method === 'POST' && u.pathname === '/api/reports/admin/import') {
        if (!isValidAdminRequest(req)) return sendJson(req, res, 403, { error: 'Apenas o ADM pode importar backup.' });
        const data = await readBody(req, 512 * 1024);
        if (!Array.isArray(data.reports)) return sendJson(req, res, 400, { error: 'Backup inválido (esperado campo reports[]).' });
        const maxR = data.reports.reduce((m, r) => Math.max(m, Number(r?.id) || 0), 0);
        const maxC = data.reports.reduce((m, r) => Math.max(m, ...(Array.isArray(r?.comments) ? r.comments.map(c => Number(c?.id) || 0) : [0])), 0);
        reportsStore = {
          nextReportId: Math.max(Number(data.nextReportId) || 1, maxR + 1),
          nextCommentId: Math.max(Number(data.nextCommentId) || 1, maxC + 1),
          reports: data.reports.slice(0, 300),
        };
        saveReportsStore();
        return sendJson(req, res, 200, { ok: true, count: reportsStore.reports.length });
      }

      if (req.method === 'GET' && u.pathname === '/api/reports') {
        if (checkRate(req, res, 'reports_get', 120)) return;
        const voterId = sanitizeName(u.searchParams.get('voterId') || '', '');
        const list = reportsStore.reports
          .map((r) => publicReportView(r, voterId))
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
          });
        const summary = {
          total: list.length,
          open: list.filter((r) => r.status !== 'corrigido').length,
          inProgress: list.filter((r) => r.status === 'em_analise' || r.status === 'em_correcao').length,
          fixed: list.filter((r) => r.status === 'corrigido').length,
        };
        return sendJson(req, res, 200, { ok: true, summary, reports: list });
      }

      if (req.method === 'POST' && u.pathname === '/api/reports') {
        if (checkRate(req, res, 'reports_post', 15)) return;
        const data = await readBody(req, 16 * 1024);
        const isAdmin = isValidAdminRequest(req);
        const category = VALID_REPORT_CATEGORIES.has(data.category) ? data.category : 'bug';
        const title = sanitizeLongText(data.title, 120);
        const description = sanitizeLongText(data.description, 1500);
        const author = isAdmin ? sanitizeName(data.author, 'ADM • BRMATCHED') : sanitizeName(data.author, 'Duelista Anônimo');
        const hero = sanitizeName(data.hero, 'Geral');
        const version = sanitizeName(data.version, 'v5.0.23');
        const voterId = sanitizeName(data.voterId, '');
        if (title.length < 4) return sendJson(req, res, 400, { error: 'Digite um título com pelo menos 4 caracteres.' });
        if (description.length < 10) return sendJson(req, res, 400, { error: 'Descreva o erro ou sugestão com pelo menos 10 caracteres.' });
        const now = new Date().toISOString();
        const report = {
          id: reportsStore.nextReportId++,
          category,
          status: 'novo',
          pinned: isAdmin && !!data.pinned,
          hero,
          version,
          title,
          description,
          author: isAdmin ? 'ADM • BRMATCHED' : author,
          isAdminAuthor: isAdmin,
          votes: 1,
          voters: voterId ? [voterId] : [],
          createdAt: now,
          updatedAt: now,
          comments: [],
        };
        reportsStore.reports.unshift(report);
        if (reportsStore.reports.length > 300) reportsStore.reports.length = 300;
        saveReportsStore();
        notifyDiscordNewReport(report);
        return sendJson(req, res, 201, { ok: true, report: publicReportView(report, voterId) });
      }

      const repMatch = u.pathname.match(/^\/api\/reports\/(\d+)(?:\/(comments|vote)(?:\/(\d+))?)?$/);
      if (repMatch) {
        const repId = Number(repMatch[1]);
        const sub = repMatch[2] || '';
        const subId = repMatch[3] ? Number(repMatch[3]) : 0;
        const idx = reportsStore.reports.findIndex((r) => r.id === repId);
        if (idx < 0) return sendJson(req, res, 404, { error: 'Relato não encontrado.' });
        const report = reportsStore.reports[idx];

        // Comentar / opinar (público ou resposta oficial do ADM)
        if (sub === 'comments' && !subId && req.method === 'POST') {
          if (checkRate(req, res, 'reports_comment', 30)) return;
          const data = await readBody(req, 8 * 1024);
          const isAdmin = isValidAdminRequest(req);
          const text = sanitizeLongText(data.text, 1000);
          if (text.length < 2) return sendJson(req, res, 400, { error: 'Escreva um comentário antes de enviar.' });
          const author = isAdmin ? 'ADM • BRMATCHED' : sanitizeName(data.author, 'Duelista');
          const now = new Date().toISOString();
          const comment = {
            id: reportsStore.nextCommentId++,
            author,
            isAdmin,
            text,
            createdAt: now,
          };
          if (!Array.isArray(report.comments)) report.comments = [];
          report.comments.push(comment);
          if (isAdmin && data.newStatus && VALID_REPORT_STATUSES.has(data.newStatus)) {
            report.status = data.newStatus;
          }
          report.updatedAt = now;
          saveReportsStore();
          notifyDiscordNewComment(report, comment);
          return sendJson(req, res, 201, { ok: true, comment, report: publicReportView(report, sanitizeName(data.voterId, '')) });
        }

        // Excluir comentário (ADM)
        if (sub === 'comments' && subId && req.method === 'DELETE') {
          if (!isValidAdminRequest(req)) return sendJson(req, res, 403, { error: 'Apenas o ADM pode remover comentários.' });
          report.comments = (report.comments || []).filter((c) => c.id !== subId);
          report.updatedAt = new Date().toISOString();
          saveReportsStore();
          return sendJson(req, res, 200, { ok: true, report: publicReportView(report) });
        }

        // Votar ("Também tive esse bug / Apoiar")
        if (sub === 'vote' && req.method === 'POST') {
          if (checkRate(req, res, 'reports_vote', 60)) return;
          const data = await readBody(req, 1024);
          const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'anon';
          const voterId = sanitizeName(data.voterId, '') || `ip:${ip}`;
          if (!Array.isArray(report.voters)) report.voters = [];
          const pos = report.voters.indexOf(voterId);
          if (pos >= 0) {
            report.voters.splice(pos, 1);
            report.votes = Math.max(0, Number(report.votes || 1) - 1);
          } else {
            report.voters.push(voterId);
            report.votes = Number(report.votes || 0) + 1;
          }
          saveReportsStore();
          return sendJson(req, res, 200, { ok: true, report: publicReportView(report, voterId) });
        }

        // Atualizar status / fixar (ADM)
        if (!sub && req.method === 'PATCH') {
          if (!isValidAdminRequest(req)) return sendJson(req, res, 403, { error: 'Apenas o ADM pode alterar status ou fixar.' });
          const data = await readBody(req, 2048);
          if (data.status && VALID_REPORT_STATUSES.has(data.status)) report.status = data.status;
          if (typeof data.pinned === 'boolean') report.pinned = data.pinned;
          report.updatedAt = new Date().toISOString();
          saveReportsStore();
          return sendJson(req, res, 200, { ok: true, report: publicReportView(report) });
        }

        // Excluir relato (ADM)
        if (!sub && req.method === 'DELETE') {
          if (!isValidAdminRequest(req)) return sendJson(req, res, 403, { error: 'Apenas o ADM pode remover relatos.' });
          reportsStore.reports.splice(idx, 1);
          saveReportsStore();
          return sendJson(req, res, 200, { ok: true, deletedId: repId });
        }
      }

      // Listar salas públicas abertas (e partidas públicas assistíveis)
      if (req.method === 'GET' && u.pathname === '/api/rooms/public') {
        if (checkRate(req, res, 'public_list', 120)) return;
        const maxProtoParam = u.searchParams.get('protocol');
        const maxProto = maxProtoParam ? Number(maxProtoParam) : 7;
        return sendJson(req, res, 200, {
          ok: true,
          serverNow: Date.now(),
          rooms: listPublicRooms(maxProto),
        });
      }

      // Criar nova sala
      if (req.method === 'POST' && u.pathname === '/api/rooms') {
        if (checkRate(req, res, 'create', 30)) return;
        const data = await readBody(req, 4096);
        let code = randomCode();
        while (rooms.has(code)) code = randomCode();
        const token = randomToken();
        const name = sanitizeName(data.playerName, 'Jogador 1');
        const turnTimerSec = VALID_TURN_TIMERS.has(Number(data.turnTimerSec)) ? Number(data.turnTimerSec) : 0;
        const seriesFormat = data.seriesFormat === 'bo3' ? 'bo3' : 'free';
        const banMode = data.banMode === 'ban' ? 'ban' : 'free';
        const isPublic = !!data.isPublic;
        const reqProto = Number(data.protocolVersion || 4);
        const protocolVersion = reqProto >= 10 ? 10 : (reqProto >= 9 ? 9 : (reqProto >= 8 ? 8 : (reqProto >= 7 ? 7 : (reqProto >= 6 ? 6 : (reqProto >= 5 ? 5 : 4)))));
        const allowedMaps = getMapSetForRoom({ protocolVersion });
        const allowedHeroes = getHeroSetForRoom({ protocolVersion });
        const room = {
          code,
          phase: 'LOBBY',
          isPublic,
          protocolVersion,
          mapId: allowedMaps.has(data.mapId) ? data.mapId : 'soho',
          revision: 0,
          matchSeed: crypto.randomInt(1, 2147483640),
          score: { 1: 0, 2: 0 },
          scoredMatchSeed: null,
          seriesFormat,
          seriesWinnerSeat: 0,
          banMode,
          bans: { 1: [], 2: [] },
          banConfirmed: { 1: false, 2: false },
          turnTimerSec,
          turnStartedAt: null,
          consecutiveTimeouts: { 1: 0, 2: 0 },
          rematchInstantId: null,
          spectators: new Map(),
          createdAt: Date.now(),
          updatedAt: Date.now(),
          players: {
            1: { seat: 1, name, token, heroId: allowedHeroes.has(data.heroId) ? data.heroId : 'sherlock', ready: false, rematchVote: false, rematchMode: null, lastEmoteAt: 0, clients: new Set() },
            2: null,
          },
          chat: [{
            id: 1,
            seat: 0,
            author: 'Sistema',
            text: (isPublic
              ? `🌐 Sala pública ${code} criada por ${name}! Ela já aparece na lista de Salas Públicas (e você também pode compartilhar o código).`
              : `🔒 Sala privada ${code} criada por ${name}. Compartilhe o código com o adversário!`) +
              (seriesFormat === 'bo3' ? ' 🏆 Modo Melhor de 3 (MD3): quem vencer 2 duelos conquista a série!' : '') +
              (banMode === 'ban' ? ' 🚫 Modo Ban ativo: cada jogador pode banir até 3 heróis antes da escolha!' : ''),
            at: Date.now(),
          }],
          gameState: null,
        };
        rooms.set(code, room);
        if (room.isPublic) notifyDiscordPublicRoom(room);
        return sendJson(req, res, 201, {
          roomCode: code,
          seat: 1,
          token,
          room: publicRoomView(room, 1),
        });
      }

      // Teste manual dos Webhooks do Discord (protegido por chave ADM)
      if (req.method === 'POST' && u.pathname === '/api/discord/test') {
        if (!isValidAdminRequest(req)) return sendJson(req, res, 403, { error: 'Apenas o ADM pode testar webhooks.' });
        const roomsUrl = getRoomsWebhookUrl();
        const bugsUrl = getBugsWebhookUrl();
        const [roomsOk, bugsOk] = await Promise.all([
          roomsUrl
            ? postDiscordWebhook(roomsUrl, {
                username: 'BRMatched • Salas Online 24h',
                avatar_url: 'https://brmatched.github.io/images/brmatched-logo-sm.png',
                embeds: [
                  {
                    title: '🟢 Avisos de Salas Públicas Online 24h conectados!',
                    description: 'A partir de agora, sempre que alguém abrir uma **Sala Pública** no BRMatched, o código e o herói vão aparecer automaticamente aqui em `#procurar-duelo`!',
                    color: 0x10d876,
                    timestamp: new Date().toISOString(),
                  },
                ],
              })
            : Promise.resolve(false),
          bugsUrl
            ? postDiscordWebhook(bugsUrl, {
                username: 'BRMatched • Mural de Bugs',
                avatar_url: 'https://brmatched.github.io/images/brmatched-logo-sm.png',
                embeds: [
                  {
                    title: '🟢 Avisos do Mural de Bugs & Opiniões conectados!',
                    url: 'https://brmatched.github.io/bugs',
                    description: 'Novos relatos de bugs, opiniões da comunidade e respostas oficiais do **ADM • BRMATCHED** em `https://brmatched.github.io/bugs` serão anunciados automaticamente aqui!',
                    color: 0xf5c542,
                    timestamp: new Date().toISOString(),
                  },
                ],
              })
            : Promise.resolve(false),
        ]);
        return sendJson(req, res, 200, {
          ok: true,
          configured: { rooms: Boolean(roomsUrl), bugs: Boolean(bugsUrl) },
          sent: { rooms: roomsOk, bugs: bugsOk },
        });
      }

      // Entrar numa sala pelo código (como Jogador 2 ou como Espectador)
      if (req.method === 'POST' && u.pathname === '/api/rooms/join') {
        if (checkRate(req, res, 'join', 40)) return;
        const data = await readBody(req, 4096);
        const code = String(data.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const room = rooms.get(code);
        if (!room) return sendJson(req, res, 404, { error: 'Sala não encontrada. Confira o código de 6 números.' });

        const wantsSpectate = !!data.spectate || data.role === 'spectator';
        if (wantsSpectate) {
          if (room.spectators.size >= MAX_SPECTATORS) {
            return sendJson(req, res, 409, { error: `Limite de espectadores atingido (${MAX_SPECTATORS}).` });
          }
          const token = randomToken();
          const name = sanitizeName(data.playerName, `Espectador ${room.spectators.size + 1}`);
          room.spectators.set(token, { token, name, clients: new Set(), joinedAt: Date.now() });
          room.chat.push({ id: room.chat.length + 1, seat: 0, author: 'Sistema', text: `👁️ ${name} entrou para assistir ao duelo!`, at: Date.now() });
          broadcastRoom(room, 'room');
          return sendJson(req, res, 200, {
            roomCode: code,
            seat: 0,
            role: 'spectator',
            token,
            room: publicRoomView(room, 0),
          });
        }

        if (room.players[2]) return sendJson(req, res, 409, { error: 'Esta sala já está cheia (2/2 jogadores). Você pode entrar como Espectador!' });
        const token = randomToken();
        const name = sanitizeName(data.playerName, 'Jogador 2');
        const defaultHero = room.players[1].heroId === 'dracula' ? 'sherlock' : 'dracula';
        const joinHeroSet = getHeroSetForRoom(room);
        room.players[2] = {
          seat: 2,
          name,
          token,
          heroId: joinHeroSet.has(data.heroId) ? data.heroId : defaultHero,
          ready: false,
          rematchVote: false,
          rematchMode: null,
          lastEmoteAt: 0,
          clients: new Set(),
        };
        room.chat.push({ id: room.chat.length + 1, seat: 0, author: 'Sistema', text: `${name} entrou na sala!`, at: Date.now() });
        broadcastRoom(room, 'room');
        return sendJson(req, res, 200, {
          roomCode: code,
          seat: 2,
          token,
          room: publicRoomView(room, 2),
        });
      }

      // Rotas de uma sala específica: /api/rooms/:code/(events|state|lobby|sync|peek|chat|rematch|claim-timeout|leave)
      const m = u.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(events|lobby|sync|peek|chat|rematch|claim-timeout|leave))?$/i);
      if (!m) return sendJson(req, res, 404, { error: 'Rota não encontrada.' });
      const [, rawCode, action] = m;

      // SSE stream em tempo real
      if (action === 'events' && req.method === 'GET') {
        const { room, seat, player } = getAuthRoom(req, rawCode, u.searchParams.get('token'));
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...corsHeaders(req),
        });
        res.write(': connected\n\n');
        player.clients.add(res);
        player.disconnectedAt = 0;
        // Envia snapshot atual imediato e avisa o oponente da conexão
        sendSse(res, 'room', publicRoomView(room, seat));
        broadcastRoom(room, 'peer');

        const ping = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
        }, 20000);

        let closed = false;
        const onClose = () => {
          if (closed) return;
          closed = true;
          clearInterval(ping);
          player.clients.delete(res);
          if (player.clients.size === 0) player.disconnectedAt = Date.now();
          broadcastRoom(room, 'peer');
        };
        req.on('close', onClose);
        req.on('error', onClose);
        return;
      }

      // GET estado atual da sala (para reconexão / fallback)
      if (!action && req.method === 'GET') {
        const { room, seat } = getAuthRoom(req, rawCode);
        return sendJson(req, res, 200, { room: publicRoomView(room, seat) });
      }

      // Ações de Lobby (escolher herói, mapa, timer, pronto, iniciar partida)
      if (action === 'lobby' && req.method === 'POST') {
        if (checkRate(req, res, 'lobby', 120)) return;
        const { room, seat, isSpectator, player } = getAuthRoom(req, rawCode);
        if (isSpectator) return sendJson(req, res, 403, { error: 'Espectadores não podem alterar configurações do lobby.' });
        const data = await readBody(req, 512 * 1024);
        if (room.phase !== 'LOBBY' && data.type !== 'start') {
          return sendJson(req, res, 409, { error: 'A partida já está em andamento.' });
        }
        const roomHeroes = getHeroSetForRoom(room);
        const roomMaps = getMapSetForRoom(room);
        if (!room.bans) room.bans = { 1: [], 2: [] };
        if (!room.banConfirmed) room.banConfirmed = { 1: false, 2: false };
        const getBannedSet = () => room.banMode === 'ban'
          ? new Set([...(room.bans[1] || []), ...(room.bans[2] || [])])
          : new Set();
        const reassignBannedSelections = () => {
          const banned = getBannedSet();
          const available = [...roomHeroes].filter(id => !banned.has(id));
          [1, 2].forEach(s => {
            const p = room.players[s];
            if (p && p.heroId !== 'random' && banned.has(p.heroId)) {
              p.heroId = available[s === 2 && available.length > 1 ? 1 : 0] || available[0] || 'sherlock';
              p.ready = false;
            }
          });
        };
        if (typeof data.playerName === 'string' && data.playerName.trim()) {
          player.name = sanitizeName(data.playerName, player.name);
        }
        if (data.banMode === 'free' || data.banMode === 'ban') {
          if (seat !== 1) return sendJson(req, res, 403, { error: 'Apenas o criador da sala pode alterar o Modo Ban/Livre.' });
          if (room.banMode !== data.banMode) {
            room.banMode = data.banMode;
            room.bans = { 1: [], 2: [] };
            room.banConfirmed = { 1: false, 2: false };
            if (room.players[1]) room.players[1].ready = false;
            if (room.players[2]) room.players[2].ready = false;
            room.chat.push({
              id: room.chat.length + 1,
              seat: 0,
              author: 'Sistema',
              text: room.banMode === 'ban'
                ? '🚫 Modo alterado para MODO BAN! Cada jogador pode banir até 3 heróis antes de escolher o seu.'
                : '⚔️ Modo alterado para MODO LIVRE! Todos os heróis estão liberados para escolha.',
              at: Date.now(),
            });
          }
        }
        if (data.toggleBanHeroId && roomHeroes.has(data.toggleBanHeroId)) {
          if (room.banMode !== 'ban') {
            return sendJson(req, res, 409, { error: 'Esta sala está no Modo Livre (banimentos desativados).' });
          }
          if (room.banConfirmed[seat]) {
            return sendJson(req, res, 409, { error: 'Seus banimentos já foram confirmados nesta seleção.' });
          }
          const myBans = room.bans[seat] || (room.bans[seat] = []);
          const otherSeat = seat === 1 ? 2 : 1;
          const otherBans = room.bans[otherSeat] || [];
          const existingIdx = myBans.indexOf(data.toggleBanHeroId);
          if (existingIdx >= 0) {
            myBans.splice(existingIdx, 1);
          } else {
            if (otherBans.includes(data.toggleBanHeroId)) {
              return sendJson(req, res, 409, { error: 'Esse herói já foi banido pelo adversário.' });
            }
            if (myBans.length >= 3) {
              return sendJson(req, res, 409, { error: 'Você já atingiu o limite de 3 heróis banidos.' });
            }
            myBans.push(data.toggleBanHeroId);
            reassignBannedSelections();
          }
        }
        if (typeof data.confirmBans === 'boolean' && room.banMode === 'ban') {
          if (data.confirmBans) {
            room.banConfirmed[seat] = true;
            reassignBannedSelections();
            const listTxt = (room.bans[seat] || []).map(id => HERO_LABELS[id] || id).join(', ');
            room.chat.push({
              id: room.chat.length + 1,
              seat: 0,
              author: 'Sistema',
              text: listTxt
                ? `🚫 ${player.name} confirmou seus banimentos (${room.bans[seat].length}/3): ${listTxt}.`
                : `✅ ${player.name} confirmou sem banir nenhum herói (0/3).`,
              at: Date.now(),
            });
            if (room.banConfirmed[1] && room.banConfirmed[2]) {
              const allB = [...getBannedSet()].map(id => HERO_LABELS[id] || id).join(', ');
              room.chat.push({
                id: room.chat.length + 1,
                seat: 0,
                author: 'Sistema',
                text: allB
                  ? `⚔️ Fase de Banimentos concluída! Bloqueados para ambos: ${allB}. Agora escolham seus heróis!`
                  : '⚔️ Fase de Banimentos concluída sem heróis bloqueados! Escolham seus heróis!',
                at: Date.now(),
              });
            }
          } else {
            room.banConfirmed[seat] = false;
            player.ready = false;
          }
        }
        if (data.heroId && (roomHeroes.has(data.heroId) || data.heroId === 'random')) {
          if (data.heroId !== 'random' && getBannedSet().has(data.heroId)) {
            return sendJson(req, res, 409, { error: `${HERO_LABELS[data.heroId] || data.heroId} está banido nesta seleção!` });
          }
          player.heroId = data.heroId;
          player.ready = false;
        }
        if (data.mapId && (roomMaps.has(data.mapId) || data.mapId === 'random')) {
          if (seat !== 1) return sendJson(req, res, 403, { error: 'Apenas o criador da sala pode trocar o mapa.' });
          room.mapId = data.mapId;
        }
        if (data.turnTimerSec !== undefined && VALID_TURN_TIMERS.has(Number(data.turnTimerSec))) {
          if (seat !== 1) return sendJson(req, res, 403, { error: 'Apenas o criador da sala pode configurar o relógio de turno.' });
          room.turnTimerSec = Number(data.turnTimerSec);
        }
        if (data.seriesFormat === 'free' || data.seriesFormat === 'bo3') {
          if (seat !== 1) return sendJson(req, res, 403, { error: 'Apenas o criador da sala pode alterar o formato da série.' });
          if (room.seriesFormat !== data.seriesFormat) {
            room.seriesFormat = data.seriesFormat;
            room.seriesWinnerSeat = 0;
            if (room.seriesFormat === 'bo3' && (Number(room.score?.[1] || 0) >= 2 || Number(room.score?.[2] || 0) >= 2)) {
              room.score = { 1: 0, 2: 0 };
            }
            room.chat.push({
              id: room.chat.length + 1,
              seat: 0,
              author: 'Sistema',
              text: room.seriesFormat === 'bo3'
                ? '🏆 Formato alterado para MELHOR DE 3 (MD3)! Quem vencer 2 partidas conquista a série!'
                : '⚔️ Formato alterado para DUELO LIVRE (partidas avulsas).',
              at: Date.now(),
            });
          }
        }
        if (typeof data.isPublic === 'boolean') {
          if (seat !== 1) return sendJson(req, res, 403, { error: 'Apenas o criador da sala pode alterar a visibilidade da sala.' });
          if (room.isPublic !== data.isPublic) {
            room.isPublic = data.isPublic;
            room.chat.push({
              id: room.chat.length + 1,
              seat: 0,
              author: 'Sistema',
              text: room.isPublic
                ? '🌐 A sala agora é PÚBLICA e aparece na lista de Salas Abertas!'
                : '🔒 A sala agora é PRIVADA (acesso apenas pelo código).',
              at: Date.now(),
            });
          }
        }
        if (typeof data.ready === 'boolean') {
          if (data.ready && room.banMode === 'ban') {
            if (!room.banConfirmed?.[1] || !room.banConfirmed?.[2]) {
              return sendJson(req, res, 409, { error: 'Os dois jogadores precisam confirmar os banimentos antes de ficar PRONTO.' });
            }
            if (player.heroId !== 'random' && getBannedSet().has(player.heroId)) {
              return sendJson(req, res, 409, { error: 'Seu herói atual foi banido! Escolha outro herói antes de confirmar.' });
            }
          }
          player.ready = data.ready;
        }
        if (data.type === 'start') {
          if (seat !== 1) return sendJson(req, res, 403, { error: 'Apenas o criador da sala inicia a partida.' });
          if (!room.players[2]) return sendJson(req, res, 409, { error: 'Aguarde o Jogador 2 entrar na sala.' });
          if (room.banMode === 'ban' && (!room.banConfirmed?.[1] || !room.banConfirmed?.[2])) {
            return sendJson(req, res, 409, { error: 'Conclua os banimentos dos dois jogadores antes de iniciar.' });
          }
          if (!room.players[1].ready || !room.players[2].ready) {
            return sendJson(req, res, 409, { error: 'Ambos os jogadores precisam marcar PRONTO antes de iniciar.' });
          }
          const bannedNow = getBannedSet();
          const eligibleHeroes = new Set([...roomHeroes].filter(id => !bannedNow.has(id)));
          const heroPool = eligibleHeroes.size >= 2 ? eligibleHeroes : roomHeroes;
          // Resolve seleções aleatórias (random) de mapa e heróis respeitando protocolVersion e banimentos da sala
          if (data.resolvedMapId && roomMaps.has(data.resolvedMapId)) {
            room.mapId = data.resolvedMapId;
          } else if (room.mapId === 'random' || !roomMaps.has(room.mapId)) {
            room.mapId = pickRandomFromSet(roomMaps);
          }
          if (data.resolvedHeroes && typeof data.resolvedHeroes === 'object') {
            if (heroPool.has(data.resolvedHeroes[1])) room.players[1].heroId = data.resolvedHeroes[1];
            if (heroPool.has(data.resolvedHeroes[2])) room.players[2].heroId = data.resolvedHeroes[2];
          }
          if (room.players[1].heroId === 'random' || !heroPool.has(room.players[1].heroId)) {
            room.players[1].heroId = pickRandomFromSet(heroPool, room.players[2].heroId !== 'random' ? room.players[2].heroId : null);
          }
          if (room.players[2].heroId === 'random' || !heroPool.has(room.players[2].heroId)) {
            room.players[2].heroId = pickRandomFromSet(heroPool, room.players[1].heroId);
          }
          room.phase = 'PLAYING';
          room.revision = 1;
          room.matchSeed = crypto.randomInt(1, 2147483640);
          room.turnStartedAt = Date.now();
          room.consecutiveTimeouts = { 1: 0, 2: 0 };
          room.rematchInstantId = null;
          room.players[1].rematchVote = false;
          room.players[1].rematchMode = null;
          room.players[2].rematchVote = false;
          room.players[2].rematchMode = null;
          if (data.initialState && typeof data.initialState === 'object') {
            room.gameState = deepClone(data.initialState);
          } else {
            room.gameState = null;
          }
          const timerTxt = room.turnTimerSec > 0 ? ` (⏱️ ${room.turnTimerSec}s por turno)` : '';
          room.chat.push({ id: room.chat.length + 1, seat: 0, author: 'Sistema', text: `⚔️ Partida iniciada${timerTxt}! Boa sorte aos duelistas!`, at: Date.now() });
          broadcastRoom(room, 'start');
          return sendJson(req, res, 200, { ok: true, room: publicRoomView(room, seat) });
        }
        broadcastRoom(room, 'room');
        return sendJson(req, res, 200, { ok: true, room: publicRoomView(room, seat) });
      }

      // Sincronização do estado da partida com máscara de privacidade
      if (action === 'sync' && req.method === 'POST') {
        if (checkRate(req, res, 'sync', 360)) return;
        const { room, seat, isSpectator } = getAuthRoom(req, rawCode);
        if (isSpectator) return sendJson(req, res, 403, { error: 'Espectadores não podem sincronizar estado da partida.' });
        const data = await readBody(req, 512 * 1024);
        if (room.phase !== 'PLAYING' && room.phase !== 'FINISHED') {
          return sendJson(req, res, 409, { error: 'A sala não está em partida ativa.' });
        }
        if (!data.state || typeof data.state !== 'object') {
          return sendJson(req, res, 400, { error: 'Estado da partida ausente.' });
        }
        const expectedRev = Number(data.baseRevision);
        if (Number.isInteger(expectedRev) && expectedRev < room.revision) {
          return sendJson(req, res, 409, {
            error: 'Estado desatualizado. Sincronizando versão mais recente.',
            room: publicRoomView(room, seat),
          });
        }
        const prevActive = room.gameState?.activePlayer;
        const prevControl = getControllingSeat(room.gameState);
        room.gameState = mergeGameState(room, seat, data.state, data.opponentOps || []);
        room.gameState.lastActorSeat = seat;
        room.gameState.lastEvent = data.eventLabel || '';
        room.revision += 1;
        if (!room.consecutiveTimeouts) room.consecutiveTimeouts = { 1: 0, 2: 0 };
        if (seat === 1 || seat === 2) room.consecutiveTimeouts[seat] = 0;
        const nextControl = getControllingSeat(room.gameState);
        if (room.gameState.activePlayer !== prevActive || nextControl !== prevControl) {
          room.turnStartedAt = Date.now();
        }
        if (room.gameState.isGameOver) {
          room.phase = 'FINISHED';
          if (room.scoredMatchSeed !== room.matchSeed) {
            const hp1 = Number(room.gameState.fighter1?.hp ?? 0);
            const hp2 = Number(room.gameState.fighter2?.hp ?? 0);
            let winnerSeat = 0;
            if (hp1 <= 0 && hp2 > 0) winnerSeat = 2;
            else if (hp2 <= 0 && hp1 > 0) winnerSeat = 1;
            room.scoredMatchSeed = room.matchSeed;
            if (winnerSeat === 1 || winnerSeat === 2) {
              room.score[winnerSeat] = Number(room.score[winnerSeat] || 0) + 1;
              recordLeaderboardMatch(room, winnerSeat);
              const winName = room.players[winnerSeat]?.name || `Jogador ${winnerSeat}`;
              let scoreMsg = `🏆 Vitória de ${winName}! Placar da sala: ${room.score[1]} × ${room.score[2]}.`;
              if (room.seriesFormat === 'bo3') {
                if (room.score[winnerSeat] >= 2) {
                  room.seriesWinnerSeat = winnerSeat;
                  scoreMsg = `👑 CAMPEÃO DA SÉRIE MD3! ${winName} venceu a Melhor de 3 por ${room.score[1]} × ${room.score[2]}!`;
                } else if (room.score[1] === 1 && room.score[2] === 1) {
                  scoreMsg = `🔥 SÉRIE MD3 EMPATADA (1 × 1)! Próximo duelo é o JOGO DECISIVO!`;
                } else {
                  scoreMsg = `🏆 Vitória de ${winName}! Série MD3: ${room.score[1]} × ${room.score[2]} (quem vencer 2 leva!).`;
                }
              }
              room.chat.push({
                id: room.chat.length + 1,
                seat: 0,
                author: 'Sistema',
                text: scoreMsg,
                at: Date.now(),
              });
            }
          }
        }
        broadcastRoom(room, 'state');
        return sendJson(req, res, 200, { ok: true, revision: room.revision, room: publicRoomView(room, seat) });
      }

      // Revelação legítima da mão adversária por efeito de carta (ex.: Sinbad, Sherlock, Snicker-Snack)
      if (action === 'peek' && req.method === 'POST') {
        if (checkRate(req, res, 'peek', 30)) return;
        const { room, seat, isSpectator, player } = getAuthRoom(req, rawCode);
        if (isSpectator) return sendJson(req, res, 403, { error: 'Espectadores não podem revelar mãos.' });
        const data = await readBody(req, 2048);
        if (room.phase !== 'PLAYING' || !room.gameState) {
          return sendJson(req, res, 409, { error: 'A sala não está em partida ativa.' });
        }
        const oppKey = seat === 1 ? 'fighter2' : 'fighter1';
        const oppHand = deepClone(room.gameState[oppKey]?.hand || []);
        const reason = sanitizeName(data.reason || 'efeito de carta', 'efeito de carta');
        room.chat.push({ id: room.chat.length + 1, seat: 0, author: 'Sistema', text: `👁️ ${player.name} observou a mão adversária (${reason}).`, at: Date.now() });
        if (room.chat.length > 60) room.chat.splice(0, room.chat.length - 60);
        broadcastRoom(room, 'chat');
        return sendJson(req, res, 200, { ok: true, hand: oppHand });
      }

      // Chat rápido / Emotes táticos da sala (jogadores e espectadores)
      if (action === 'chat' && req.method === 'POST') {
        if (checkRate(req, res, 'chat', 60)) return;
        const { room, seat, isSpectator, player } = getAuthRoom(req, rawCode);
        const data = await readBody(req, 2048);
        const isEmote = !!data.isEmote;
        const text = String(data.text || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, isEmote ? 64 : 160);
        if (!text) return sendJson(req, res, 400, { error: 'Mensagem vazia.' });
        const now = Date.now();
        if (isEmote) {
          const lastAt = Number(player.lastEmoteAt || 0);
          if (now - lastAt < 1800) {
            return sendJson(req, res, 429, { error: 'Aguarde um instante antes de enviar outro emote.' });
          }
          player.lastEmoteAt = now;
        }
        const author = isSpectator ? `👁️ ${player.name}` : player.name;
        room.chat.push({ id: room.chat.length + 1, seat: isSpectator ? 3 : seat, author, text, isEmote, at: now });
        if (room.chat.length > 60) room.chat.splice(0, room.chat.length - 60);
        broadcastRoom(room, 'chat');
        return sendJson(req, res, 200, { ok: true });
      }

      // Revanche (1 clique instantânea com mesmos heróis OU troca de heróis no lobby)
      if (action === 'rematch' && req.method === 'POST') {
        const { room, seat, isSpectator, player } = getAuthRoom(req, rawCode);
        if (isSpectator) return sendJson(req, res, 403, { error: 'Espectadores não podem votar revanche.' });
        const data = await readBody(req, 1024);
        const requestedMode = data.mode === 'instant' ? 'instant' : 'lobby';
        const alreadyVotedSame = player.rematchVote && player.rematchMode === requestedMode;
        player.rematchVote = true;
        player.rematchMode = requestedMode;
        if (!alreadyVotedSame) {
          room.chat.push({
            id: room.chat.length + 1,
            seat: 0,
            author: 'Sistema',
            text: requestedMode === 'instant'
              ? `🔄 ${player.name} quer JOGAR NOVAMENTE (mesmos heróis)!`
              : `🎭 ${player.name} pediu revanche no lobby (trocar heróis)!`,
            at: Date.now(),
          });
        }
        if (room.players[1]?.rematchVote && room.players[2]?.rematchVote) {
          const bothInstant = room.players[1].rematchMode === 'instant' && room.players[2].rematchMode === 'instant';
          const isBo3 = room.seriesFormat === 'bo3';
          const startingNewSeries = isBo3 && Number(room.seriesWinnerSeat || 0) > 0;
          if (startingNewSeries) {
            room.score = { 1: 0, 2: 0 };
            room.seriesWinnerSeat = 0;
          }
          room.phase = 'LOBBY';
          room.gameState = null;
          room.turnStartedAt = null;
          room.consecutiveTimeouts = { 1: 0, 2: 0 };
          room.revision += 1;
          if (!bothInstant) {
            room.bans = { 1: [], 2: [] };
            room.banConfirmed = { 1: false, 2: false };
          }
          room.players[1].ready = bothInstant;
          room.players[2].ready = bothInstant;
          room.players[1].rematchVote = false;
          room.players[1].rematchMode = null;
          room.players[2].rematchVote = false;
          room.players[2].rematchMode = null;
          room.rematchInstantId = bothInstant ? Date.now() : null;
          let rematchMsg;
          if (startingNewSeries) {
            rematchMsg = bothInstant
              ? '🔄 Nova Série MD3 iniciada em 1 clique (Placar zerado: 0 × 0)! Iniciando Jogo 1/3...'
              : '🔄 Nova Série MD3 aberta (Placar zerado: 0 × 0)! Escolham os heróis no lobby.';
          } else if (isBo3) {
            const gameNum = (room.score[1] || 0) + (room.score[2] || 0) + 1;
            const label = gameNum >= 3 ? '🔥 JOGO DECISIVO (3/3)' : `⚔️ Jogo ${gameNum}/3`;
            rematchMsg = bothInstant
              ? `${label} da Série MD3 (${room.score[1]} × ${room.score[2]}) iniciando agora!`
              : `${label} da Série MD3 (${room.score[1]} × ${room.score[2]})! Escolham os heróis no lobby.`;
          } else {
            rematchMsg = bothInstant
              ? `⚡ Revanche em 1 clique aceita! Iniciando novo duelo com os mesmos heróis (Placar: ${room.score[1]} × ${room.score[2]})...`
              : `🔄 Revanche aceita! Placar atual: ${room.score[1]} × ${room.score[2]}. Escolham os heróis no lobby.`;
          }
          room.chat.push({
            id: room.chat.length + 1,
            seat: 0,
            author: 'Sistema',
            text: rematchMsg,
            at: Date.now(),
          });
        }
        broadcastRoom(room, 'room');
        return sendJson(req, res, 200, { ok: true, room: publicRoomView(room, seat) });
      }

      // Reivindicação autoritativa de timeout AFK quando o adversário estourou o relógio de turno
      if (action === 'claim-timeout' && req.method === 'POST') {
        if (checkRate(req, res, 'timeout', 30)) return;
        const { room, seat, isSpectator } = getAuthRoom(req, rawCode);
        if (isSpectator) return sendJson(req, res, 403, { error: 'Espectadores não podem reivindicar timeout.' });
        if (room.phase !== 'PLAYING' || !room.gameState || room.gameState.isGameOver) {
          return sendJson(req, res, 409, { error: 'A partida não está em andamento.' });
        }
        const timerSec = Number(room.turnTimerSec || 0);
        if (timerSec <= 0 || !room.turnStartedAt) {
          return sendJson(req, res, 400, { error: 'Esta sala está no modo Livre (sem relógio de turno).' });
        }
        const afkSeat = getControllingSeat(room.gameState);
        if (afkSeat === seat) {
          return sendJson(req, res, 409, { error: 'É a sua própria vez de agir.' });
        }
        const graceMs = 5000; // 5s de margem de segurança para latência e auto-timeout do cliente
        // Jogador com a conexão caída ganha +2 min para RECONECTAR antes de perder o turno por AFK
        const afkPlayer = room.players[afkSeat];
        const reconnectGraceMs = (afkPlayer && afkPlayer.clients && afkPlayer.clients.size === 0) ? 120000 : 0;
        const elapsedMs = Date.now() - Number(room.turnStartedAt);
        if (elapsedMs < (timerSec * 1000 + graceMs + reconnectGraceMs)) {
          const waitSec = Math.ceil((timerSec * 1000 + graceMs + reconnectGraceMs - elapsedMs) / 1000);
          return sendJson(req, res, 409, { error: reconnectGraceMs ? `O oponente está reconectando. Aguarde ${waitSec}s antes de pular o turno.` : `Aguarde ${waitSec}s de margem antes de pular o turno AFK.` });
        }
        if (!room.consecutiveTimeouts) room.consecutiveTimeouts = { 1: 0, 2: 0 };
        room.consecutiveTimeouts[afkSeat] = Number(room.consecutiveTimeouts[afkSeat] || 0) + 1;
        const afkName = room.players[afkSeat]?.name || `Jogador ${afkSeat}`;
        const claimantName = room.players[seat]?.name || `Jogador ${seat}`;
        room.revision += 1;

        if (room.consecutiveTimeouts[afkSeat] >= 2) {
          // 2 timeouts seguidos sem responder -> Vitória por W.O. (AFK)
          const afkKey = afkSeat === 1 ? 'fighter1' : 'fighter2';
          if (room.gameState[afkKey]) room.gameState[afkKey].hp = 0;
          room.gameState.isGameOver = true;
          room.gameState.interactionState = 'IDLE';
          room.gameState.lastActorSeat = 0;
          room.gameState.lastEvent = `timeout_wo_${afkSeat}`;
          room.phase = 'FINISHED';
          if (room.scoredMatchSeed !== room.matchSeed) {
            room.scoredMatchSeed = room.matchSeed;
            room.score[seat] = Number(room.score[seat] || 0) + 1;
            recordLeaderboardMatch(room, seat);
            if (room.seriesFormat === 'bo3' && room.score[seat] >= 2) {
              room.seriesWinnerSeat = seat;
            }
          }
          const woSuffix = (room.seriesFormat === 'bo3' && room.seriesWinnerSeat === seat)
            ? ` 👑 ${claimantName} É CAMPEÃO DA SÉRIE MD3 (${room.score[1]} × ${room.score[2]})!`
            : ` Placar: ${room.score[1]} × ${room.score[2]}.`;
          room.chat.push({
            id: room.chat.length + 1,
            seat: 0,
            author: 'Sistema',
            text: `⏱️ Vitória por W.O. de ${claimantName}! ${afkName} ficou inativo (AFK) por 2 turnos seguidos.${woSuffix}`,
            at: Date.now(),
          });
        } else {
          // 1º timeout AFK -> limpa estados travados e passa o turno com segurança para o adversário
          room.gameState.activePlayer = seat;
          room.gameState.actionsLeft = 2;
          room.gameState.interactionState = 'IDLE';
          room.gameState.pendingAttackCard = null;
          room.gameState.pendingDefenseCard = null;
          room.gameState.pendingArthurBoostCard = null;
          room.gameState.pendingOnlineEffect = null;
          room.gameState.revealHandToSeat = 0;
          room.gameState.lastActorSeat = 0;
          room.gameState.lastEvent = `timeout_skip_${afkSeat}`;
          room.turnStartedAt = Date.now();
          room.chat.push({
            id: room.chat.length + 1,
            seat: 0,
            author: 'Sistema',
            text: `⏱️ Tempo esgotado! ${afkName} não respondeu — turno passado para ${claimantName} (aviso AFK 1/2).`,
            at: Date.now(),
          });
        }
        broadcastRoom(room, 'state');
        return sendJson(req, res, 200, { ok: true, revision: room.revision, room: publicRoomView(room, seat) });
      }

      // Sair da sala
      if (action === 'leave' && req.method === 'POST') {
        const { room, seat, isSpectator, player } = getAuthRoom(req, rawCode);
        if (isSpectator) {
          for (const c of player.clients) c.end();
          room.spectators.delete(player.token);
          room.chat.push({ id: room.chat.length + 1, seat: 0, author: 'Sistema', text: `👁️ ${player.name} deixou de assistir.`, at: Date.now() });
          broadcastRoom(room, 'peer');
          return sendJson(req, res, 200, { ok: true });
        }
        room.chat.push({ id: room.chat.length + 1, seat: 0, author: 'Sistema', text: `${player.name} saiu da sala.`, at: Date.now() });
        if (seat === 1) {
          // Encerra a sala se o anfitrião sair
          for (const p of [room.players[1], room.players[2], ...room.spectators.values()]) {
            if (!p) continue;
            for (const c of p.clients) { sendSse(c, 'closed', { reason: 'O criador encerrou a sala.' }); c.end(); }
          }
          rooms.delete(room.code);
        } else {
          for (const c of player.clients) c.end();
          room.players[2] = null;
          room.phase = 'LOBBY';
          room.gameState = null;
          room.turnStartedAt = null;
          if (room.players[1]) room.players[1].ready = false;
          broadcastRoom(room, 'room');
        }
        return sendJson(req, res, 200, { ok: true });
      }

      return sendJson(req, res, 405, { error: 'Método não permitido.' });
    } catch (err) {
      return sendJson(req, res, err.status || 500, { error: err.status ? err.message : 'Erro interno do servidor.' });
    }
  });

  server.on('close', () => clearInterval(cleanupTimer));
  return server;
}

if (require.main === module) {
  const srv = createOnlineServer();
  srv.listen(PORT, HOST, () => {
    console.log(`🌐 BRMATCHED Online Server v6.0.4 (retrocompatível 4.0/5.0/6.0) ativo em http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`   Health check: http://localhost:${PORT}/api/health`);
  });
}

module.exports = { createOnlineServer, rooms };
