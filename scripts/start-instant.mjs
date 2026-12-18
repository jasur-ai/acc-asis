/**
 * acc.asis (ACAS) — Real Local PC Server (http://localhost:4000) + Telegram Agent (@accass_agent)
 *
 * Features:
 * 1. Persistent MTProto StringSession saved to D:\projects\helper.art\.acas-session.json
 *    -> User stays logged in automatically until they explicitly click "Log Out" in Profil!
 * 2. Automatic Telegram Chat Folders (Api.messages.GetDialogFilters) & Channel Scanner
 *    -> User can scan ALL chats/channels, or select 1 / multiple Chat Folders in Profil.
 * 3. Reads messages from selected folders/channels one by one and extracts structured insights.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// 1. Load .env
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) {
      const k = t.slice(0, eq).trim();
      const v = t.slice(eqIdx(t));
      if (!process.env[k]) process.env[k] = trimmedVal(t, eq);
    }
  }
}
function eqIdx(s) { return s.indexOf('=') + 1; }
function trimmedVal(s, eq) { return s.slice(eq + 1).trim(); }

const BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const ADMIN_TELEGRAM_ID = '8004724563';
const SERVER_STARTED_AT = Date.now();
const PUBLIC_MINI_APP_URL =
  process.env.MINI_APP_URL && process.env.MINI_APP_URL.startsWith('https://')
    ? process.env.MINI_APP_URL
    : 'https://acc-asis.vercel.app';

const USERS_DB_FILE = path.resolve(process.cwd(), '.acas-users-db.json');
const LEGACY_SESSION_FILE = path.resolve(process.cwd(), '.acas-session.json');
const LEGACY_BACKUP_FILE = path.resolve(process.cwd(), '.acas-session.backup.json');

// Copy study-desk welcome photo to public/bot-banner.jpg
const bannerDest = path.resolve(process.cwd(), 'public/bot-banner.jpg');
const newWelcomeImg =
  'C:/Users/jasur/.gemini/antigravity/brain/a9daa273-b844-4f27-9658-ea1da06e5e5d/.user_uploaded/media_1795680230265_eff39717.jpg';
if (fs.existsSync(newWelcomeImg)) {
  try {
    fs.copyFileSync(newWelcomeImg, bannerDest);
  } catch {}
}

// Multi-User Isolated Session Store + Permanent All-Time User Registry + Admin Telemetry (Admin ID: 8004724563)
function defaultAnalyticsState() {
  return {
    totalAppOpens: 0,
    totalPostClicks: 0,
    totalSearches: 0,
    moduleEngagement: { events: 0, conferences: 0, volunteering: 0, scholarships: 0, competitions: 0 },
    channelClicks: {},
    postClicks: {},
    searchTerms: {},
  };
}

function sanitizeAnalyticsState(raw) {
  const def = defaultAnalyticsState();
  if (!raw || typeof raw !== 'object') return def;
  const me = raw.moduleEngagement && typeof raw.moduleEngagement === 'object' ? raw.moduleEngagement : {};
  return {
    totalAppOpens: Number(raw.totalAppOpens || 0),
    totalPostClicks: Number(raw.totalPostClicks || 0),
    totalSearches: Number(raw.totalSearches || 0),
    moduleEngagement: {
      events: Number(me.events || 0),
      conferences: Number(me.conferences || 0),
      volunteering: Number(me.volunteering || 0),
      scholarships: Number(me.scholarships || 0),
      competitions: Number(me.competitions || 0),
    },
    channelClicks: raw.channelClicks && typeof raw.channelClicks === 'object' ? raw.channelClicks : {},
    postClicks: raw.postClicks && typeof raw.postClicks === 'object' ? raw.postClicks : {},
    searchTerms: raw.searchTerms && typeof raw.searchTerms === 'object' ? raw.searchTerms : {},
  };
}

function loadAllUsersDb() {
  if (!fs.existsSync(USERS_DB_FILE)) {
    return {
      users: {},
      botVisitors: {},
      userRegistry: {},
      dailyActivity: {},
      allTimeTotals: { scans: 0, messagesRead: 0, insightsFound: 0 },
      analytics: defaultAnalyticsState(),
      contactThreads: {},
      contactTelegramMap: {},
      botContactPending: {},
      botSuggestPending: {},
      suggestions: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(USERS_DB_FILE, 'utf8'));
    return {
      users: parsed && typeof parsed.users === 'object' ? parsed.users : {},
      botVisitors: parsed && typeof parsed.botVisitors === 'object' ? parsed.botVisitors : {},
      userRegistry: parsed && typeof parsed.userRegistry === 'object' ? parsed.userRegistry : {},
      dailyActivity: parsed && typeof parsed.dailyActivity === 'object' ? parsed.dailyActivity : {},
      allTimeTotals:
        parsed && typeof parsed.allTimeTotals === 'object'
          ? {
              scans: Number(parsed.allTimeTotals.scans || 0),
              messagesRead: Number(parsed.allTimeTotals.messagesRead || 0),
              insightsFound: Number(parsed.allTimeTotals.insightsFound || 0),
            }
          : { scans: 0, messagesRead: 0, insightsFound: 0 },
      analytics: sanitizeAnalyticsState(parsed?.analytics),
      contactThreads: parsed && typeof parsed.contactThreads === 'object' ? parsed.contactThreads : {},
      contactTelegramMap: parsed && typeof parsed.contactTelegramMap === 'object' ? parsed.contactTelegramMap : {},
      botContactPending: parsed && typeof parsed.botContactPending === 'object' ? parsed.botContactPending : {},
      botSuggestPending: parsed && typeof parsed.botSuggestPending === 'object' ? parsed.botSuggestPending : {},
      suggestions: Array.isArray(parsed?.suggestions) ? parsed.suggestions : [],
      demoAccount: parsed && typeof parsed.demoAccount === 'object' ? parsed.demoAccount : null,
    };
  } catch {
    return {
      users: {},
      botVisitors: {},
      userRegistry: {},
      dailyActivity: {},
      allTimeTotals: { scans: 0, messagesRead: 0, insightsFound: 0 },
      analytics: defaultAnalyticsState(),
      contactThreads: {},
      contactTelegramMap: {},
      botContactPending: {},
      botSuggestPending: {},
      suggestions: [],
      demoAccount: null,
    };
  }
}

let r2SyncTimer = null;
let r2SyncInFlight = false;
let r2SyncPendingJson = '';

function getR2Config() {
  const endpoint = String(process.env.CF_R2_ENDPOINT || '').replace(/\/+$/, '').trim();
  const bucket = String(process.env.CF_R2_BUCKET || '').trim();
  const accessKeyId = String(process.env.CF_R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(process.env.CF_R2_SECRET_ACCESS_KEY || '').trim();
  const provider = String(process.env.DB_PROVIDER || '').toLowerCase().trim();
  const enabled = Boolean(endpoint && bucket && accessKeyId && secretAccessKey && (provider === '' || provider === 'r2'));
  return { enabled, endpoint, bucket, accessKeyId, secretAccessKey };
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

async function r2SignedRequest(method, objectKey, bodyBuf = null) {
  const cfg = getR2Config();
  if (!cfg.enabled) return null;
  const u = new URL(cfg.endpoint);
  const host = u.host;
  const cleanKey = String(objectKey || '').replace(/^\/+/, '');
  const canonicalUri = `/${cfg.bucket}/${cleanKey}`;
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const payloadHash = crypto.createHash('sha256').update(bodyBuf || Buffer.alloc(0)).digest('hex');

  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = `${method}\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalRequestHash = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${canonicalRequestHash}`;

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const headers = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (bodyBuf) {
    headers['Content-Type'] = 'application/json';
  }

  return fetch(`${cfg.endpoint}${canonicalUri}`, {
    method,
    headers,
    body: bodyBuf || undefined,
    signal: AbortSignal.timeout(10000),
  });
}

function mergeDbObjectsByTimestamp(remoteMap, localMap, tsFields = ['updatedAt', 'lastSeenAt']) {
  const out = { ...(remoteMap && typeof remoteMap === 'object' ? remoteMap : {}) };
  for (const [k, loc] of Object.entries(localMap && typeof localMap === 'object' ? localMap : {})) {
    const rem = out[k];
    if (!rem || typeof rem !== 'object') {
      out[k] = loc;
      continue;
    }
    if (!loc || typeof loc !== 'object') continue;
    const remTs = Math.max(...tsFields.map((f) => Number(rem[f] || 0)), 0);
    const locTs = Math.max(...tsFields.map((f) => Number(loc[f] || 0)), 0);
    if (Array.isArray(rem.messages) || Array.isArray(loc.messages)) {
      const msgMap = new Map();
      for (const m of [...(rem.messages || []), ...(loc.messages || [])]) {
        if (!m || !m.text) continue;
        const mk = m.id || `${m.from}_${m.ts}_${m.text.slice(0, 24)}`;
        if (!msgMap.has(mk)) msgMap.set(mk, m);
      }
      const mergedMsgs = Array.from(msgMap.values())
        .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
        .slice(-500);
      out[k] = { ...(locTs >= remTs ? { ...rem, ...loc } : { ...loc, ...rem }), messages: mergedMsgs };
    } else {
      out[k] = locTs >= remTs ? { ...rem, ...loc } : { ...loc, ...rem };
    }
  }
  return out;
}

async function flushR2SyncQueue() {
  if (r2SyncInFlight || !r2SyncPendingJson) return;
  const payload = r2SyncPendingJson;
  r2SyncPendingJson = '';
  r2SyncInFlight = true;
  try {
    await r2SignedRequest('PUT', 'acas-users-db.json', Buffer.from(payload, 'utf8'));
  } catch (e) {
    console.error('R2 sync note:', e?.message || e);
  } finally {
    r2SyncInFlight = false;
    if (r2SyncPendingJson) setTimeout(flushR2SyncQueue, 300);
  }
}

function scheduleR2DbSync(db) {
  if (!getR2Config().enabled) return;
  try {
    const clone = { ...db };
    delete clone.demoAccount;
    r2SyncPendingJson = JSON.stringify(clone);
    clearTimeout(r2SyncTimer);
    r2SyncTimer = setTimeout(flushR2SyncQueue, 1200);
  } catch {}
}

function mergeAnalyticsStates(remoteRaw, localRaw) {
  const rem = sanitizeAnalyticsState(remoteRaw);
  const loc = sanitizeAnalyticsState(localRaw);
  const mergeMap = (rMap, lMap, valFn) => {
    const out = { ...(rMap || {}) };
    for (const [k, lv] of Object.entries(lMap || {})) {
      out[k] = valFn(out[k], lv);
    }
    return out;
  };
  const me = {};
  for (const mk of ['events', 'conferences', 'volunteering', 'scholarships', 'competitions']) {
    me[mk] = Math.max(Number(rem.moduleEngagement[mk] || 0), Number(loc.moduleEngagement[mk] || 0));
  }
  return {
    totalAppOpens: Math.max(rem.totalAppOpens, loc.totalAppOpens),
    totalPostClicks: Math.max(rem.totalPostClicks, loc.totalPostClicks),
    totalSearches: Math.max(rem.totalSearches, loc.totalSearches),
    moduleEngagement: me,
    channelClicks: mergeMap(rem.channelClicks, loc.channelClicks, (a, b) => {
      if (!a) return b;
      const u = Array.from(new Set([...(a.uniqueUsers || []), ...(b?.uniqueUsers || [])])).slice(0, 500);
      return {
        handle: b?.handle || a.handle || '',
        title: b?.title || a.title || '',
        clicks: Math.max(Number(a.clicks || 0), Number(b?.clicks || 0)),
        uniqueUsers: u,
        lastAt: Math.max(Number(a.lastAt || 0), Number(b?.lastAt || 0)),
      };
    }),
    postClicks: mergeMap(rem.postClicks, loc.postClicks, (a, b) => {
      if (!a) return b;
      return {
        id: b?.id || a.id || '',
        title: b?.title || a.title || '',
        channelHandle: b?.channelHandle || a.channelHandle || '',
        moduleId: b?.moduleId || a.moduleId || '',
        clicks: Math.max(Number(a.clicks || 0), Number(b?.clicks || 0)),
        lastAt: Math.max(Number(a.lastAt || 0), Number(b?.lastAt || 0)),
      };
    }),
    searchTerms: mergeMap(rem.searchTerms, loc.searchTerms, (a, b) => {
      if (!a) return b;
      return {
        term: b?.term || a.term || '',
        count: Math.max(Number(a.count || 0), Number(b?.count || 0)),
        lastAt: Math.max(Number(a.lastAt || 0), Number(b?.lastAt || 0)),
      };
    }),
  };
}

async function hydrateUsersDbFromR2() {
  if (!getR2Config().enabled) return false;
  try {
    const res = await r2SignedRequest('GET', 'acas-users-db.json');
    if (!res || !res.ok) return false;
    const remote = await res.json();
    if (!remote || typeof remote !== 'object') return false;
    const local = loadAllUsersDb();
    const merged = {
      users: mergeDbObjectsByTimestamp(remote.users, local.users, ['updatedAt', 'prefsUpdatedAt', 'createdAt']),
      botVisitors: mergeDbObjectsByTimestamp(remote.botVisitors, local.botVisitors, ['lastSeenAt', 'firstSeenAt']),
      userRegistry: mergeDbObjectsByTimestamp(remote.userRegistry, local.userRegistry, ['lastSeenAt', 'firstSeenAt']),
      dailyActivity: { ...(remote.dailyActivity || {}), ...(local.dailyActivity || {}) },
      allTimeTotals: {
        scans: Math.max(Number(remote.allTimeTotals?.scans || 0), Number(local.allTimeTotals?.scans || 0)),
        messagesRead: Math.max(Number(remote.allTimeTotals?.messagesRead || 0), Number(local.allTimeTotals?.messagesRead || 0)),
        insightsFound: Math.max(Number(remote.allTimeTotals?.insightsFound || 0), Number(local.allTimeTotals?.insightsFound || 0)),
      },
      analytics: mergeAnalyticsStates(remote.analytics, local.analytics),
      contactThreads: mergeDbObjectsByTimestamp(remote.contactThreads, local.contactThreads, ['updatedAt']),
      contactTelegramMap: { ...(remote.contactTelegramMap || {}), ...(local.contactTelegramMap || {}) },
      botContactPending: { ...(remote.botContactPending || {}), ...(local.botContactPending || {}) },
      botSuggestPending: { ...(remote.botSuggestPending || {}), ...(local.botSuggestPending || {}) },
      suggestions: (() => {
        const sMap = new Map();
        for (const s of [...(remote.suggestions || []), ...(local.suggestions || [])]) {
          if (!s || !s.id) continue;
          const prev = sMap.get(s.id);
          if (!prev || Number(s.updatedAt || s.ts || 0) >= Number(prev.updatedAt || prev.ts || 0)) {
            sMap.set(s.id, s);
          }
        }
        return Array.from(sMap.values()).sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0)).slice(0, 300);
      })(),
      demoAccount: local.demoAccount || remote.demoAccount || null,
    };
    fs.writeFileSync(USERS_DB_FILE, JSON.stringify(merged, null, 2), 'utf8');
    console.log(
      `☁️  [Cloudflare R2] Baza yuklandi (${Object.keys(merged.users).length} sessiya, ${Object.keys(merged.contactThreads).length} murojaat).`
    );
    return true;
  } catch (e) {
    console.log('R2 hydrate note:', e?.message || e);
    return false;
  }
}

function saveAllUsersDb(db) {
  try {
    fs.writeFileSync(USERS_DB_FILE, JSON.stringify(db, null, 2), 'utf8');
  } catch (e) {
    console.error('Users DB save error:', e.message);
  }
  scheduleR2DbSync(db);
}

// DOIMIY DEMO HISOB (+998 12 345 67 89 | 2FA: 123456789) — Har bir yo'nalishda 3 tadan namuna e'lon bilan!
const DEMO_PHONE_DISPLAY = '+998 12 345 67 89';
const DEMO_PASSWORD = '123456789';
const DEMO_SESSION_PREFIX = 'ACAS_DEMO_PERMANENT_SESSION_123456789';

function isDemoPhoneNumber(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return false;
  return digits === '123456789' || digits === '998123456789' || (digits.length <= 13 && digits.endsWith('123456789'));
}

function isDemoTokenOrRecord(token, rec) {
  return (
    String(token || '').startsWith(DEMO_SESSION_PREFIX) ||
    Boolean(rec?.isDemo) ||
    Boolean(rec?.session?.isDemo)
  );
}

const DEMO_UZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];

function formatDemoUzDate(offsetDays) {
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  const mLower = DEMO_UZ_MONTHS[base.getMonth()];
  const mCap = mLower.charAt(0).toUpperCase() + mLower.slice(1);
  return {
    daysRemaining: offsetDays,
    label: `${base.getDate()}-${mLower}`,
    monthYear: `${mCap} ${base.getFullYear()}`,
  };
}

function buildDemoDataset() {
  const d3 = formatDemoUzDate(3);
  const d4 = formatDemoUzDate(4);
  const d6 = formatDemoUzDate(6);
  const d7 = formatDemoUzDate(7);
  const d9 = formatDemoUzDate(9);
  const d10 = formatDemoUzDate(10);
  const d12 = formatDemoUzDate(12);
  const d14 = formatDemoUzDate(14);
  const d15 = formatDemoUzDate(15);
  const d16 = formatDemoUzDate(16);
  const d18 = formatDemoUzDate(18);
  const d20 = formatDemoUzDate(20);
  const d21 = formatDemoUzDate(21);
  const d24 = formatDemoUzDate(24);
  const d30 = formatDemoUzDate(30);

  const folders = [
    { id: 'all', title: 'Barcha kanallar va guruhlar', chatsCount: 8 },
    { id: 'folder_demo_edu', title: 'Talaba & Grantlar', chatsCount: 3 },
    { id: 'folder_demo_it', title: 'IT & Hackathon', chatsCount: 2 },
    { id: 'folder_demo_sci', title: 'Ilmiy Jurnallar', chatsCount: 2 },
    { id: 'folder_demo_vol', title: 'Volontyorlik', chatsCount: 1 },
    { id: 'smart_channels', title: 'Faqat Kanallar', chatsCount: 6 },
    { id: 'smart_groups', title: 'Faqat Guruhlar', chatsCount: 2 },
  ];

  const chats = [
    { id: 'chat_demo_zakovat', title: 'Toshkent Zakovat Klubi', username: 'demo_zakovat_club', isChannel: true, chatsCount: 1, folders: ['all', 'folder_demo_edu', 'smart_channels'] },
    { id: 'chat_demo_itpark', title: 'IT Park Tadbirlar', username: 'demo_itpark_events', isChannel: true, chatsCount: 1, folders: ['all', 'folder_demo_it', 'smart_channels'] },
    { id: 'chat_demo_oak', title: 'OAK Ilmiy Jurnallar', username: 'demo_oak_jurnallar', isChannel: true, chatsCount: 1, folders: ['all', 'folder_demo_sci', 'smart_channels'] },
    { id: 'chat_demo_conf', title: 'Xalqaro Ilmiy Anjumanlar', username: 'demo_ilmiy_anjuman', isChannel: true, chatsCount: 1, folders: ['all', 'folder_demo_sci', 'smart_channels'] },
    { id: 'chat_demo_vol', title: 'Yoshlar Volontyorlik Harakati', username: 'demo_youth_volunteers', isChannel: false, chatsCount: 1, folders: ['all', 'folder_demo_vol', 'smart_groups'] },
    { id: 'chat_demo_grants', title: 'Global Grants & Scholarships', username: 'demo_grants_uz', isChannel: true, chatsCount: 1, folders: ['all', 'folder_demo_edu', 'smart_channels'] },
    { id: 'chat_demo_hack', title: 'Uzbekistan Hackathons', username: 'demo_hackathons_uz', isChannel: true, chatsCount: 1, folders: ['all', 'folder_demo_it', 'smart_channels'] },
    { id: 'chat_demo_comp', title: 'Talabalar Tanlovlar Guruhi', username: 'demo_student_contests', isChannel: false, chatsCount: 1, folders: ['all', 'folder_demo_edu', 'smart_groups'] },
  ];

  const insights = [
    // 1. TADBIRLAR (3 ta)
    {
      id: 'demo-events-1',
      moduleId: 'events',
      category: 'Zakovat',
      title: 'Toshkent Talabalar Zakovat Qishki Kubogi — Jamoaviy O‘yin',
      insight: 'Oliygohlar o‘rtasida 6 kishilik jamoalar uchun Zakovat intellektual ligasi. Ro‘yxatdan o‘tish bepul.',
      daysRemaining: d3.daysRemaining,
      deadlineFormatted: d3.label,
      dateFormatted: d3.label,
      location: 'Toshkent, Yoshlar Ijod Saroyi',
      organizer: 'Toshkent Zakovat Klubi',
      channelHandle: 'demo_zakovat_club',
      channelTitle: 'Toshkent Zakovat Klubi',
      registrationLink: 'https://t.me/demo_zakovat_club/101',
      sourceUrl: 'https://t.me/demo_zakovat_club/101',
    },
    {
      id: 'demo-events-2',
      moduleId: 'events',
      category: 'Debate',
      title: 'Tashkent English & Uzbek Debate Forum — Ochiq Sessiya',
      insight: 'Parlament formatidagi debat turniri va notiqlik mahorati uchrashuvi. Delegatlar uchun arizalar qabuli ochiq.',
      daysRemaining: d7.daysRemaining,
      deadlineFormatted: d7.label,
      dateFormatted: d7.label,
      location: 'Toshkent / HyFlex',
      organizer: 'IT Park Tadbirlar',
      channelHandle: 'demo_itpark_events',
      channelTitle: 'IT Park Tadbirlar',
      registrationLink: 'https://t.me/demo_itpark_events/204',
      sourceUrl: 'https://t.me/demo_itpark_events/204',
    },
    {
      id: 'demo-events-3',
      moduleId: 'events',
      category: 'Seminar',
      title: 'AI & Data Engineering Career Seminar — Amaliy Master-klass',
      insight: 'Sun’iy intellekt loyihalari va xalqaro IT kompaniyalarga ishga kirish bo‘yicha ochiq seminar-trening.',
      daysRemaining: d12.daysRemaining,
      deadlineFormatted: d12.label,
      dateFormatted: d12.label,
      location: 'Onlayn / Zoom',
      organizer: 'IT Park Tadbirlar',
      channelHandle: 'demo_itpark_events',
      channelTitle: 'IT Park Tadbirlar',
      registrationLink: 'https://t.me/demo_itpark_events/215',
      sourceUrl: 'https://t.me/demo_itpark_events/215',
    },

    // 2. ILMIY & MAQOLA (3 ta)
    {
      id: 'demo-conf-1',
      moduleId: 'conferences',
      title: '“Raqamli Iqtisodiyot va AI” OAK Elektron Jurnaliga Maqolalar Qabuli',
      insight: 'Jurnalning yangi soni uchun iqtisodiyot va axborot texnologiyalari yo‘nalishida bepul ilmiy maqolalar qabul qilinmoqda.',
      daysRemaining: d15.daysRemaining,
      deadlineFormatted: d15.label,
      organizer: 'OAK Ilmiy Jurnallar',
      journalName: 'Raqamli Iqtisodiyot (OAK)',
      publishDate: d15.monthYear,
      submissionType: 'Maqola',
      scope: 'Xalqaro',
      feeType: 'Tekin',
      feeAmount: 'Bepul',
      extractedFromDigest: false,
      channelHandle: 'demo_oak_jurnallar',
      channelTitle: 'OAK Ilmiy Jurnallar',
      registrationLink: 'https://t.me/demo_oak_jurnallar/305',
      sourceUrl: 'https://t.me/demo_oak_jurnallar/305',
    },
    {
      id: 'demo-conf-2',
      moduleId: 'conferences',
      title: 'Central Asia Scientific Symposium — Xalqaro Konferensiya (Tezis Qabuli)',
      insight: 'Muhandislik, pedagogika va ijtimoiy fanlar bo‘yicha xalqaro ilmiy-amaliy anjuman. DOI va elektron sertifikat beriladi.',
      daysRemaining: d9.daysRemaining,
      deadlineFormatted: d9.label,
      organizer: 'Xalqaro Ilmiy Anjumanlar',
      journalName: 'Symposium Proceedings',
      publishDate: d9.monthYear,
      submissionType: 'Tezis',
      scope: 'Xalqaro',
      feeType: 'Pulli',
      feeAmount: '90 000 so‘m',
      extractedFromDigest: true,
      channelHandle: 'demo_ilmiy_anjuman',
      channelTitle: 'Xalqaro Ilmiy Anjumanlar',
      registrationLink: 'https://t.me/demo_ilmiy_anjuman/412',
      sourceUrl: 'https://t.me/demo_ilmiy_anjuman/412',
    },
    {
      id: 'demo-conf-3',
      moduleId: 'conferences',
      title: 'Doktorantlar va Tadqiqotchilar Respublika Konferensiyasi — Avtoreferat & Maqola',
      insight: 'PhD va magistrantlar uchun ilmiy izlanishlar to‘plamiga maqola va avtoreferat materiallari qabul qilinmoqda.',
      daysRemaining: d21.daysRemaining,
      deadlineFormatted: d21.label,
      organizer: 'OAK Ilmiy Jurnallar',
      journalName: 'Ilmiy Izlanishlar To‘plami',
      publishDate: d21.monthYear,
      submissionType: 'Avtoreferat',
      scope: 'Mahalliy',
      feeType: 'Tekin',
      feeAmount: 'Bepul',
      extractedFromDigest: false,
      channelHandle: 'demo_oak_jurnallar',
      channelTitle: 'OAK Ilmiy Jurnallar',
      registrationLink: 'https://t.me/demo_oak_jurnallar/318',
      sourceUrl: 'https://t.me/demo_oak_jurnallar/318',
    },

    // 3. VOLONTYORLIK (3 ta)
    {
      id: 'demo-vol-1',
      moduleId: 'volunteering',
      title: 'Global Youth Summit Tashkent — Koordinator va Volontyorlar Qabuli',
      insight: 'Xalqaro yoshlar sammitini tashkil etishda ko‘ngilli sifatida qatnashing. Xalqaro sertifikat va tavsiyanoma beriladi.',
      daysRemaining: d4.daysRemaining,
      deadlineFormatted: d4.label,
      eventDates: d4.label,
      quotaLimit: '40 nafar',
      requirements: 'Ingliz tili B1+, 17-26 yosh',
      channelHandle: 'demo_youth_volunteers',
      channelTitle: 'Yoshlar Volontyorlik Harakati',
      registrationLink: 'https://t.me/demo_youth_volunteers/502',
      sourceUrl: 'https://t.me/demo_youth_volunteers/502',
    },
    {
      id: 'demo-vol-2',
      moduleId: 'volunteering',
      title: 'Digital Skills Week 2026 — Mentor va Tashkiliy Jamoa Volontyorligi',
      insight: 'IT forum mehmonlarini kutib olish, media va logistika yo‘nalishlarida volontyorlik amaliyoti.',
      daysRemaining: d10.daysRemaining,
      deadlineFormatted: d10.label,
      eventDates: d10.label,
      quotaLimit: '25 nafar',
      requirements: 'Mas’uliyatli talabalar',
      channelHandle: 'demo_youth_volunteers',
      channelTitle: 'Yoshlar Volontyorlik Harakati',
      registrationLink: 'https://t.me/demo_youth_volunteers/510',
      sourceUrl: 'https://t.me/demo_youth_volunteers/510',
    },
    {
      id: 'demo-vol-3',
      moduleId: 'volunteering',
      title: 'EcoCampus Uzbekistan — Ekologik Loyiha Volontyorlari Tanlovi',
      insight: 'Oliygohlar hududida yashil tashabbuslar va talabalar eko-loyihalarini muvofiqlashtirish uchun ko‘ngillilar jamoasi.',
      daysRemaining: d18.daysRemaining,
      deadlineFormatted: d18.label,
      eventDates: d18.label,
      quotaLimit: '60 nafar',
      requirements: 'Ochiq qabul (16-28 yosh)',
      channelHandle: 'demo_youth_volunteers',
      channelTitle: 'Yoshlar Volontyorlik Harakati',
      registrationLink: 'https://t.me/demo_youth_volunteers/521',
      sourceUrl: 'https://t.me/demo_youth_volunteers/521',
    },

    // 4. STIPENDIYA & EXCHANGE (3 ta)
    {
      id: 'demo-sch-1',
      moduleId: 'scholarships',
      programType: 'Stipendiya',
      title: 'DAAD EPOS Master & PhD Scholarship — Germaniyada To‘liq Ta’lim',
      insight: 'Germaniya universitetlarida magistratura va doktorantura bosqichi uchun oylik €992 stipendiya hamda aviabilet xarajatlari.',
      daysRemaining: d24.daysRemaining,
      deadlineFormatted: d24.label,
      country: 'Germaniya',
      stipendAmount: '€992/oy (To‘liq)',
      requirements: 'Bakalavr diplomi, IELTS 6.5+',
      channelHandle: 'demo_grants_uz',
      channelTitle: 'Global Grants & Scholarships',
      registrationLink: 'https://t.me/demo_grants_uz/601',
      sourceUrl: 'https://t.me/demo_grants_uz/601',
    },
    {
      id: 'demo-sch-2',
      moduleId: 'scholarships',
      programType: 'Grant',
      title: 'Chevening UK Government Grant — Buyuk Britaniyada 1 Yillik Magistratura',
      insight: 'Buyuk Britaniyaning yetakchi universitetlarida o‘qish, yashash va borish-kelish xarajatlari 100% qoplanadigan grant dasturi.',
      daysRemaining: d16.daysRemaining,
      deadlineFormatted: d16.label,
      country: 'Buyuk Britaniya',
      stipendAmount: '100% Grant',
      requirements: '2 yil tajriba, yetakchilik',
      channelHandle: 'demo_grants_uz',
      channelTitle: 'Global Grants & Scholarships',
      registrationLink: 'https://t.me/demo_grants_uz/614',
      sourceUrl: 'https://t.me/demo_grants_uz/614',
    },
    {
      id: 'demo-sch-3',
      moduleId: 'scholarships',
      programType: 'Exchange',
      title: 'Erasmus+ Semester Exchange — Polsha va Italiyada 1 Semestr Almashinuv',
      insight: 'Bakalavr va magistratura talabalari uchun Yevropa universitetlarida almashinuv dasturi va oylik €850 stipendiya.',
      daysRemaining: d30.daysRemaining,
      deadlineFormatted: d30.label,
      country: 'Polsha & Italiya',
      stipendAmount: '€850/oy + Yo‘l haqi',
      requirements: 'GPA 3.2+, B2 Ingliz tili',
      channelHandle: 'demo_grants_uz',
      channelTitle: 'Global Grants & Scholarships',
      registrationLink: 'https://t.me/demo_grants_uz/629',
      sourceUrl: 'https://t.me/demo_grants_uz/629',
    },

    // 5. MUSOBAQA & TANLOV (3 ta)
    {
      id: 'demo-comp-1',
      moduleId: 'competitions',
      compType: 'Hackathon',
      category: 'Hackathon',
      title: 'AI & FinTech Open Hackathon — 48 Soatlik Jamoaviy Musobaqa',
      insight: 'Dasturchi, dizayner va mahsulot menejerlari uchun sun’iy intellekt yechimlari bo‘yicha respublika xakatoni. Ariza qabuli ochiq.',
      daysRemaining: d6.daysRemaining,
      deadlineFormatted: d6.label,
      currentStage: 'Respublika bosqichi',
      prizePool: '120 mln so‘m mukofot jamg‘armasi',
      stageOrder: 'Saralash → 48 soatlik Final',
      requiredDocs: 'Jamoaviy ariza va loyiha g‘oyasi',
      channelHandle: 'demo_hackathons_uz',
      channelTitle: 'Uzbekistan Hackathons',
      registrationLink: 'https://t.me/demo_hackathons_uz/701',
      sourceUrl: 'https://t.me/demo_hackathons_uz/701',
    },
    {
      id: 'demo-comp-2',
      moduleId: 'competitions',
      compType: 'Olimpiada',
      category: 'Olimpiada',
      title: 'ICPC Uzbekistan Algorithmic Olympiad — Talabalar Dasturlash Olimpiadasi',
      insight: 'Oliygohlararo algoritmlar va sport dasturlash olimpiadasining navbatdagi saralash bosqichiga ro‘yxatdan o‘tish davom etmoqda.',
      daysRemaining: d14.daysRemaining,
      deadlineFormatted: d14.label,
      currentStage: 'Respublika bosqichi',
      prizePool: 'Xalqaro final yo‘llanmasi va noutbuklar',
      stageOrder: 'OTM saralash → Respublika Final',
      requiredDocs: '3 kishilik jamoa anketasi',
      channelHandle: 'demo_hackathons_uz',
      channelTitle: 'Uzbekistan Hackathons',
      registrationLink: 'https://t.me/demo_hackathons_uz/712',
      sourceUrl: 'https://t.me/demo_hackathons_uz/712',
    },
    {
      id: 'demo-comp-3',
      moduleId: 'competitions',
      compType: 'Tanlov',
      category: 'Tanlov',
      title: 'Talaba Startap va Innovatsion Loyihalar Tanlovi — Grant Bosqichi',
      insight: 'Talabalarning eng yaxshi startap va ijtimoiy biznes g‘oyalarini moliyalashtirish tanloviga arizalar qabuli boshlandi.',
      daysRemaining: d20.daysRemaining,
      deadlineFormatted: d20.label,
      currentStage: 'Universitet bosqichi',
      prizePool: '45 mln so‘mgacha grant',
      stageOrder: 'Universitet bosqichi → Respublika bosqichi',
      requiredDocs: 'Taqdimot (Pitch Deck) va ariza',
      channelHandle: 'demo_student_contests',
      channelTitle: 'Talabalar Tanlovlar Guruhi',
      registrationLink: 'https://t.me/demo_student_contests/803',
      sourceUrl: 'https://t.me/demo_student_contests/803',
    },
  ];

  return { folders, chats, insights };
}

function ensurePermanentDemoSeedInDb() {
  const db = loadAllUsersDb();
  const demo = buildDemoDataset();
  db.demoAccount = {
    isDemo: true,
    phoneNumber: DEMO_PHONE_DISPLAY,
    twoFactorPassword: DEMO_PASSWORD,
    firstName: 'Demo Hisob',
    username: 'acc_asis_demo',
    folders: demo.folders,
    chats: demo.chats,
    insights: demo.insights,
    updatedAt: Date.now(),
  };
  saveAllUsersDb(db);
  return db.demoAccount;
}

function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function cleanPhoneKeyDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function isMeaningfulName(name) {
  const n = String(name || '').trim();
  return Boolean(n && n !== 'Foydalanuvchi' && n !== 'Profil' && n !== 'Anonim');
}

function resolveCanonicalRegistryKey(db, { telegramId = '', phoneNumber = '', userKey = '' }) {
  const tgId = String(telegramId || '').replace(/^tg_/, '').trim();
  if (/^\d+$/.test(tgId)) return tgId;
  if (userKey && /^tg_\d+$/.test(userKey)) return userKey.slice(3);

  const phoneDigits = cleanPhoneKeyDigits(phoneNumber);
  if (phoneDigits.length >= 7) {
    const existingByPhone = Object.entries(db.userRegistry || {}).find(
      ([, r]) => r && cleanPhoneKeyDigits(r.phoneNumber) === phoneDigits
    );
    if (existingByPhone) return existingByPhone[0];
    return `phone_${phoneDigits}`;
  }

  if (userKey) {
    const existingByUserKey = Object.entries(db.userRegistry || {}).find(
      ([, r]) => r && Array.isArray(r.userKeys) && r.userKeys.includes(userKey)
    );
    if (existingByUserKey) return existingByUserKey[0];
    return userKey;
  }
  return '';
}

const adminNotifiedNewUsersSet = new Set();

function upsertUserRegistry(db, patch = {}) {
  if (!db) return null;
  if (!db.userRegistry || typeof db.userRegistry !== 'object') db.userRegistry = {};

  const now = Date.now();
  const rawTgId = String(patch.telegramId || '').replace(/^tg_/, '').trim();
  const tgId = /^\d+$/.test(rawTgId)
    ? rawTgId
    : patch.userKey && /^tg_\d+$/.test(patch.userKey)
    ? patch.userKey.slice(3)
    : '';
  const phone = String(patch.phoneNumber || '').trim();
  const phoneDigits = cleanPhoneKeyDigits(phone);

  let canonKey = resolveCanonicalRegistryKey(db, {
    telegramId: tgId,
    phoneNumber: phone,
    userKey: patch.userKey || '',
  });
  if (!canonKey) return null;

  let prev = db.userRegistry[canonKey] || {};

  // Agar avval phone_... yoki dev_... ostida saqlangan bo'lsa va endi Telegram ID aniq bo'lsa, bitta yozuvga birlashtiramiz
  if (/^\d+$/.test(canonKey)) {
    const aliasesToMerge = [];
    for (const [k, rec] of Object.entries(db.userRegistry)) {
      if (!rec || k === canonKey) continue;
      const matchesPhone = phoneDigits.length >= 7 && cleanPhoneKeyDigits(rec.phoneNumber) === phoneDigits;
      const matchesUserKey = patch.userKey && (k === patch.userKey || (Array.isArray(rec.userKeys) && rec.userKeys.includes(patch.userKey)));
      if (matchesPhone || matchesUserKey) {
        aliasesToMerge.push([k, rec]);
      }
    }
    for (const [aliasKey, aliasRec] of aliasesToMerge) {
      const prevPrefsTs = Number(prev.savedPrefs?.prefsUpdatedAt || 0);
      const aliasPrefsTs = Number(aliasRec.savedPrefs?.prefsUpdatedAt || 0);
      const mergedSavedPrefs = aliasPrefsTs > prevPrefsTs ? aliasRec.savedPrefs : prev.savedPrefs || aliasRec.savedPrefs || null;
      prev = {
        ...aliasRec,
        ...prev,
        firstSeenAt: Math.min(prev.firstSeenAt || now, aliasRec.firstSeenAt || now),
        firstName: isMeaningfulName(prev.firstName) ? prev.firstName : aliasRec.firstName,
        username: prev.username || aliasRec.username || '',
        phoneNumber: prev.phoneNumber || aliasRec.phoneNumber || '',
        hasUsedBot: Boolean(prev.hasUsedBot || aliasRec.hasUsedBot),
        hasUsedMiniApp: Boolean(prev.hasUsedMiniApp || aliasRec.hasUsedMiniApp),
        botStartsCount: Math.max(prev.botStartsCount || 0, aliasRec.botStartsCount || 0),
        appOpensCount: (prev.appOpensCount || 0) + (aliasRec.appOpensCount || 0),
        postClicksCount: (prev.postClicksCount || 0) + (aliasRec.postClicksCount || 0),
        searchesCount: (prev.searchesCount || 0) + (aliasRec.searchesCount || 0),
        moduleClicks: (() => {
          const out = { events: 0, conferences: 0, volunteering: 0, scholarships: 0, competitions: 0 };
          for (const mk of Object.keys(out)) {
            out[mk] = Number(prev.moduleClicks?.[mk] || 0) + Number(aliasRec.moduleClicks?.[mk] || 0);
          }
          return out;
        })(),
        channelClicks: (() => {
          const out = { ...(aliasRec.channelClicks || {}) };
          for (const [ck, cv] of Object.entries(prev.channelClicks || {})) {
            const existing = out[ck];
            out[ck] = existing
              ? { title: cv?.title || existing.title || ck, count: Number(existing.count || 0) + Number(cv?.count || 0), lastAt: Math.max(Number(existing.lastAt || 0), Number(cv?.lastAt || 0)) }
              : cv;
          }
          return out;
        })(),
        recentSearches: Array.from(new Set([...(prev.recentSearches || []), ...(aliasRec.recentSearches || [])])).slice(0, 10),
        totalScans: (prev.totalScans || 0) + (aliasRec.totalScans || 0),
        totalMessagesRead: (prev.totalMessagesRead || 0) + (aliasRec.totalMessagesRead || 0),
        totalInsightsFound: Math.max(prev.totalInsightsFound || 0, aliasRec.totalInsightsFound || 0),
        userKeys: Array.from(new Set([...(prev.userKeys || []), ...(aliasRec.userKeys || [])])),
        adminNotifiedNewUser: Boolean(prev.adminNotifiedNewUser || aliasRec.adminNotifiedNewUser),
        savedPrefs: mergedSavedPrefs,
      };
      delete db.userRegistry[aliasKey];
    }
  }

  const nextUserKeys = Array.from(
    new Set([...(Array.isArray(prev.userKeys) ? prev.userKeys : []), ...(patch.userKey ? [patch.userKey] : [])])
  );
  if (tgId && !nextUserKeys.includes(`tg_${tgId}`)) nextUserKeys.push(`tg_${tgId}`);

  const nextName = isMeaningfulName(patch.firstName)
    ? patch.firstName
    : isMeaningfulName(prev.firstName)
    ? prev.firstName
    : patch.firstName || prev.firstName || 'Foydalanuvchi';

  let nextStatus = prev.authStatus || 'bot_only';
  if (patch.authStatus) {
    if (patch.authStatus === 'connected' || patch.authStatus === 'logged_out' || patch.authStatus === 'session_expired') {
      nextStatus = patch.authStatus;
    } else if (nextStatus !== 'connected') {
      nextStatus = patch.authStatus;
    }
  }

  db.userRegistry[canonKey] = {
    canonicalId: canonKey,
    telegramId: tgId || prev.telegramId || '',
    userKeys: nextUserKeys,
    firstName: nextName,
    username: patch.username || prev.username || '',
    phoneNumber: phone || prev.phoneNumber || '',
    hasUsedBot: Boolean(prev.hasUsedBot || patch.hasUsedBot),
    hasUsedMiniApp: Boolean(prev.hasUsedMiniApp || patch.hasUsedMiniApp),
    authStatus: nextStatus,
    botStartsCount: Number(prev.botStartsCount || 0) + Number(patch.incBotStarts || 0),
    appOpensCount: Number(prev.appOpensCount || 0) + Number(patch.incAppOpens || 0),
    postClicksCount: Number(prev.postClicksCount || 0) + Number(patch.incPostClicks || 0),
    searchesCount: Number(prev.searchesCount || 0) + Number(patch.incSearches || 0),
    moduleClicks: {
      events: Number(prev.moduleClicks?.events || 0),
      conferences: Number(prev.moduleClicks?.conferences || 0),
      volunteering: Number(prev.moduleClicks?.volunteering || 0),
      scholarships: Number(prev.moduleClicks?.scholarships || 0),
      competitions: Number(prev.moduleClicks?.competitions || 0),
    },
    channelClicks: prev.channelClicks && typeof prev.channelClicks === 'object' ? prev.channelClicks : {},
    recentSearches: Array.isArray(prev.recentSearches) ? prev.recentSearches.slice(0, 10) : [],
    channelsCount: patch.channelsCount !== undefined ? Math.max(Number(patch.channelsCount || 0), 0) : Number(prev.channelsCount || 0),
    foldersCount: patch.foldersCount !== undefined ? Math.max(Number(patch.foldersCount || 0), 0) : Number(prev.foldersCount || 0),
    insightsCount: patch.insightsCount !== undefined ? Number(patch.insightsCount || 0) : Number(prev.insightsCount || 0),
    savedRemindersCount: patch.savedRemindersCount !== undefined ? Number(patch.savedRemindersCount || 0) : Number(prev.savedRemindersCount || 0),
    totalScans: Number(prev.totalScans || 0) + Number(patch.incScans || 0),
    totalMessagesRead: Number(prev.totalMessagesRead || 0) + Number(patch.incMessagesRead || 0),
    totalInsightsFound: Number(prev.totalInsightsFound || 0) + Number(patch.incInsightsFound || 0),
    lastScanMs: patch.lastScanMs !== undefined ? Number(patch.lastScanMs || 0) : Number(prev.lastScanMs || 0),
    firstSeenAt: Math.min(prev.firstSeenAt || now, patch.firstSeenAt || now),
    lastSeenAt: Math.max(prev.lastSeenAt || 0, patch.lastSeenAt || now),
    isAdmin: Boolean(prev.isAdmin || tgId === ADMIN_TELEGRAM_ID),
    adminNotifiedNewUser: Boolean(prev.adminNotifiedNewUser || patch.adminNotifiedNewUser),
    savedPrefs: patch.savedPrefs || prev.savedPrefs || null,
  };

  return db.userRegistry[canonKey];
}

function hasExistingUserRecord(db, { telegramId = '', userKey = '', phoneNumber = '' } = {}) {
  if (!db) return false;
  const tgId = String(telegramId || '').replace(/^tg_/, '').trim();
  const canonKey = resolveCanonicalRegistryKey(db, { telegramId: tgId, phoneNumber, userKey });
  if (canonKey && db.userRegistry?.[canonKey]) return true;
  if (tgId && db.botVisitors?.[tgId]) return true;
  if (userKey && db.users?.[userKey]) return true;
  if (tgId && db.users?.[`tg_${tgId}`]) return true;
  return false;
}

async function notifyAdminIfNewUser(db, regEntry, { source = 'Mini App', tgBase = '' } = {}) {
  const canonId = String(regEntry?.canonicalId || '').trim();
  if (!canonId) return false;
  if (regEntry.adminNotifiedNewUser || adminNotifiedNewUsersSet.has(canonId)) return false;
  if (regEntry.isAdmin || String(regEntry.telegramId || '') === ADMIN_TELEGRAM_ID) return false;
  if (canonId.startsWith('anon_') || canonId.includes('demo')) return false;

  const resolvedTgBase = tgBase || (BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : '');
  if (!resolvedTgBase) return false;

  adminNotifiedNewUsersSet.add(canonId);
  regEntry.adminNotifiedNewUser = true;
  if (db?.userRegistry?.[canonId]) {
    db.userRegistry[canonId].adminNotifiedNewUser = true;
  }
  saveAllUsersDb(db);

  const totalUsers = Object.keys(db?.userRegistry || {}).length;
  const cleanUsername = String(regEntry.username || '').replace(/^@/, '').trim();
  const safeName = escapeTgHtml(regEntry.firstName || 'Foydalanuvchi');
  const idDisplay = escapeTgHtml(regEntry.telegramId || canonId);

  const text = [
    `<b>Yangi foydalanuvchi qo‘shildi</b>`,
    ``,
    `• <b>Ism:</b> ${safeName}`,
    `• <b>Username:</b> ${cleanUsername ? `@${escapeTgHtml(cleanUsername)}` : 'Ko‘rsatilmagan'}`,
    `• <b>ID:</b> <code>${idDisplay}</code>`,
    `• <b>Manba:</b> ${escapeTgHtml(source)}`,
    `• <b>Jami foydalanuvchilar:</b> ${totalUsers} kishi`,
  ].join('\n');

  const inlineKeyboard = [[{ text: 'Statistikani ochish (Mini App)', web_app: { url: PUBLIC_MINI_APP_URL } }]];
  if (cleanUsername) {
    inlineKeyboard.push([{ text: 'Foydalanuvchi profili', url: `https://t.me/${cleanUsername}` }]);
  }

  try {
    await tgApiCall(
      resolvedTgBase,
      'sendMessage',
      {
        chat_id: ADMIN_TELEGRAM_ID,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: inlineKeyboard },
      },
      8000
    );
    return true;
  } catch {
    return false;
  }
}

function recordAnalyticsEvent(db, ev = {}) {
  if (!db) return null;
  if (!db.analytics) db.analytics = defaultAnalyticsState();
  if (!db.dailyActivity) db.dailyActivity = {};

  const type = String(ev.type || '').trim();
  if (!type) return null;
  const now = Date.now();
  const regEntry = upsertUserRegistry(db, {
    userKey: ev.userKey || '',
    telegramId: ev.telegramId || '',
    firstName: ev.firstName || '',
    username: ev.username || '',
    hasUsedMiniApp: true,
    incAppOpens: type === 'app_open' ? 1 : 0,
    incPostClicks: type === 'post_click' ? 1 : 0,
    incSearches: type === 'search' ? 1 : 0,
    ...(ev.savedRemindersCount !== undefined ? { savedRemindersCount: Number(ev.savedRemindersCount || 0) } : {}),
    lastSeenAt: now,
  });

  const actorKey = regEntry?.canonicalId || String(ev.userKey || 'anon');
  const tk = todayKey();
  const dayRec = db.dailyActivity[tk] || {
    scans: 0,
    messagesRead: 0,
    insightsFound: 0,
    appOpens: 0,
    postClicks: 0,
    searches: 0,
    activeUserKeys: [],
  };
  if (!Array.isArray(dayRec.activeUserKeys)) dayRec.activeUserKeys = [];
  if (actorKey && !dayRec.activeUserKeys.includes(actorKey)) {
    dayRec.activeUserKeys.push(actorKey);
  }

  const modId = String(ev.moduleId || '').trim();
  const validMod = ['events', 'conferences', 'volunteering', 'scholarships', 'competitions'].includes(modId);

  if (type === 'app_open') {
    db.analytics.totalAppOpens = Number(db.analytics.totalAppOpens || 0) + 1;
    dayRec.appOpens = Number(dayRec.appOpens || 0) + 1;
  } else if (type === 'tab_view' && validMod) {
    db.analytics.moduleEngagement[modId] = Number(db.analytics.moduleEngagement[modId] || 0) + 1;
    if (regEntry) {
      regEntry.moduleClicks[modId] = Number(regEntry.moduleClicks[modId] || 0) + 1;
    }
  } else if (type === 'post_click') {
    db.analytics.totalPostClicks = Number(db.analytics.totalPostClicks || 0) + 1;
    dayRec.postClicks = Number(dayRec.postClicks || 0) + 1;
    if (validMod) {
      db.analytics.moduleEngagement[modId] = Number(db.analytics.moduleEngagement[modId] || 0) + 2;
      if (regEntry) {
        regEntry.moduleClicks[modId] = Number(regEntry.moduleClicks[modId] || 0) + 2;
      }
    }

    const chHandle = String(ev.channelHandle || '').replace(/^@/, '').trim().slice(0, 80);
    const chTitle = String(ev.channelTitle || chHandle || '').trim().slice(0, 120);
    if (chHandle) {
      const prevCh = db.analytics.channelClicks[chHandle] || {
        handle: chHandle,
        title: chTitle || chHandle,
        clicks: 0,
        uniqueUsers: [],
        lastAt: now,
      };
      const uSet = new Set(Array.isArray(prevCh.uniqueUsers) ? prevCh.uniqueUsers : []);
      if (actorKey) uSet.add(actorKey);
      db.analytics.channelClicks[chHandle] = {
        handle: chHandle,
        title: chTitle || prevCh.title || chHandle,
        clicks: Number(prevCh.clicks || 0) + 1,
        uniqueUsers: Array.from(uSet).slice(-500),
        lastAt: now,
      };
      const chKeys = Object.keys(db.analytics.channelClicks);
      if (chKeys.length > 140) {
        chKeys
          .sort((a, b) => Number(db.analytics.channelClicks[b]?.clicks || 0) - Number(db.analytics.channelClicks[a]?.clicks || 0))
          .slice(120)
          .forEach((oldK) => delete db.analytics.channelClicks[oldK]);
      }

      if (regEntry) {
        const prevUserCh = regEntry.channelClicks[chHandle] || { title: chTitle || chHandle, count: 0, lastAt: now };
        regEntry.channelClicks[chHandle] = {
          title: chTitle || prevUserCh.title || chHandle,
          count: Number(prevUserCh.count || 0) + 1,
          lastAt: now,
        };
        const uChKeys = Object.keys(regEntry.channelClicks);
        if (uChKeys.length > 35) {
          uChKeys
            .sort((a, b) => Number(regEntry.channelClicks[b]?.count || 0) - Number(regEntry.channelClicks[a]?.count || 0))
            .slice(30)
            .forEach((oldK) => delete regEntry.channelClicks[oldK]);
        }
      }
    }

    const itemId = String(ev.itemId || '').trim().slice(0, 120);
    const postTitle = String(ev.title || '').trim().slice(0, 140);
    if (itemId && postTitle) {
      const prevPost = db.analytics.postClicks[itemId] || {
        id: itemId,
        title: postTitle,
        channelHandle: chHandle,
        moduleId: validMod ? modId : '',
        clicks: 0,
        lastAt: now,
      };
      db.analytics.postClicks[itemId] = {
        ...prevPost,
        title: postTitle,
        channelHandle: chHandle || prevPost.channelHandle,
        moduleId: (validMod ? modId : prevPost.moduleId) || '',
        clicks: Number(prevPost.clicks || 0) + 1,
        lastAt: now,
      };
      const pKeys = Object.keys(db.analytics.postClicks);
      if (pKeys.length > 80) {
        pKeys
          .sort((a, b) => Number(db.analytics.postClicks[b]?.clicks || 0) - Number(db.analytics.postClicks[a]?.clicks || 0))
          .slice(60)
          .forEach((oldK) => delete db.analytics.postClicks[oldK]);
      }
    }
  } else if (type === 'search') {
    const qClean = String(ev.query || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (qClean.length >= 2) {
      const qKey = qClean.toLowerCase();
      db.analytics.totalSearches = Number(db.analytics.totalSearches || 0) + 1;
      dayRec.searches = Number(dayRec.searches || 0) + 1;
      const prevTerm = db.analytics.searchTerms[qKey] || { term: qClean, count: 0, lastAt: now };
      db.analytics.searchTerms[qKey] = {
        term: prevTerm.term || qClean,
        count: Number(prevTerm.count || 0) + 1,
        lastAt: now,
      };
      const tKeys = Object.keys(db.analytics.searchTerms);
      if (tKeys.length > 100) {
        tKeys
          .sort((a, b) => Number(db.analytics.searchTerms[b]?.count || 0) - Number(db.analytics.searchTerms[a]?.count || 0))
          .slice(80)
          .forEach((oldK) => delete db.analytics.searchTerms[oldK]);
      }
      if (regEntry) {
        regEntry.recentSearches = [qClean, ...(regEntry.recentSearches || []).filter((x) => x.toLowerCase() !== qKey)].slice(0, 10);
      }
    }
  } else if (type === 'reminder_save' && validMod) {
    db.analytics.moduleEngagement[modId] = Number(db.analytics.moduleEngagement[modId] || 0) + 2;
    if (regEntry) {
      regEntry.moduleClicks[modId] = Number(regEntry.moduleClicks[modId] || 0) + 2;
    }
  }

  db.dailyActivity[tk] = dayRec;
  return regEntry;
}

function recordBotVisitor(fromUser) {
  if (!fromUser || !fromUser.id) return { startsCount: 1, isFirstStart: true, isBrandNewUser: false, regEntry: null };
  const db = loadAllUsersDb();
  const id = String(fromUser.id);
  const existedBefore = hasExistingUserRecord(db, { telegramId: id, userKey: `tg_${id}` });
  const prev = db.botVisitors[id] || {};
  const prevCount = Number(prev.startsCount || 0);
  const nextCount = prevCount + 1;
  const fullName = [fromUser.first_name, fromUser.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi';
  db.botVisitors[id] = {
    telegramId: id,
    firstName: fullName,
    username: fromUser.username || prev.username || '',
    firstSeenAt: prev.firstSeenAt || Date.now(),
    lastSeenAt: Date.now(),
    startsCount: nextCount,
  };
  const regEntry = upsertUserRegistry(db, {
    telegramId: id,
    userKey: `tg_${id}`,
    firstName: fullName,
    username: fromUser.username || '',
    hasUsedBot: true,
    authStatus: 'bot_only',
    incBotStarts: 1,
    lastSeenAt: Date.now(),
  });
  saveAllUsersDb(db);
  return {
    ...db.botVisitors[id],
    isFirstStart: prevCount === 0,
    isBrandNewUser: !existedBefore,
    regEntry,
  };
}

function recordScanTelemetry(userKey, messagesRead, insightsFound, elapsedMs) {
  const db = loadAllUsersDb();
  const tk = todayKey();
  const dayRec = db.dailyActivity[tk] || {
    scans: 0,
    messagesRead: 0,
    insightsFound: 0,
    activeUserKeys: [],
  };
  dayRec.scans = (dayRec.scans || 0) + 1;
  dayRec.messagesRead = (dayRec.messagesRead || 0) + messagesRead;
  dayRec.insightsFound = (dayRec.insightsFound || 0) + insightsFound;
  if (userKey && !dayRec.activeUserKeys.includes(userKey)) {
    dayRec.activeUserKeys.push(userKey);
  }
  db.dailyActivity[tk] = dayRec;

  if (!db.allTimeTotals) db.allTimeTotals = { scans: 0, messagesRead: 0, insightsFound: 0 };
  db.allTimeTotals.scans += 1;
  db.allTimeTotals.messagesRead += messagesRead;
  db.allTimeTotals.insightsFound += insightsFound;

  const uRec = userKey ? db.users[userKey] : null;
  if (uRec) {
    uRec.scansCount = (uRec.scansCount || 0) + 1;
    uRec.lastScanElapsedMs = elapsedMs;
    uRec.updatedAt = Date.now();
  }
  upsertUserRegistry(db, {
    userKey,
    telegramId: uRec?.session?.telegramId || '',
    phoneNumber: uRec?.session?.phoneNumber || '',
    firstName: uRec?.session?.firstName || '',
    username: uRec?.session?.username || '',
    hasUsedMiniApp: true,
    authStatus: uRec ? 'connected' : undefined,
    incScans: 1,
    incMessagesRead: messagesRead,
    incInsightsFound: insightsFound,
    insightsCount: insightsFound,
    lastScanMs: elapsedMs,
    lastSeenAt: Date.now(),
  });
  saveAllUsersDb(db);
}

function checkIsAdminRecord(userKey, record) {
  const rawKeyId = String(userKey || '').replace(/^tg_/, '').trim();
  const recTgId = String(record?.session?.telegramId || '').trim();
  return rawKeyId === ADMIN_TELEGRAM_ID || recTgId === ADMIN_TELEGRAM_ID;
}

function loadUserSession(userKey, _clientSecret = '', incomingSessionString = '') {
  const db = loadAllUsersDb();
  if (userKey && db.users[userKey] && db.users[userKey].sessionString) {
    if (!revokedTokensSet.has(db.users[userKey].sessionString)) {
      return db.users[userKey];
    }
  }
  // Agar foydalanuvchi Telegram Mini App ichidan (tg_<id>) kirgan bo'lsa, telegramId bo'yicha ham qidiramiz
  if (userKey && userKey.startsWith('tg_')) {
    const rawTgId = userKey.replace(/^tg_/, '').trim();
    const byTgId = Object.values(db.users).find(
      (u) =>
        u &&
        u.sessionString &&
        !revokedTokensSet.has(u.sessionString) &&
        String(u.session?.telegramId || '') === rawTgId
    );
    if (byTgId) {
      db.users[userKey] = { ...byTgId, userKey };
      saveAllUsersDb(db);
      return db.users[userKey];
    }
  }
  // Agar foydalanuvchi o'z sessionString kalitini yuborgan bo'lsa, bazadan shu sessionString bo'yicha topib userKey'ga bog'laymiz
  if (incomingSessionString && incomingSessionString.length > 20 && !revokedTokensSet.has(incomingSessionString)) {
    const match = Object.values(db.users).find((u) => u && u.sessionString === incomingSessionString);
    if (match) {
      if (userKey) {
        db.users[userKey] = { ...match, userKey };
        saveAllUsersDb(db);
      }
      return match;
    }
  }
  // Lokal kompyuterda (localhost:4000) bitta foydalanuvchi ishlaganda userKey o'zgarsa ham mavjud lokal sessiyani yo'qotmaymiz (Demo bundan mustasno)
  if (!process.env.RENDER) {
    const allLocalUsers = Object.values(db.users).filter(
      (u) => u && u.sessionString && !isDemoTokenOrRecord(u.sessionString, u) && !revokedTokensSet.has(u.sessionString)
    );
    if (allLocalUsers.length >= 1) {
      const single = allLocalUsers[0];
      if (userKey && !db.users[userKey]) {
        db.users[userKey] = { ...single, userKey };
        saveAllUsersDb(db);
      }
      return single;
    }
    for (const legacyFile of [LEGACY_SESSION_FILE, LEGACY_BACKUP_FILE]) {
      if (fs.existsSync(legacyFile)) {
        try {
          const leg = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
          if (leg && leg.sessionString && !revokedTokensSet.has(leg.sessionString)) {
            if (userKey) {
              db.users[userKey] = { ...leg, userKey };
              saveAllUsersDb(db);
            }
            return leg;
          }
        } catch {}
      }
    }
  }
  return null;
}

function saveUserSession(userKey, data) {
  if (!userKey || !data || !data.sessionString) return;
  const db = loadAllUsersDb();
  const prev = db.users[userKey] || {};
  const merged = {
    ...prev,
    ...data,
    createdAt: prev.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  db.users[userKey] = merged;
  if (!isDemoTokenOrRecord(merged.sessionString, merged)) {
    const s = merged.session || {};
    upsertUserRegistry(db, {
      userKey,
      telegramId: s.telegramId || '',
      phoneNumber: s.phoneNumber || '',
      firstName: s.firstName || '',
      username: s.username || '',
      hasUsedMiniApp: true,
      authStatus: 'connected',
      channelsCount: Array.isArray(merged.chats) && merged.chats.length > 0 ? merged.chats.length : s.connectedChannelsCount,
      foldersCount: Array.isArray(merged.folders) ? merged.folders.length : undefined,
      insightsCount: Array.isArray(merged.insights) ? merged.insights.length : undefined,
      savedRemindersCount: Array.isArray(merged.savedReminders) ? merged.savedReminders.length : undefined,
      lastSeenAt: Date.now(),
    });
  }
  saveAllUsersDb(db);
}

const VALID_MODULE_KEYS = ['events', 'conferences', 'volunteering', 'scholarships', 'competitions'];
const VALID_ACTIVE_TABS = new Set(['all', ...VALID_MODULE_KEYS]);
const VALID_HORIZONS = new Set(['all', '1d', '2-3d', '1w', '1m', '3-4m', 'custom']);

function sanitizeUiPrefs(raw, fallback = null) {
  const base = fallback && typeof fallback === 'object' ? fallback : {};
  const src = raw && typeof raw === 'object' ? raw : {};
  const activeTab = VALID_ACTIVE_TABS.has(src.activeTab)
    ? src.activeTab
    : VALID_ACTIVE_TABS.has(base.activeTab)
    ? base.activeTab
    : 'all';
  const horizon = VALID_HORIZONS.has(src.horizon)
    ? src.horizon
    : VALID_HORIZONS.has(base.horizon)
    ? base.horizon
    : 'all';
  const rawDays = Number(src.customDays ?? base.customDays ?? 90);
  const customDays = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, Math.round(rawDays))) : 90;
  const pickStr = (k, def = 'Barchasi') =>
    typeof src[k] === 'string' && src[k].trim()
      ? src[k].trim()
      : typeof base[k] === 'string' && base[k].trim()
      ? base[k].trim()
      : def;
  return {
    activeTab,
    horizon,
    customDays,
    eventCat: pickStr('eventCat'),
    confFee: pickStr('confFee'),
    confScope: pickStr('confScope'),
    confFormat: pickStr('confFormat'),
    schType: pickStr('schType'),
    compStage: pickStr('compStage'),
  };
}

function sanitizeEnabledModules(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of VALID_MODULE_KEYS) {
    out[k] = raw[k] === undefined ? true : Boolean(raw[k]);
  }
  if (!Object.values(out).some(Boolean)) return null;
  return out;
}

function pickNewestSavedPrefs(candidates) {
  let best = null;
  let bestTs = -1;
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const hasFolders = Array.isArray(c.selectedFolderIds) && c.selectedFolderIds.length > 0;
    const mods = sanitizeEnabledModules(c.enabledModules);
    const hasUi = c.uiPrefs && typeof c.uiPrefs === 'object';
    if (!hasFolders && !mods && !hasUi) continue;
    const ts = Number(c.prefsUpdatedAt || 0);
    if (!best || ts > bestTs) {
      bestTs = ts;
      best = {
        selectedFolderIds: hasFolders ? c.selectedFolderIds.map(String).filter(Boolean) : ['all'],
        enabledModules: mods || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
        uiPrefs: sanitizeUiPrefs(c.uiPrefs),
        prefsUpdatedAt: ts,
      };
    }
  }
  return best;
}

function persistUserPreferences(db, { userKey = '', telegramId = '', selectedFolderIds, enabledModules, uiPrefs, prefsUpdatedAt } = {}) {
  if (!db) return null;
  if (!db.users) db.users = {};
  if (!db.userRegistry) db.userRegistry = {};

  const now = Date.now();
  const ts = Number(prefsUpdatedAt || now);
  const directRec = userKey ? db.users[userKey] : null;
  const tgId = String(telegramId || directRec?.session?.telegramId || (String(userKey).startsWith('tg_') ? String(userKey).slice(3) : ''))
    .replace(/^tg_/, '')
    .trim();

  const matchingKeys = new Set();
  if (userKey && db.users[userKey]) matchingKeys.add(userKey);
  if (tgId && db.users[`tg_${tgId}`]) matchingKeys.add(`tg_${tgId}`);
  if (tgId) {
    for (const [uk, rec] of Object.entries(db.users)) {
      if (rec && String(rec.session?.telegramId || '') === tgId) {
        matchingKeys.add(uk);
      }
    }
  }

  const nextFolders =
    Array.isArray(selectedFolderIds) && selectedFolderIds.length > 0
      ? selectedFolderIds.map((x) => String(x)).filter(Boolean)
      : null;
  const nextModules = sanitizeEnabledModules(enabledModules);

  let latestSnapshot = null;
  for (const uk of matchingKeys) {
    const rec = db.users[uk];
    if (!rec) continue;
    const recTs = Number(rec.prefsUpdatedAt || 0);
    if (ts >= recTs) {
      if (nextFolders) rec.selectedFolderIds = nextFolders;
      if (nextModules) rec.enabledModules = nextModules;
      if (uiPrefs && typeof uiPrefs === 'object') {
        rec.uiPrefs = sanitizeUiPrefs(uiPrefs, rec.uiPrefs);
      } else if (!rec.uiPrefs) {
        rec.uiPrefs = sanitizeUiPrefs(null);
      }
      rec.prefsUpdatedAt = ts;
      rec.updatedAt = now;
    }
    latestSnapshot = {
      selectedFolderIds: Array.isArray(rec.selectedFolderIds) && rec.selectedFolderIds.length > 0 ? rec.selectedFolderIds : ['all'],
      enabledModules: sanitizeEnabledModules(rec.enabledModules) || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
      uiPrefs: sanitizeUiPrefs(rec.uiPrefs),
      prefsUpdatedAt: Number(rec.prefsUpdatedAt || ts),
    };
  }

  const canonKey = resolveCanonicalRegistryKey(db, {
    telegramId: tgId,
    phoneNumber: directRec?.session?.phoneNumber || '',
    userKey,
  });
  if (canonKey && db.userRegistry[canonKey]) {
    const regPrev = db.userRegistry[canonKey].savedPrefs;
    const regTs = Number(regPrev?.prefsUpdatedAt || 0);
    if (ts >= regTs) {
      db.userRegistry[canonKey].savedPrefs = {
        selectedFolderIds: nextFolders || regPrev?.selectedFolderIds || latestSnapshot?.selectedFolderIds || ['all'],
        enabledModules: nextModules || sanitizeEnabledModules(regPrev?.enabledModules) || latestSnapshot?.enabledModules || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
        uiPrefs: sanitizeUiPrefs(uiPrefs, regPrev?.uiPrefs || latestSnapshot?.uiPrefs),
        prefsUpdatedAt: ts,
      };
    }
    if (!latestSnapshot) latestSnapshot = db.userRegistry[canonKey].savedPrefs;
  }

  if (!latestSnapshot) {
    latestSnapshot = {
      selectedFolderIds: nextFolders || ['all'],
      enabledModules: nextModules || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
      uiPrefs: sanitizeUiPrefs(uiPrefs),
      prefsUpdatedAt: ts,
    };
  }
  return latestSnapshot;
}

const revokedTokensSet = new Set([
  '1AgAOMTQ5LjE1NC4xNjcuNTABuy0fJV5Rujc3G0jg6T0EkfbhpquW1A+doPKxgy0OkaEvInhLAKnBLsmQiZab8X6MrhCe9X21D9B3/2fLdvAFe0UMfHWRTcDvP0y7ZzTMsYhmmqalRe5p9CdQetfzs9/7DeFBbH791Lce7fg5WcCTr21bu0yfozdOfPCHsNyJFPbukexhIQAmYjkDFkcrHsb/Fsz/eMV/D7xwMPpql0fEJ9sstHZ3VtYe4DSpv7QdcfVJ/Vm7U/kgCbNNxclCXqt7T+2UgIibFRnSXA8j5RCEH1+UEEZNSEB9LE6h63deeHId+L37uzlBtsm+RP/i+U3biWn9RlDvumF91DNZ1X4SwSo=',
]);

function isAuthKeyUnregisteredError(err) {
  const msg = String(err?.errorMessage || err?.message || err || '');
  return (
    msg.includes('AUTH_KEY_UNREGISTERED') ||
    msg.includes('AUTH_KEY_DUPLICATED') ||
    msg.includes('SESSION_REVOKED') ||
    msg.includes('USER_DEACTIVATED')
  );
}

async function purgeDeadSessionToken(deadToken) {
  if (!deadToken || String(deadToken).startsWith(DEMO_SESSION_PREFIX)) return;
  revokedTokensSet.add(deadToken);
  for (const [k, conn] of userClientsMap.entries()) {
    if (conn && conn.sessionString === deadToken) {
      try {
        await conn.client?.disconnect?.();
      } catch {}
      userClientsMap.delete(k);
    }
  }
  const db = loadAllUsersDb();
  let changed = false;
  for (const [uk, rec] of Object.entries(db.users || {})) {
    if (rec && rec.sessionString === deadToken) {
      upsertUserRegistry(db, {
        userKey: uk,
        telegramId: rec.session?.telegramId || '',
        phoneNumber: rec.session?.phoneNumber || '',
        firstName: rec.session?.firstName || '',
        username: rec.session?.username || '',
        hasUsedMiniApp: true,
        authStatus: 'session_expired',
        lastSeenAt: rec.updatedAt || Date.now(),
      });
      delete db.users[uk];
      changed = true;
    }
  }
  if (changed) saveAllUsersDb(db);
  for (const legacyFile of [LEGACY_SESSION_FILE, LEGACY_BACKUP_FILE]) {
    if (fs.existsSync(legacyFile)) {
      try {
        const leg = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
        if (leg && leg.sessionString === deadToken) {
          fs.writeFileSync(legacyFile, '{}', 'utf8');
        }
      } catch {}
    }
  }
}

function clearUserSession(userKey, extra = {}) {
  const { sessionString = '', telegramId = '' } = extra;
  const db = loadAllUsersDb();
  if (isDemoTokenOrRecord(sessionString, userKey ? db.users?.[userKey] : null)) {
    if (userKey && db.users?.[userKey]) {
      delete db.users[userKey];
      saveAllUsersDb(db);
    }
    return;
  }
  const deadTokens = new Set();
  const keysToDelete = new Set();

  if (userKey) keysToDelete.add(userKey);
  if (telegramId) keysToDelete.add(`tg_${telegramId}`);
  if (sessionString) deadTokens.add(sessionString);

  for (const [uk, rec] of Object.entries(db.users || {})) {
    if (!rec) continue;
    const recTgId = String(rec.session?.telegramId || '');
    const isMatch =
      keysToDelete.has(uk) ||
      (telegramId && recTgId === String(telegramId)) ||
      (sessionString && rec.sessionString === sessionString) ||
      !process.env.RENDER;
    if (isMatch) {
      if (rec.sessionString) deadTokens.add(rec.sessionString);
      keysToDelete.add(uk);
    }
  }

  let changed = false;
  for (const uk of keysToDelete) {
    const rec = db.users[uk];
    if (rec) {
      upsertUserRegistry(db, {
        userKey: uk,
        telegramId: rec.session?.telegramId || telegramId || '',
        phoneNumber: rec.session?.phoneNumber || '',
        firstName: rec.session?.firstName || '',
        username: rec.session?.username || '',
        hasUsedMiniApp: true,
        authStatus: 'logged_out',
        lastSeenAt: Date.now(),
      });
      delete db.users[uk];
      changed = true;
    }
  }
  if (changed) saveAllUsersDb(db);

  for (const dt of deadTokens) {
    if (dt) purgeDeadSessionToken(dt);
  }

  if (!process.env.RENDER) {
    for (const legacyFile of [LEGACY_SESSION_FILE, LEGACY_BACKUP_FILE]) {
      if (fs.existsSync(legacyFile)) {
        try {
          fs.writeFileSync(legacyFile, '{}', 'utf8');
        } catch {}
      }
    }
  }
}

// 2. Live-Reload SSE clients
const sseClients = new Set();
const publicDir = path.resolve(process.cwd(), 'public');
if (fs.existsSync(publicDir)) {
  let debounceTimer = null;
  fs.watch(publicDir, { recursive: true }, (_eventType, filename) => {
    if (!filename) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      for (const clientRes of sseClients) {
        try {
          clientRes.write(`data: reload\n\n`);
        } catch {
          sseClients.delete(clientRes);
        }
      }
    }, 80);
  });
}

// 3. Telegram Agent Polling (@accass_agent) — Non-blocking, Timeout-Safe & Smart Short /start
let lastUpdateId = 0;
let lastBotPollAt = 0;
let cachedBannerFileId = '';

async function tgApiCall(tgBase, method, payload = null, timeoutMs = 10000) {
  try {
    const opts = {
      method: payload ? 'POST' : 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (payload) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(payload);
    }
    const res = await fetch(`${tgBase}/${method}`, opts);
    return await res.json();
  } catch (e) {
    return { ok: false, description: e.message };
  }
}

// ============================================================================
// ANIMATSIYALI V0.0.1 TAQDIMOT GIF (Zero-dependency Pure-JS GIF89a) + /cast ENGINE
// ============================================================================
const RELEASE_GIF_PALETTE = [
  0xf4f6fa, // 0: bg (clean soft light)
  0xffffff, // 1: surface
  0xeef2f7, // 2: surface-alt
  0xdbe3ef, // 3: border / soft shadow
  0xc3d0e3, // 4: border-strong
  0x0f172a, // 5: ink-dark
  0x334155, // 6: ink-mid
  0x64748b, // 7: muted
  0x94a3b8, // 8: muted-light
  0x2563eb, // 9: primary blue
  0x1d4ed8, // 10: primary dark
  0xeff6ff, // 11: primary soft
  0xbfdbfe, // 12: primary border
  0x10b981, // 13: emerald
  0xd1fae5, // 14: emerald soft
  0x047857, // 15: emerald text
  0xe11d48, // 16: rose
  0xffe4e6, // 17: rose soft
  0xbe123c, // 18: rose text
  0xf59e0b, // 19: amber
  0xfef3c7, // 20: amber soft
  0xb45309, // 21: amber text
  0x3b82f6, // 22: sky blue
  0xdbeafe, // 23: sky soft
  0x6366f1, // 24: indigo
  0xe0e7ff, // 25: indigo soft
  0x1e293b, // 26: slate 800
  0x0ea5e9, // 27: cyan
  0xf43f5e, // 28: rose bright
  0x059669, // 29: emerald 600
  0x1e40af, // 30: blue 800
  0x000000, // 31: black
];

const GIF_FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 14],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [14, 16, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 1, 14],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ',': [0, 0, 0, 0, 4, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '/': [1, 2, 2, 4, 8, 8, 16],
  '+': [0, 4, 4, 31, 4, 4, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '?': [14, 17, 1, 2, 4, 0, 4],
  "'": [4, 4, 8, 0, 0, 0, 0],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '>': [16, 8, 4, 2, 4, 8, 16],
  '*': [0, 0, 14, 14, 14, 0, 0],
  '&': [12, 18, 20, 8, 21, 18, 13],
  '@': [14, 17, 23, 21, 23, 16, 14],
  '#': [10, 10, 31, 10, 31, 10, 10],
  '%': [24, 25, 2, 4, 8, 19, 3],
};

function createGif89aEncoder(width, height, palette) {
  const chunks = [];
  const header = Buffer.alloc(13 + 32 * 3 + 19);
  header.write('GIF89a', 0, 'ascii');
  header.writeUInt16LE(width, 6);
  header.writeUInt16LE(height, 8);
  header[10] = 0xf4; // Global Color Table flag + 32 colors (size index 4)
  header[11] = 0;
  header[12] = 0;

  let pOff = 13;
  for (let i = 0; i < 32; i++) {
    const rgb = palette[i] || 0;
    header[pOff++] = (rgb >> 16) & 0xff;
    header[pOff++] = (rgb >> 8) & 0xff;
    header[pOff++] = rgb & 0xff;
  }

  // NETSCAPE2.0 infinite loop block
  header[pOff++] = 0x21;
  header[pOff++] = 0xff;
  header[pOff++] = 0x0b;
  header.write('NETSCAPE2.0', pOff, 'ascii');
  pOff += 11;
  header[pOff++] = 0x03;
  header[pOff++] = 0x01;
  header.writeUInt16LE(0, pOff);
  pOff += 2;
  header[pOff++] = 0x00;
  chunks.push(header);

  const lzwTable = new Int32Array(4096 * 32);
  const subBuf = Buffer.allocUnsafe(256);

  const addFrame = (px, delayCs = 16) => {
    const gce = Buffer.alloc(19);
    gce[0] = 0x21;
    gce[1] = 0xf9;
    gce[2] = 0x04;
    gce[3] = 0x04; // disposal 1
    gce.writeUInt16LE(delayCs, 4);
    gce[6] = 0x00;
    gce[7] = 0x00;
    // Image Descriptor
    gce[8] = 0x2c;
    gce.writeUInt16LE(0, 9);
    gce.writeUInt16LE(0, 11);
    gce.writeUInt16LE(width, 13);
    gce.writeUInt16LE(height, 15);
    gce[17] = 0x00;
    gce[18] = 0x05; // LZW minimum code size = 5
    chunks.push(gce);

    const minBits = 5;
    const clearCode = 32;
    const eoiCode = 33;
    let codeSize = minBits + 1;
    let nextCode = eoiCode + 1;
    lzwTable.fill(-1);

    let subLen = 0;
    let curByte = 0;
    let curBits = 0;

    const pushByte = (b) => {
      subBuf[++subLen] = b;
      if (subLen === 255) {
        subBuf[0] = 255;
        chunks.push(Buffer.from(subBuf));
        subLen = 0;
      }
    };

    const writeBits = (code, bits) => {
      curByte |= code << curBits;
      curBits += bits;
      while (curBits >= 8) {
        pushByte(curByte & 0xff);
        curByte >>= 8;
        curBits -= 8;
      }
    };

    writeBits(clearCode, codeSize);
    let prefix = px[0] & 31;

    for (let i = 1; i < px.length; i++) {
      const c = px[i] & 31;
      const key = (prefix << 5) | c;
      const existing = lzwTable[key];
      if (existing !== -1) {
        prefix = existing;
      } else {
        writeBits(prefix, codeSize);
        if (nextCode < 4096) {
          lzwTable[key] = nextCode++;
          if (nextCode > 1 << codeSize && codeSize < 12) {
            codeSize++;
          }
        } else {
          writeBits(clearCode, codeSize);
          lzwTable.fill(-1);
          codeSize = minBits + 1;
          nextCode = eoiCode + 1;
        }
        prefix = c;
      }
    }

    writeBits(prefix, codeSize);
    writeBits(eoiCode, codeSize);
    if (curBits > 0) pushByte(curByte & 0xff);

    if (subLen > 0) {
      subBuf[0] = subLen;
      chunks.push(Buffer.from(subBuf.subarray(0, subLen + 1)));
    }
    chunks.push(Buffer.from([0x00]));
  };

  const finish = () => {
    chunks.push(Buffer.from([0x3b]));
    return Buffer.concat(chunks);
  };

  return { addFrame, finish };
}

let cachedReleaseGifBuffer = null;
let cachedReleaseGifFileId = '';
const pendingCastMap = new Map();

function getReleaseV001GifBuffer() {
  if (cachedReleaseGifBuffer) return cachedReleaseGifBuffer;

  const W = 1280;
  const H = 720;
  const px = new Uint8Array(W * H);
  const enc = createGif89aEncoder(W, H, RELEASE_GIF_PALETTE);

  const clear = (bg = 0) => px.fill(bg);

  const fillRect = (x, y, w, h, col) => {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(W, Math.round(x + w));
    const y1 = Math.min(H, Math.round(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    for (let ry = y0; ry < y1; ry++) {
      px.fill(col, ry * W + x0, ry * W + x1);
    }
  };

  const drawCircle = (cx, cy, r, fillCol, strokeCol = -1, strokeW = 2) => {
    const icx = Math.round(cx);
    const icy = Math.round(cy);
    const ir = Math.max(1, Math.round(r));
    const r2 = ir * ir;
    const innerR = Math.max(0, ir - strokeW);
    const innerR2 = innerR * innerR;
    const yMin = Math.max(0, icy - ir);
    const yMax = Math.min(H - 1, icy + ir);
    const xMin = Math.max(0, icx - ir);
    const xMax = Math.min(W - 1, icx + ir);
    for (let py = yMin; py <= yMax; py++) {
      const dy = py - icy;
      const dy2 = dy * dy;
      const rowOff = py * W;
      for (let pxPos = xMin; pxPos <= xMax; pxPos++) {
        const dx = pxPos - icx;
        const d2 = dx * dx + dy2;
        if (d2 <= r2) {
          if (strokeCol >= 0 && d2 >= innerR2) px[rowOff + pxPos] = strokeCol;
          else if (fillCol >= 0) px[rowOff + pxPos] = fillCol;
        }
      }
    }
  };

  const drawRoundedRect = (x, y, w, h, radius, fillCol, borderCol = -1, borderW = 2) => {
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    const rw = Math.round(w);
    const rh = Math.round(h);
    if (rw < 4 || rh < 4) return;
    const r = Math.max(0, Math.min(Math.round(radius), Math.floor(rw / 2), Math.floor(rh / 2)));
    const bw = borderCol >= 0 ? Math.max(1, Math.round(borderW)) : 0;
    const rOut2 = r * r;
    const rIn = Math.max(0, r - bw);
    const rIn2 = rIn * rIn;

    const yStart = Math.max(0, y0);
    const yEnd = Math.min(H - 1, y0 + rh - 1);
    const xStart = Math.max(0, x0);
    const xEnd = Math.min(W - 1, x0 + rw - 1);

    for (let py = yStart; py <= yEnd; py++) {
      const ly = py - y0;
      const rowOff = py * W;
      const inTopStrip = ly < r;
      const inBotStrip = ly >= rh - r;

      if (!inTopStrip && !inBotStrip) {
        if (bw > 0) {
          const isBandTopBot = ly < bw || ly >= rh - bw;
          if (isBandTopBot) {
            px.fill(borderCol, rowOff + xStart, rowOff + xEnd + 1);
          } else {
            const leftEnd = Math.min(xEnd + 1, x0 + bw);
            const rightStart = Math.max(xStart, x0 + rw - bw);
            if (xStart < leftEnd) px.fill(borderCol, rowOff + xStart, rowOff + leftEnd);
            if (fillCol >= 0 && leftEnd < rightStart) px.fill(fillCol, rowOff + leftEnd, rowOff + rightStart);
            if (rightStart <= xEnd) px.fill(borderCol, rowOff + rightStart, rowOff + xEnd + 1);
          }
        } else if (fillCol >= 0) {
          px.fill(fillCol, rowOff + xStart, rowOff + xEnd + 1);
        }
        continue;
      }

      const cyCorner = inTopStrip ? r : rh - r - 1;
      const dy = ly - cyCorner;
      const dy2 = dy * dy;

      for (let pxPos = xStart; pxPos <= xEnd; pxPos++) {
        const lx = pxPos - x0;
        let dx = 0;
        if (lx < r) dx = r - lx;
        else if (lx >= rw - r) dx = lx - (rw - r - 1);

        const d2 = dx * dx + dy2;
        if (dx > 0 && d2 > rOut2) continue;

        if (bw > 0) {
          const isBorder =
            (dx === 0 && (ly < bw || ly >= rh - bw)) ||
            (dx > 0 && d2 >= rIn2) ||
            lx < bw ||
            lx >= rw - bw;
          if (isBorder) {
            px[rowOff + pxPos] = borderCol;
          } else if (fillCol >= 0) {
            px[rowOff + pxPos] = fillCol;
          }
        } else if (fillCol >= 0) {
          px[rowOff + pxPos] = fillCol;
        }
      }
    }
  };

  const drawShadowCard = (x, y, w, h, radius, fillCol, borderCol = 3, borderW = 2) => {
    drawRoundedRect(x, y + 4, w, h, radius, 3, -1, 0);
    drawRoundedRect(x, y, w, h, radius, fillCol, borderCol, borderW);
  };

  const drawLine = (x0, y0, x1, y1, col, thickness = 3) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    const half = Math.floor(thickness / 2);
    for (let i = 0; i <= steps; i++) {
      const pxPos = Math.round(x0 + ((x1 - x0) * i) / steps);
      const pyPos = Math.round(y0 + ((y1 - y0) * i) / steps);
      fillRect(pxPos - half, pyPos - half, thickness, thickness, col);
    }
  };

  const drawSearchIcon = (cx, cy, r, col) => {
    drawCircle(cx, cy, r, -1, col, 3);
    drawLine(cx + Math.round(r * 0.65), cy + Math.round(r * 0.65), cx + r + 7, cy + r + 7, col, 3);
  };

  const drawCheckIcon = (cx, cy, size, col) => {
    drawLine(cx - size, cy, cx - Math.round(size * 0.25), cy + Math.round(size * 0.75), col, 3);
    drawLine(cx - Math.round(size * 0.25), cy + Math.round(size * 0.75), cx + size, cy - Math.round(size * 0.75), col, 3);
  };

  const drawText = (str, x, y, col, scale = 2, bold = false) => {
    const clean = String(str || '')
      .toUpperCase()
      .replace(/[‘’`ʻʼ]/g, "'")
      .replace(/[•·]/g, '*');
    const step = 6 * scale + (bold ? 1 : 0);
    const dotW = scale + (bold ? 1 : 0);
    let cx = Math.round(x);
    const cy = Math.round(y);
    for (let i = 0; i < clean.length; i++) {
      const glyph = GIF_FONT_5X7[clean[i]] || GIF_FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row];
        if (!bits) continue;
        for (let colBit = 0; colBit < 5; colBit++) {
          if ((bits >> (4 - colBit)) & 1) {
            fillRect(cx + colBit * scale, cy + row * scale, dotW, scale, col);
          }
        }
      }
      cx += step;
    }
  };

  const textWidth = (str, scale = 2, bold = false) => {
    const len = String(str || '').length;
    if (len === 0) return 0;
    const step = 6 * scale + (bold ? 1 : 0);
    const trail = scale + (bold ? 1 : 0);
    return len * step - trail;
  };

  const drawCentered = (str, cx, y, col, scale = 2, bold = false) => {
    drawText(str, cx - textWidth(str, scale, bold) / 2, y, col, scale, bold);
  };

  const drawBrandHeader = (badgeCount = 0, stepProgress = 1) => {
    fillRect(0, 0, W, 86, 1);
    fillRect(0, 86, W, 2, 3);
    drawRoundedRect(36, 17, 52, 52, 14, 9, -1, 0);
    drawCentered('A', 62, 33, 1, 3, true);
    drawText('ACC.ASIS', 104, 33, 5, 3, true);
    drawRoundedRect(264, 27, 94, 32, 10, 11, 12, 2);
    drawCentered('V0.0.1', 311, 36, 9, 2, true);

    drawRoundedRect(792, 22, 144, 42, 12, 2, 3, 2);
    drawCentered('KALENDAR', 864, 36, 5, 2, true);

    drawRoundedRect(950, 22, 160, 42, 12, badgeCount > 0 ? 11 : 2, badgeCount > 0 ? 9 : 3, 2);
    drawCentered(`ESLATMA ${badgeCount}`, 1030, 36, badgeCount > 0 ? 9 : 5, 2, true);

    drawRoundedRect(1124, 22, 120, 42, 12, 2, 3, 2);
    drawCentered('PROFIL', 1184, 36, 5, 2, true);

    fillRect(0, 84, Math.round(W * stepProgress), 4, 9);
  };

  // SCENE 1 (7 frames): HD Hero Reveal — "acc.asis v0.0.1 • Akkaunt ulash shart emas"
  for (let f = 0; f < 7; f++) {
    clear(0);
    drawShadowCard(48, 36, W - 96, H - 72, 24, 1, 3, 2);
    fillRect(48, 36, W - 96, 10, 9);

    drawRoundedRect(468, 76, 344, 44, 14, 11, 12, 2);
    drawCentered('ACC.ASIS * V0.0.1', W / 2, 91, 9, 2, true);

    drawCentered('BARCHA IMKONIYATLAR', W / 2, 152, 5, 5, true);
    drawCentered('BITTA OCHIQ OQIMDA', W / 2, 206, 9, 5, true);

    const barW = Math.min(620, Math.round(((f + 1) / 4) * 620));
    fillRect(W / 2 - barW / 2, 262, barW, 6, 9);

    if (f >= 1) {
      const alt = f >= 2 && f % 2 === 0;
      const badgeBg = alt ? 13 : 14;
      const txtCol = alt ? 1 : 15;
      drawRoundedRect(240, 298, 800, 66, 18, badgeBg, 13, 3);
      drawCircle(292, 331, 18, alt ? 1 : 13, -1, 0);
      drawCheckIcon(292, 331, 9, alt ? 13 : 1);
      drawCentered('ENDI AKKAUNT ULASH SHART EMAS!', W / 2 + 16, 321, txtCol, 3, true);
    }

    const pills = [
      { label: "5 YO'NALISH", sub: 'TADBIR * GRANT * TANLOV', bg: 11, bd: 12, col: 9 },
      { label: 'AQLLI QIDIRUV', sub: 'HACKATHON * SANA * MAVZU', bg: 25, bd: 24, col: 24 },
      { label: 'KALENDAR & BOT', sub: 'MUDDATDAN OLDIN ESLATMA', bg: 14, bd: 13, col: 15 },
    ];
    for (let i = 0; i < pills.length; i++) {
      if (f < i + 2) continue;
      const px0 = 88 + i * 376;
      const py0 = f === i + 2 ? 434 : 416;
      const p = pills[i];
      drawShadowCard(px0, py0, 352, 168, 20, 1, 3, 2);
      drawRoundedRect(px0 + 24, py0 + 26, 304, 54, 14, p.bg, p.bd, 2);
      drawCentered(p.label, px0 + 176, py0 + 43, p.col, 3, true);
      drawCentered(p.sub, px0 + 176, py0 + 112, 6, 2, false);
    }

    enc.addFrame(px, f === 6 ? 58 : 16);
  }

  // SCENE 2 (9 frames): HD Live App UI — Search + Quick Chips + Feed Cards
  const searchQuery = 'HACKATHON';
  for (let f = 0; f < 9; f++) {
    clear(0);
    drawBrandHeader(0, (f + 1) / 9);

    // Search + Filter Panel
    drawShadowCard(36, 106, 1208, 134, 20, 1, 3, 2);
    drawRoundedRect(56, 124, 736, 50, 14, 2, 3, 2);
    drawSearchIcon(84, 149, 10, 7);
    const typedLen = Math.min(searchQuery.length, f + 1);
    const typedStr = searchQuery.slice(0, typedLen);
    drawText(typedStr, 114, 139, 5, 3, true);
    if (f % 2 === 0) {
      fillRect(114 + textWidth(typedStr, 3, true) + 6, 136, 3, 26, 9);
    }

    drawRoundedRect(808, 124, 210, 50, 14, 2, 3, 2);
    drawCentered('BARCHA VAQT', 913, 142, 6, 2, true);
    drawRoundedRect(1032, 124, 192, 50, 14, 9, -1, 0);
    drawCentered('YANGILASH', 1128, 142, 1, 2, true);

    const tabs = ['BARCHASI', 'HACKATHON', 'IDEATHON', 'ILMIY', 'GRANT', 'MUSOBAQA'];
    let tx = 56;
    for (let ti = 0; ti < tabs.length; ti++) {
      const tw = textWidth(tabs[ti], 2, true) + 34;
      const active = (f >= 5 && ti === 1) || (f < 5 && ti === 0);
      drawRoundedRect(tx, 188, tw, 36, 10, active ? 9 : 2, active ? 9 : 3, 2);
      drawCentered(tabs[ti], tx + tw / 2, 199, active ? 1 : 6, 2, true);
      tx += tw + 14;
    }

    const cards = [
      {
        badge: 'HACKATHON',
        badgeBg: 11,
        badgeBd: 12,
        badgeCol: 9,
        title: 'AI & FINTECH OPEN HACKATHON 2026',
        chips: [
          { txt: 'DEADLINE: 25-NOY', bg: 17, bd: 16, col: 18 },
          { txt: "O'TADIGAN KUN: 18-DEK", bg: 11, bd: 12, col: 9 },
        ],
        days: '12 KUN',
        dayCol: 19,
      },
      {
        badge: 'MAQOLA',
        badgeBg: 14,
        badgeBd: 13,
        badgeCol: 15,
        title: 'RESPUBLIKA ILMIY KONFERENSIYASI',
        chips: [
          { txt: 'DEADLINE: 30-NOY', bg: 17, bd: 16, col: 18 },
          { txt: 'TEKIN * OAK', bg: 14, bd: 13, col: 15 },
        ],
        days: '17 KUN',
        dayCol: 7,
      },
      {
        badge: 'GRANT',
        badgeBg: 25,
        badgeBd: 24,
        badgeCol: 24,
        title: 'ERASMUS+ XALQARO STIPENDIYA',
        chips: [
          { txt: 'DEADLINE: 10-DEK', bg: 17, bd: 16, col: 18 },
          { txt: "TO'LIQ QOPLANADI", bg: 14, bd: 13, col: 15 },
        ],
        days: '27 KUN',
        dayCol: 7,
      },
    ];

    for (let ci = 0; ci < cards.length; ci++) {
      if (f < ci * 2) continue;
      const card = cards[ci];
      const slideShift = f === ci * 2 ? 18 : 0;
      const cy = 260 + ci * 148 + slideShift;
      drawShadowCard(36, cy, 1208, 130, 18, 1, 3, 2);
      drawRoundedRect(58, cy + 22, 160, 40, 12, card.badgeBg, card.badgeBd, 2);
      drawCentered(card.badge, 138, cy + 35, card.badgeCol, 2, true);

      drawText(card.title, 238, cy + 24, 5, 3, true);

      let cx = 238;
      for (const ch of card.chips) {
        const cw = textWidth(ch.txt, 2, false) + 32;
        drawRoundedRect(cx, cy + 72, cw, 36, 10, ch.bg, ch.bd, 2);
        drawCentered(ch.txt, cx + cw / 2, cy + 83, ch.col, 2, false);
        cx += cw + 14;
      }

      drawText(card.days, 962, cy + 58, card.dayCol, 2, true);
      drawRoundedRect(1064, cy + 38, 156, 54, 14, 2, 3, 2);
      drawCentered('ESLATMA', 1142, cy + 58, 5, 2, true);
    }

    enc.addFrame(px, f === 8 ? 50 : 17);
  }

  // SCENE 3 (6 frames): Reminder Saved + Personal Features + Murojaat + CTA Banner
  for (let f = 0; f < 6; f++) {
    clear(0);
    const saved = f >= 2;
    drawBrandHeader(saved ? 1 : 0, 1);

    drawShadowCard(36, 108, 1208, 148, 22, 1, saved ? 9 : 3, saved ? 3 : 2);
    drawRoundedRect(58, 132, 160, 40, 12, 11, 12, 2);
    drawCentered('HACKATHON', 138, 145, 9, 2, true);
    drawText('AI & FINTECH OPEN HACKATHON 2026', 238, 134, 5, 3, true);

    const w1 = textWidth('DEADLINE: 25-NOY', 2, false) + 32;
    drawRoundedRect(238, 188, w1, 38, 10, 17, 16, 2);
    drawCentered('DEADLINE: 25-NOY', 238 + w1 / 2, 200, 18, 2, false);

    const w2 = textWidth("O'TADIGAN KUN: 18-DEK", 2, false) + 32;
    drawRoundedRect(238 + w1 + 14, 188, w2, 38, 10, 11, 12, 2);
    drawCentered("O'TADIGAN KUN: 18-DEK", 238 + w1 + 14 + w2 / 2, 200, 9, 2, false);

    if (f === 1) {
      drawRoundedRect(1018, 142, 212, 80, 20, -1, 19, 4);
    }
    drawRoundedRect(1028, 152, 192, 60, 16, saved ? 9 : 2, saved ? 9 : 3, 2);
    if (saved) {
      drawCheckIcon(1056, 182, 8, 1);
      drawText('SAQLANDI', 1080, 175, 1, 2, true);
    } else {
      drawCentered('ESLATMA', 1124, 175, 5, 2, true);
    }

    const feats = [
      { title: 'SHAXSIY PROFIL', sub: "PAPKA & BO'LIM TANLASH", col: 9, bg: 11, bd: 12 },
      { title: 'KANAL TAVSIYA', sub: "YANGI MANBA QO'SHISH", col: 15, bg: 14, bd: 13 },
      { title: 'MUALLIFGA ALOQA', sub: 'PROFIL -> ALOQA * /CONTACT', col: 21, bg: 20, bd: 19 },
    ];
    for (let i = 0; i < feats.length; i++) {
      if (f < i + 1) continue;
      const fx = 36 + i * 411;
      const fy = 278;
      const ft = feats[i];
      drawShadowCard(fx, fy, 386, 172, 20, 1, 3, 2);
      drawRoundedRect(fx + 24, fy + 26, 338, 56, 14, ft.bg, ft.bd, 2);
      drawCentered(ft.title, fx + 193, fy + 44, ft.col, 3, true);
      drawCentered(ft.sub, fx + 193, fy + 114, 6, 2, false);
    }

    const bannerY = f < 2 ? 500 : 474;
    drawRoundedRect(36, bannerY, 1208, 206, 24, 9, 10, 3);
    drawCentered('ACC.ASIS V0.0.1 * LOGINSIZ * SHAXSIY FILTRLAR', W / 2, bannerY + 30, 1, 3, true);
    drawCentered('HOZIROQ MINI APPNI OCHIB SINAB KORING', W / 2, bannerY + 80, 23, 2, true);
    drawRoundedRect(460, bannerY + 124, 360, 56, 16, 1, -1, 0);
    drawCentered('MINI APPNI OCHISH', W / 2, bannerY + 145, 9, 2, true);

    enc.addFrame(px, f === 5 ? 85 : 20);
  }

  cachedReleaseGifBuffer = enc.finish();
  return cachedReleaseGifBuffer;
}

function buildReleaseV001Caption() {
  return [
    `<b>acc.asis v0.0.1 — Yangi Ochiq Talqin!</b>`,
    ``,
    `• <b>Akkaunt ulash shart emas:</b> Endi telefon raqam, SMS kod va 2FA parolsiz darhol foydalanasiz.`,
    `• <b>Aniq Deadline va O‘tadigan kun:</b> Qabul muddati hamda tadbir sanasi alohida ko‘rsatiladi.`,
    `• <b>Aqlli Qidiruv va Filtr:</b> Mavzu, muddat, bepul/onlayn shartlari va sana bo‘yicha tezkor saralash.`,
    `• <b>Shaxsiy Profil va Kalendar:</b> Kerakli papka/yo‘nalishlar har kimda o‘zi uchun saqlanadi, eslatmalar botga keladi.`,
    `• <b>Tavsiya va Murojaat:</b> Foydali kanallarni <b>Tavsiya</b>dan taklif qiling; taklif, savol yoki xatolik bo‘lsa, <b>Profil -&gt; Aloqa</b> yoki /contact orqali to‘g‘ridan-to‘g‘ri muallifga yozing.`,
    ``,
    `Pastdagi tugma orqali Mini Appni ochib sinab ko‘ring.`,
  ].join('\n');
}

function collectAllBroadcastChatIds(db) {
  const ids = new Set();
  const addIfNumeric = (val) => {
    const clean = String(val || '').replace(/^tg_/, '').trim();
    if (/^\d{5,15}$/.test(clean)) ids.add(clean);
  };
  for (const id of Object.keys(db?.botVisitors || {})) addIfNumeric(id);
  for (const [k, reg] of Object.entries(db?.userRegistry || {})) {
    addIfNumeric(k);
    addIfNumeric(reg?.telegramId);
  }
  for (const [k, u] of Object.entries(db?.users || {})) {
    addIfNumeric(k);
    addIfNumeric(u?.session?.telegramId);
  }
  for (const [k, th] of Object.entries(db?.contactThreads || {})) {
    addIfNumeric(k);
    addIfNumeric(th?.userTelegramId);
  }
  for (const s of db?.suggestions || []) {
    addIfNumeric(s?.telegramId);
  }
  return Array.from(ids);
}

async function sendCastPayloadToChat(tgBase, chatId, payload, extraReplyMarkup = null) {
  const replyMarkup = extraReplyMarkup || {
    inline_keyboard: [[{ text: 'acc.asis Mini Appni Ochish', web_app: { url: PUBLIC_MINI_APP_URL } }]],
  };

  const invokeWithRetry = async (fn) => {
    let res = await fn();
    const retryAfter = Number(res?.parameters?.retry_after || 0);
    if (!res?.ok && res?.error_code === 429 && retryAfter > 0 && retryAfter <= 10) {
      await new Promise((r) => setTimeout(r, (retryAfter + 0.5) * 1000));
      res = await fn();
    }
    return res;
  };

  if (payload.kind === 'v001_animation') {
    if (cachedReleaseGifFileId) {
      const fastRes = await invokeWithRetry(() =>
        tgApiCall(
          tgBase,
          'sendAnimation',
          {
            chat_id: chatId,
            animation: cachedReleaseGifFileId,
            caption: payload.text,
            parse_mode: 'HTML',
            reply_markup: replyMarkup,
          },
          12000
        )
      );
      if (fastRes?.ok) return fastRes;
      if (/file|wrong/i.test(String(fastRes?.description || ''))) cachedReleaseGifFileId = '';
      else return fastRes;
    }

    const gifBuf = getReleaseV001GifBuffer();
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('width', '1280');
    form.append('height', '720');
    form.append('caption', payload.text);
    form.append('parse_mode', 'HTML');
    form.append('reply_markup', JSON.stringify(replyMarkup));
    form.append('animation', new Blob([gifBuf], { type: 'image/gif' }), 'acc-asis-v0.0.1-hd.gif');
    const uploadRes = await invokeWithRetry(async () => {
      try {
        const r = await fetch(`${tgBase}/sendAnimation`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(25000),
        });
        return await r.json();
      } catch (e) {
        return { ok: false, description: e.message };
      }
    });
    if (uploadRes?.ok) {
      const animId = uploadRes.result?.animation?.file_id || uploadRes.result?.document?.file_id || '';
      if (animId) cachedReleaseGifFileId = animId;
    }
    return uploadRes;
  }

  if (payload.kind === 'animation') {
    return invokeWithRetry(() =>
      tgApiCall(tgBase, 'sendAnimation', {
        chat_id: chatId,
        animation: payload.fileId,
        ...(payload.text ? { caption: payload.text, parse_mode: 'HTML' } : {}),
        reply_markup: replyMarkup,
      })
    );
  }
  if (payload.kind === 'photo') {
    return invokeWithRetry(() =>
      tgApiCall(tgBase, 'sendPhoto', {
        chat_id: chatId,
        photo: payload.fileId,
        ...(payload.text ? { caption: payload.text, parse_mode: 'HTML' } : {}),
        reply_markup: replyMarkup,
      })
    );
  }
  if (payload.kind === 'video') {
    return invokeWithRetry(() =>
      tgApiCall(tgBase, 'sendVideo', {
        chat_id: chatId,
        video: payload.fileId,
        ...(payload.text ? { caption: payload.text, parse_mode: 'HTML' } : {}),
        reply_markup: replyMarkup,
      })
    );
  }

  return invokeWithRetry(() =>
    tgApiCall(tgBase, 'sendMessage', {
      chat_id: chatId,
      text: payload.text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: replyMarkup,
    })
  );
}

async function executeBroadcastCast(tgBase, adminChatId, payload) {
  const db = loadAllUsersDb();
  const recipients = collectAllBroadcastChatIds(db);
  let sent = 0;
  let failed = 0;

  for (const targetId of recipients) {
    const res = await sendCastPayloadToChat(tgBase, targetId, payload);
    if (res?.ok) sent++;
    else failed++;
    await new Promise((r) => setTimeout(r, 65));
  }

  await tgApiCall(tgBase, 'sendMessage', {
    chat_id: adminChatId,
    text: [
      `<b>Broadcast (/cast) yakunlandi</b>`,
      `• Jami foydalanuvchilar: <b>${recipients.length} kishi</b>`,
      `• Yetkazildi: <b>${sent} ta</b>`,
      ...(failed > 0 ? [`• Yetkazilmadi (bot bloklangan/yopiq): <b>${failed} ta</b>`] : []),
    ].join('\n'),
    parse_mode: 'HTML',
  });
}

async function sendFullWelcomeWithPhoto(tgBase, chatId, safeName, replyMarkup, isAdmin = false) {
  const fullWelcomeHtml = [
    `<b>acc.asis — Telegram Insight Agent</b>`,
    ``,
    `Salom, <b>${safeName}</b>. Agent foydali kanallarni tahlil qilib, 5 ta yo‘nalishda faqat <b>londa insightlarni</b> ajratib beradi:`,
    `• <b>Tadbirlar va Musobaqalar</b> (Zakovat, Debate, Forum)`,
    `• <b>Ilmiy Anjuman va Maqolalar</b> (Jurnal, Tezis, Oylik ro‘yxat)`,
    `• <b>Volontyorlik, Stipendiyalar va Tanlovlar</b>`,
    ...(isAdmin ? [``, `<b>Xavfsizlik:</b> SMS kod va 2FA parolingiz hech kimga ko‘rinmaydi.`] : []),
  ].join('\n');

  let sentPhotoOk = false;

  // 1. Eng tez usul: keshdagi Telegram file_id yoki Vercel CDN URL orqali yuborish (<80ms)
  const fastPhotoRef = cachedBannerFileId || `${PUBLIC_MINI_APP_URL}/bot-banner.jpg`;
  const fastRes = await tgApiCall(
    tgBase,
    'sendPhoto',
    {
      chat_id: chatId,
      photo: fastPhotoRef,
      caption: fullWelcomeHtml,
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    },
    8000
  );
  if (fastRes?.ok) {
    sentPhotoOk = true;
    const photos = fastRes.result?.photo;
    if (Array.isArray(photos) && photos.length > 0) {
      cachedBannerFileId = photos[photos.length - 1].file_id || cachedBannerFileId;
    }
  }

  // 2. Agar CDN rasm hali keshda bo'lmasa, lokal diskdan yuboramiz (8s timeout bilan)
  if (!sentPhotoOk && fs.existsSync(bannerDest)) {
    try {
      const form = new FormData();
      form.append('chat_id', String(chatId));
      form.append('caption', fullWelcomeHtml);
      form.append('parse_mode', 'HTML');
      form.append('reply_markup', JSON.stringify(replyMarkup));
      const imgBuffer = fs.readFileSync(bannerDest);
      form.append(
        'photo',
        new Blob([imgBuffer], { type: 'image/jpeg' }),
        'acc-asis-welcome.jpg'
      );
      const photoRes = await fetch(`${tgBase}/sendPhoto`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(8000),
      });
      const photoJson = await photoRes.json();
      if (photoJson?.ok) {
        sentPhotoOk = true;
        const photos = photoJson.result?.photo;
        if (Array.isArray(photos) && photos.length > 0) {
          cachedBannerFileId = photos[photos.length - 1].file_id || cachedBannerFileId;
        }
      }
    } catch {}
  }

  if (!sentPhotoOk) {
    await tgApiCall(tgBase, 'sendMessage', {
      chat_id: chatId,
      text: fullWelcomeHtml,
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
  }
}

function escapeTgHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function saveAndForwardContactMessage(
  tgBase,
  { userKey = '', telegramId = '', firstName = '', username = '', phoneNumber = '', text = '', source = 'Mini App', skipTelegramForward = false } = {}
) {
  const cleanText = String(text || '').trim().slice(0, 1500);
  if (!cleanText) return null;

  const tgId = String(telegramId || (String(userKey).startsWith('tg_') ? String(userKey).slice(3) : ''))
    .replace(/^tg_/, '')
    .trim();
  const threadId = /^\d+$/.test(tgId) ? `tg_${tgId}` : String(userKey || `anon_${Date.now()}`).trim();
  const now = Date.now();
  const msgObj = {
    id: `m_${now}_${Math.random().toString(36).slice(2, 7)}`,
    from: 'user',
    text: cleanText,
    source,
    ts: now,
  };

  const db = loadAllUsersDb();
  const prev = db.contactThreads[threadId] || {};
  const regPhone = tgId && db.userRegistry?.[tgId]?.phoneNumber ? db.userRegistry[tgId].phoneNumber : '';
  const sessPhone = db.users?.[threadId]?.session?.phoneNumber || db.users?.[userKey]?.session?.phoneNumber || '';
  const resolvedPhone = String(phoneNumber || prev.phoneNumber || sessPhone || regPhone || '').trim();
  const resolvedName = String(firstName || prev.firstName || db.users?.[userKey]?.session?.firstName || 'Foydalanuvchi').trim();
  const resolvedUsername = String(username || prev.username || db.users?.[userKey]?.session?.username || '').replace(/^@/, '').trim();

  const updatedMessages = [...(Array.isArray(prev.messages) ? prev.messages : []), msgObj].slice(-500);
  db.contactThreads[threadId] = {
    threadId,
    userKey: userKey || prev.userKey || threadId,
    userTelegramId: tgId || prev.userTelegramId || '',
    firstName: resolvedName,
    username: resolvedUsername,
    phoneNumber: resolvedPhone,
    unreadForAdmin: Number(prev.unreadForAdmin || 0) + 1,
    updatedAt: now,
    messages: updatedMessages,
  };
  saveAllUsersDb(db);

  if (skipTelegramForward) {
    return {
      threadId,
      message: msgObj,
      thread: db.contactThreads[threadId],
      deliveredToTelegram: false,
    };
  }

  const metaParts = [];
  if (resolvedUsername) metaParts.push(`@${escapeTgHtml(resolvedUsername)}`);
  if (tgId) metaParts.push(`ID: <code>${escapeTgHtml(tgId)}</code>`);
  if (resolvedPhone) metaParts.push(escapeTgHtml(resolvedPhone));

  const adminMsg = [
    `<b>Yangi murojaat (${escapeTgHtml(source)})</b>`,
    `<b>${escapeTgHtml(resolvedName)}</b>${metaParts.length ? ` • ${metaParts.join(' • ')}` : ''} • #${escapeTgHtml(threadId)}`,
    ``,
    escapeTgHtml(cleanText),
    ``,
    `<i>Javob berish uchun shu xabarga Reply qiling.</i>`,
  ].join('\n');

  const tgRes = await tgApiCall(tgBase, 'sendMessage', {
    chat_id: ADMIN_TELEGRAM_ID,
    text: adminMsg,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });

  if (tgRes?.ok && tgRes.result?.message_id) {
    const db2 = loadAllUsersDb();
    db2.contactTelegramMap[String(tgRes.result.message_id)] = {
      threadId,
      userTelegramId: tgId,
      userKey: userKey || threadId,
    };
    const mapKeys = Object.keys(db2.contactTelegramMap);
    if (mapKeys.length > 500) {
      for (const oldK of mapKeys.slice(0, mapKeys.length - 500)) {
        delete db2.contactTelegramMap[oldK];
      }
    }
    saveAllUsersDb(db2);
  }

  return {
    threadId,
    message: msgObj,
    thread: db.contactThreads[threadId],
    deliveredToTelegram: Boolean(tgRes?.ok),
  };
}

async function deliverAdminContactReply(tgBase, { threadId = '', text = '' } = {}) {
  const cleanReply = String(text || '').trim().slice(0, 1500);
  const tid = String(threadId || '').trim();
  if (!cleanReply || !tid) return { ok: false, message: 'Xabar yoki suhbat topilmadi.' };

  const now = Date.now();
  const db = loadAllUsersDb();
  const fallbackTgId = tid.startsWith('tg_') && /^\d+$/.test(tid.slice(3)) ? tid.slice(3) : '';
  const prev = db.contactThreads[tid] || {
    threadId: tid,
    userKey: tid,
    userTelegramId: fallbackTgId,
    firstName: 'Foydalanuvchi',
    username: '',
    phoneNumber: '',
    messages: [],
  };

  const replyObj = {
    id: `r_${now}_${Math.random().toString(36).slice(2, 7)}`,
    from: 'admin',
    text: cleanReply,
    ts: now,
  };

  db.contactThreads[tid] = {
    ...prev,
    unreadForAdmin: 0,
    updatedAt: now,
    messages: [...(Array.isArray(prev.messages) ? prev.messages : []), replyObj].slice(-500),
  };
  saveAllUsersDb(db);

  let sentToTelegram = false;
  const targetTgId = String(db.contactThreads[tid].userTelegramId || fallbackTgId || '').trim();
  if (/^\d+$/.test(targetTgId)) {
    const tgRes = await tgApiCall(tgBase, 'sendMessage', {
      chat_id: targetTgId,
      text: `<b>Muallif javobi:</b>\n\n${escapeTgHtml(cleanReply)}`,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
    sentToTelegram = Boolean(tgRes?.ok);
  }

  return {
    ok: true,
    thread: db.contactThreads[tid],
    message: replyObj,
    sentToTelegram,
  };
}

function isPrivateChannelHandleOrUrl(handle = '', sourceUrl = '') {
  const h = String(handle || '').trim();
  const u = String(sourceUrl || '').trim();
  if (!h || /^c\//i.test(h)) return true;
  if (/\/t\.me\/c\//i.test(u)) return true;
  return false;
}

function getSharedAdminFeedData(db, { includePrivate = false } = {}) {
  const usersMap = db?.users && typeof db.users === 'object' ? db.users : {};
  const adminKey = `tg_${ADMIN_TELEGRAM_ID}`;
  const candidates = [];
  if (usersMap[adminKey]) candidates.push(usersMap[adminKey]);
  for (const rec of Object.values(usersMap)) {
    if (!rec || isDemoTokenOrRecord(rec.sessionString, rec)) continue;
    if (String(rec.session?.telegramId || '') === ADMIN_TELEGRAM_ID || rec.session?.isAdmin) {
      candidates.push(rec);
    }
  }
  for (const rec of Object.values(usersMap)) {
    if (!rec || isDemoTokenOrRecord(rec.sessionString, rec)) continue;
    candidates.push(rec);
  }

  let bestRec = null;
  for (const rec of candidates) {
    if (!rec) continue;
    const insLen = Array.isArray(rec.insights) ? rec.insights.length : 0;
    const chLen = Array.isArray(rec.chats) ? rec.chats.length : 0;
    if (!bestRec || insLen > (bestRec.insights?.length || 0) || (insLen === (bestRec.insights?.length || 0) && chLen > (bestRec.chats?.length || 0))) {
      bestRec = rec;
    }
  }

  const demo = buildDemoDataset();
  const hasRealContent = bestRec && ((bestRec.insights && bestRec.insights.length > 0) || (bestRec.chats && bestRec.chats.length > 0));
  if (hasRealContent) {
    const rawFolders = Array.isArray(bestRec.folders) && bestRec.folders.length > 0 ? bestRec.folders : [{ id: 'all', title: 'Barcha kanallar va guruhlar', chatsCount: bestRec.chats?.length || 0 }];
    const rawChats = Array.isArray(bestRec.chats) ? bestRec.chats : [];
    const rawInsights = Array.isArray(bestRec.insights) && bestRec.insights.length > 0 ? bestRec.insights : demo.insights;

    let folders = rawFolders;
    let chats = rawChats;
    let insights = rawInsights;
    if (!includePrivate) {
      chats = rawChats.filter((c) => c && c.username && !/^c\//i.test(String(c.username).trim()));
      insights = rawInsights.filter((it) => it && !isPrivateChannelHandleOrUrl(it.channelHandle, it.sourceUrl));
      const hasFolderTags = chats.some((c) => Array.isArray(c.folders));
      folders = rawFolders
        .map((f) => {
          if (!f) return null;
          if (f.id === 'all') return { ...f, chatsCount: chats.length };
          if (!hasFolderTags) return f;
          const cnt = chats.filter((c) => Array.isArray(c.folders) && c.folders.includes(f.id)).length;
          return cnt > 0 ? { ...f, chatsCount: cnt } : null;
        })
        .filter(Boolean);
      if (folders.length === 0) {
        folders = [{ id: 'all', title: 'Barcha kanallar va guruhlar', chatsCount: chats.length }];
      }
    }

    return {
      adminConnected: Boolean(bestRec.sessionString),
      isDemoFallback: !Array.isArray(bestRec.insights) || bestRec.insights.length === 0,
      folders,
      chats,
      insights,
      updatedAt: Number(bestRec.updatedAt || Date.now()),
    };
  }

  return {
    adminConnected: false,
    isDemoFallback: true,
    folders: demo.folders,
    chats: demo.chats,
    insights: demo.insights,
    updatedAt: Date.now(),
  };
}

function normalizeSuggestionInput(rawLinkOrTitle) {
  const s = String(rawLinkOrTitle || '').trim().slice(0, 220);
  if (!s) return { cleanText: '', link: '' };
  const handleMatch = s.match(/^@([a-zA-Z0-9_]{3,64})$/);
  if (handleMatch) {
    return { cleanText: `@${handleMatch[1]}`, link: `https://t.me/${handleMatch[1]}` };
  }
  const tmeMatch = s.match(/(?:https?:\/\/)?t\.me\/([a-zA-Z0-9_+/?=-]{3,120})/i);
  if (tmeMatch) {
    return { cleanText: `https://t.me/${tmeMatch[1]}`, link: `https://t.me/${tmeMatch[1]}` };
  }
  return { cleanText: s, link: '' };
}

async function saveAndForwardSuggestion(
  tgBase,
  { type = 'Kanal', linkOrHandle = '', title = '', note = '', userKey = '', telegramId = '', firstName = '', username = '', source = 'Mini App' } = {}
) {
  const norm = normalizeSuggestionInput(linkOrHandle || title);
  if (!norm.cleanText) return { ok: false, message: 'Kanal, guruh yoki to‘plam havolasi/nomini kiriting.' };

  const validType = ['Kanal', 'Guruh', 'To‘plam'].includes(type) ? type : 'Kanal';
  const cleanTitle = String(title || '').trim().slice(0, 120);
  const cleanNote = String(note || '').trim().slice(0, 500);
  const tgId = String(telegramId || (String(userKey).startsWith('tg_') ? String(userKey).slice(3) : '')).replace(/^tg_/, '').trim();
  const now = Date.now();
  const entry = {
    id: `sug_${now}_${Math.random().toString(36).slice(2, 7)}`,
    type: validType,
    linkOrHandle: norm.cleanText,
    link: norm.link,
    title: cleanTitle || norm.cleanText,
    note: cleanNote,
    status: 'pending',
    userKey: String(userKey || (tgId ? `tg_${tgId}` : `anon_${now}`)).trim(),
    telegramId: /^\d+$/.test(tgId) ? tgId : '',
    firstName: String(firstName || 'Foydalanuvchi').trim().slice(0, 80),
    username: String(username || '').replace(/^@/, '').trim().slice(0, 64),
    source,
    ts: now,
    updatedAt: now,
  };

  const db = loadAllUsersDb();
  if (!Array.isArray(db.suggestions)) db.suggestions = [];
  db.suggestions = [entry, ...db.suggestions].slice(0, 300);
  saveAllUsersDb(db);

  if (tgBase) {
    const meta = [];
    if (entry.username) meta.push(`@${escapeTgHtml(entry.username)}`);
    if (entry.telegramId) meta.push(`ID: <code>${escapeTgHtml(entry.telegramId)}</code>`);
    const msgLines = [
      `<b>Yangi ${escapeTgHtml(validType)} tavsiyasi (${escapeTgHtml(source)})</b>`,
      `<b>Kimdan:</b> ${escapeTgHtml(entry.firstName)}${meta.length ? ` • ${meta.join(' • ')}` : ''}`,
      `<b>Manba:</b> ${escapeTgHtml(entry.linkOrHandle)}`,
      ...(cleanTitle && cleanTitle !== entry.linkOrHandle ? [`<b>Nomi:</b> ${escapeTgHtml(cleanTitle)}`] : []),
      ...(cleanNote ? [`<b>Izoh:</b> ${escapeTgHtml(cleanNote)}`] : []),
    ];
    await tgApiCall(tgBase, 'sendMessage', {
      chat_id: ADMIN_TELEGRAM_ID,
      text: msgLines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
  }

  return { ok: true, suggestion: entry };
}

function buildSecurityGuaranteeText() {
  return [
    `<b>Xavfsizlik va Maxfiylik Kafolati</b>`,
    ``,
    `• <b>Parol va kod so‘ralmaydi:</b> Oddiy foydalanuvchilardan telefon raqami, SMS kod yoki 2FA parol umuman talab qilinmaydi.`,
    `• <b>Hisobingiz ulanmaydi:</b> Ilova shaxsiy Telegram hisobingizga kirmaydi, yozishmalarni o‘qimaydi va sizning nomingizdan xabar yubormaydi.`,
    `• <b>Yagona markaziy oqim:</b> Barcha e’lonlar Admin tomonidan ulangan ochiq va ilmiy/talaba kanallari bazasidan saralanib hammaga taqdim etiladi.`,
    `• <b>O‘zingizga moslang:</b> Istalgan payt <b>Profil</b>dan kerakli papka/yo‘nalishlarni yoqib-o‘chirishingiz yoki <b>Tavsiya</b> bo‘limidan yangi kanal taklif qilishingiz mumkin.`,
  ].join('\n');
}

function buildStartGuideText(safeName, isAdmin = false) {
  return [
    `<b>acc.asis — Foydalanish Qo‘llanmasi</b>`,
    ``,
    `Salom, <b>${safeName}</b>. Agent barcha foydali Telegram kanallaridan e’lonlarni 5 ta yo‘nalishda (Tadbirlar, Ilmiy maqolalar, Volontyorlik, Stipendiyalar, Musobaqalar) saralab beradi.`,
    ``,
    `<b>Boshlash tartibi:</b>`,
    `1. Pastdagi <b>acc.asis Mini Appni Ochish</b> tugmasini bosing — o‘z qidiruv va bo‘limlaringizni darhol ko‘rasiz.`,
    `2. <b>Profil</b>dan o‘zingizga kerakli papka/kanallar va yo‘nalishlarni alohida sozlab oling.`,
    `3. Muhim e’lonlarda <b>Eslatma</b>ni bosing — barchasi <b>Kalendar</b>da saqlanadi.`,
    `4. Foydali kanal, guruh yoki to‘plam qo‘shmoqchi bo‘lsangiz, /tavsiya buyrug‘i yoki ilovadagi <b>Tavsiya</b> bo‘limidan yuboring.`,
    ...(isAdmin ? [``, `<b>Admin Xavfsizligi:</b> SMS kod va 2FA parol faqat Admin sessiyasi uchun ishlatiladi.`] : []),
  ].join('\n');
}

async function handleBotUpdate(tgBase, upd) {
  const makeGuideReplyMarkup = (isAdmin = false) => ({
    inline_keyboard: [
      [
        {
          text: 'acc.asis Mini Appni Ochish',
          web_app: { url: PUBLIC_MINI_APP_URL },
        },
      ],
      isAdmin
        ? [
            { text: '5 ta Yo‘nalish', callback_data: 'show_modules' },
            { text: 'Xavfsizlik kafolati', callback_data: 'show_security' },
          ]
        : [
            { text: '5 ta Yo‘nalish', callback_data: 'show_modules' },
            { text: 'Kanal tavsiya qilish', callback_data: 'start_suggest' },
          ],
      ...(isAdmin
        ? [
            [
              { text: 'Kanal tavsiya qilish', callback_data: 'start_suggest' },
              { text: 'Muallif bilan aloqa', callback_data: 'start_contact' },
            ],
          ]
        : [[{ text: 'Muallif bilan aloqa', callback_data: 'start_contact' }]]),
    ],
  });

  const msg = upd.message;
  if (msg && typeof msg.text === 'string') {
    const text = msg.text.trim();
    const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();
    const arg = (text.split(/\s+/)[1] || '').toLowerCase();
    const chatId = msg.chat.id;
    const fromId = String(msg.from?.id || '');
    const isSenderAdmin = fromId === ADMIN_TELEGRAM_ID;
    const guideReplyMarkup = makeGuideReplyMarkup(isSenderAdmin);
    const rawName = msg.from?.first_name || 'Foydalanuvchi';
    const fullSenderName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || rawName;
    const safeName = String(rawName).replace(/[<>&]/g, '');

    // Admin Telegram ichidan murojaat xabariga Reply qilsa — to'g'ridan-to'g'ri foydalanuvchiga yuboriladi!
    if (fromId === ADMIN_TELEGRAM_ID && msg.reply_to_message && !text.startsWith('/')) {
      const db = loadAllUsersDb();
      const replyId = String(msg.reply_to_message.message_id || '');
      let targetThreadId = db.contactTelegramMap?.[replyId]?.threadId || '';
      if (!targetThreadId) {
        const replyBody = String(msg.reply_to_message.text || msg.reply_to_message.caption || '');
        const hashMatch = replyBody.match(/#([a-zA-Z0-9_-]+)/);
        const idMatch = replyBody.match(/ID:\s*(\d+)/);
        if (hashMatch) targetThreadId = hashMatch[1];
        else if (idMatch) targetThreadId = `tg_${idMatch[1]}`;
      }
      if (targetThreadId) {
        const resReply = await deliverAdminContactReply(tgBase, { threadId: targetThreadId, text });
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: resReply.sentToTelegram ? 'Javob yuborildi.' : 'Javob ilovadagi chatga saqlandi.',
        });
        return;
      }
    }

    if (cmd === '/start') {
      const visitor = recordBotVisitor(msg.from);
      const forceFirst = arg === 'first' || arg === 'full' || arg === 'intro';

      if (visitor.isBrandNewUser && visitor.regEntry) {
        notifyAdminIfNewUser(loadAllUsersDb(), visitor.regEntry, { source: 'Bot (/start)', tgBase }).catch(() => {});
      }

      if (visitor.isFirstStart || forceFirst) {
        await sendFullWelcomeWithPhoto(tgBase, chatId, safeName, guideReplyMarkup, isSenderAdmin);
      }

      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: buildStartGuideText(safeName, isSenderAdmin),
        parse_mode: 'HTML',
        reply_markup: guideReplyMarkup,
      });
      return;
    }

    if (cmd === '/app' || cmd === '/panel' || cmd === '/open') {
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: `<b>acc.asis Mini App</b> — Barcha saralangan e’lonlar va papka sozlamalari:`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'acc.asis Mini Appni Ochish', web_app: { url: PUBLIC_MINI_APP_URL } }],
          ],
        },
      });
      return;
    }

    if (cmd === '/modules') {
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: [
          `<b>acc.asis — 5 ta Yo‘nalish</b>`,
          `1. Tadbirlar va Musobaqalar (Zakovat, Debate, Forum)`,
          `2. Ilmiy Anjuman va Maqolalar (Jurnal, Tezis, Oylik ro‘yxat)`,
          `3. Volontyorlik`,
          `4. Stipendiya va Exchange grantlar`,
          `5. Tanlovlar`,
          ``,
          `Profil bo‘limida keraksiz yo‘nalishni OFF qilib qo‘yishingiz mumkin.`,
        ].join('\n'),
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Bo‘limlarni Sozlash (Mini App)', web_app: { url: PUBLIC_MINI_APP_URL } }],
          ],
        },
      });
      return;
    }

    if (cmd === '/cast' || cmd === '/broadcast') {
      if (!isSenderAdmin) {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Ushbu buyruq faqat Admin uchun.',
        });
        return;
      }

      const castBody = text.replace(/^\/\S+(?:\s+|$)/, '').trim();
      const replied = msg.reply_to_message || null;

      if (!castBody && !replied) {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: [
            `<b>/cast — Barcha Foydalanuvchilarga Xabar Yuborish</b>`,
            ``,
            `• <code>/cast v0.0.1</code> — Animatsiyali v0.0.1 reliz xabarini ko‘rish va yuborish`,
            `• <code>/cast test</code> — v0.0.1 animatsiyasini faqat o‘zingizga sinab ko‘rish`,
            `• <code>/cast Matn...</code> — Istalgan matnli e’lonni hammaga tarqatish`,
            `• <b>Media tarqatish:</b> Rasm, GIF yoki video xabarga reply qilib <code>/cast [izoh]</code> yozing.`,
          ].join('\n'),
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: 'v0.0.1 animatsiyasini tayyorlash', callback_data: 'cast_prep_v001' }]],
          },
        });
        return;
      }

      if (!replied && /^(?:test|preview|v0\.0\.1\s+test|release\s+test)$/i.test(castBody)) {
        const previewRes = await sendCastPayloadToChat(tgBase, chatId, {
          kind: 'v001_animation',
          text: buildReleaseV001Caption(),
        });
        if (!previewRes?.ok) {
          await tgApiCall(tgBase, 'sendMessage', {
            chat_id: chatId,
            text: `Preview yuborishda xatolik: ${previewRes?.description || 'Noma’lum xato'}`,
          });
        } else {
          await tgApiCall(tgBase, 'sendMessage', {
            chat_id: chatId,
            text: `Bu faqat test ko‘rinishi (boshqalarga yuborilmadi). Hammaga tarqatish uchun <code>/cast v0.0.1</code> yozing.`,
            parse_mode: 'HTML',
          });
        }
        return;
      }

      let payload = null;
      if (replied) {
        const rawCaption = castBody || replied.caption || replied.text || '';
        const htmlText = escapeTgHtml(rawCaption);
        if (replied.animation?.file_id) {
          payload = { kind: 'animation', fileId: replied.animation.file_id, text: htmlText };
        } else if (Array.isArray(replied.photo) && replied.photo.length > 0) {
          payload = { kind: 'photo', fileId: replied.photo[replied.photo.length - 1].file_id, text: htmlText };
        } else if (replied.video?.file_id) {
          payload = { kind: 'video', fileId: replied.video.file_id, text: htmlText };
        } else if (rawCaption) {
          payload = { kind: 'text', text: htmlText };
        }
      } else if (/^(?:v0\.0\.1|0\.0\.1|release|yangilanish)$/i.test(castBody)) {
        payload = { kind: 'v001_animation', text: buildReleaseV001Caption() };
      } else {
        payload = { kind: 'text', text: escapeTgHtml(castBody) };
      }

      if (!payload) {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Tarqatish uchun matn yoki qo‘llab-quvvatlanadigan media (rasm, GIF, video) topilmadi.',
        });
        return;
      }

      const nowMs = Date.now();
      for (const [k, v] of pendingCastMap.entries()) {
        if (nowMs - (v?.createdAt || 0) > 30 * 60 * 1000) pendingCastMap.delete(k);
      }
      const castId = `c_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
      pendingCastMap.set(castId, { payload, createdAt: nowMs });

      const previewRes = await sendCastPayloadToChat(tgBase, chatId, payload);
      if (!previewRes?.ok) {
        pendingCastMap.delete(castId);
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: `Namuna yaratishda xatolik: ${previewRes?.description || 'Noma’lum xato'}`,
        });
        return;
      }

      const recipientsCount = collectAllBroadcastChatIds(loadAllUsersDb()).length;
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: `Yuqoridagi ko‘rinishda <b>${recipientsCount} ta</b> foydalanuvchiga yuborilsinmi?`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: `Barchaga yuborish (${recipientsCount} kishi)`, callback_data: `cast_confirm:${castId}` },
              { text: 'Bekor qilish', callback_data: `cast_cancel:${castId}` },
            ],
          ],
        },
      });
      return;
    }

    if (cmd === '/security' || cmd === '/2fa') {
      if (!isSenderAdmin) {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Ushbu bo‘lim faqat Admin uchun.',
        });
        return;
      }
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: buildSecurityGuaranteeText(),
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '2FA Bilan Hisobni Ulash', web_app: { url: PUBLIC_MINI_APP_URL } }],
          ],
        },
      });
      return;
    }

    if (cmd === '/stats' || cmd === '/admin') {
      const senderId = String(msg.from?.id || '');
      if (senderId !== ADMIN_TELEGRAM_ID) {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: `Ushbu buyruq faqat Admin (ID: 8004724563) uchun.`,
          parse_mode: 'HTML',
        });
        return;
      }
      const db = loadAllUsersDb();
      const usersCount = Object.values(db.users || {}).filter((u) => u && u.session).length;
      const visitorsCount = Object.keys(db.botVisitors || {}).length;
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: [
          `<b>acc.asis — Admin Tezkor Statistika</b>`,
          `• Ulangan hisoblar: <b>${usersCount} ta</b>`,
          `• Agent foydalanuvchilari: <b>${ Math.max(visitorsCount, usersCount) } kishi</b>`,
          `• Online MTProto sessiyalar: <b>${userClientsMap.size} ta</b>`,
          ``,
          `To‘liq grafik va jadvallarni Mini App ichidagi <b>Statistika</b> tugmasi orqali ko‘ring:`,
        ].join('\n'),
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Admin Statistikani Ochish', web_app: { url: PUBLIC_MINI_APP_URL } }],
          ],
        },
      });
      return;
    }

    if (cmd === '/calendar' || cmd === '/eslatma' || cmd === '/eslatmalar') {
      const db = loadAllUsersDb();
      const userRec =
        db.users[`tg_${msg.from?.id}`] ||
        Object.values(db.users || {}).find((u) => String(u?.session?.telegramId || '') === String(msg.from?.id || '')) ||
        Object.values(db.users || {}).find((u) => Array.isArray(u?.savedReminders) && u.savedReminders.length > 0);
      const list = Array.isArray(userRec?.savedReminders)
        ? userRec.savedReminders.filter((r) => r && r.reminderEnabled !== false).slice(0, 8)
        : [];
      const lines =
        list.length > 0
          ? list.map((r, i) => `${i + 1}. <b>${r.humanDateLabel || r.targetDateKey || 'Yaqinda'}</b> — ${String(r.title || '').replace(/[<>&]/g, '')}`)
          : ['Hozircha kalendaringizda saqlangan tadbir yo‘q. Mini App ichida xohlagan e’longa <b>Eslatma</b> tugmasini bosing.'];

      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: [`<b>acc.asis — Kalendar va Eslatmalar (${list.length} ta)</b>`, ``, ...lines].join('\n'),
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Kalendarni Ochish (Mini App)', web_app: { url: PUBLIC_MINI_APP_URL } }],
          ],
        },
      });
      return;
    }

    if (cmd === '/contact' || cmd === '/aloqa' || cmd === '/boglanish') {
      const inlineMsg = text.replace(/^\/\S+(?:\s+|$)/, '').trim();
      const db = loadAllUsersDb();
      const regPhone = fromId && db.userRegistry?.[fromId]?.phoneNumber ? db.userRegistry[fromId].phoneNumber : '';
      if (inlineMsg) {
        if (db.botContactPending?.[String(chatId)]) {
          delete db.botContactPending[String(chatId)];
          saveAllUsersDb(db);
        }
        await saveAndForwardContactMessage(tgBase, {
          userKey: fromId ? `tg_${fromId}` : `bot_${chatId}`,
          telegramId: fromId || String(chatId),
          firstName: fullSenderName,
          username: msg.from?.username || '',
          phoneNumber: regPhone,
          text: inlineMsg,
          source: 'Bot',
        });
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Xabaringiz yuborildi. Javob shu yerga keladi.',
        });
        return;
      }
      db.botContactPending[String(chatId)] = Date.now();
      saveAllUsersDb(db);
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: 'Taklif, kamchilik yoki savolingizni yozib yuboring — xabar muallifga yetkaziladi.',
        reply_markup: {
          inline_keyboard: [[{ text: 'Bekor qilish', callback_data: 'cancel_contact' }]],
        },
      });
      return;
    }

    if (cmd === '/tavsiya' || cmd === '/suggest' || cmd === '/kanal') {
      const inlineSug = text.replace(/^\/\S+(?:\s+|$)/, '').trim();
      const db = loadAllUsersDb();
      if (inlineSug) {
        if (db.botSuggestPending?.[String(chatId)]) {
          delete db.botSuggestPending[String(chatId)];
          saveAllUsersDb(db);
        }
        await saveAndForwardSuggestion(tgBase, {
          type: 'Kanal',
          linkOrHandle: inlineSug,
          userKey: fromId ? `tg_${fromId}` : `bot_${chatId}`,
          telegramId: fromId || String(chatId),
          firstName: fullSenderName,
          username: msg.from?.username || '',
          source: 'Bot',
        });
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Tavsiyangiz qabul qilindi va Adminga yuborildi. Ko‘rib chiqilgach bazaga qo‘shiladi.',
        });
        return;
      }
      if (!db.botSuggestPending) db.botSuggestPending = {};
      db.botSuggestPending[String(chatId)] = Date.now();
      saveAllUsersDb(db);
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: 'Tavsiya qilmoqchi bo‘lgan Telegram kanal, guruh (@username yoki havola) yoki to‘plam nomini yozib yuboring:',
        reply_markup: {
          inline_keyboard: [[{ text: 'Bekor qilish', callback_data: 'cancel_suggest' }]],
        },
      });
      return;
    }

    if (cmd === '/help') {
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: [
          `<b>acc.asis — Agent Buyruqlari</b>`,
          `• /start — Agentni ishga tushirish`,
          `• /app — Mini Appni darhol ochish`,
          `• /calendar — Kalendar va saqlangan eslatmalar`,
          `• /tavsiya — Kanal, guruh yoki to‘plam tavsiya qilish`,
          `• /contact — Muallif bilan bog‘lanish`,
          `• /modules — 5 ta yo‘nalish haqida`,
          ...(isSenderAdmin ? [
            `• /security — Maxfiylik va xavfsizlik kafolati (Admin)`,
            `• /cast — Barcha foydalanuvchilarga e’lon tarqatish (Admin)`,
          ] : []),
          `• /help — Yordam oynasi`,
        ].join('\n'),
        parse_mode: 'HTML',
        reply_markup: guideReplyMarkup,
      });
      return;
    }

    // /tavsiya yoki /contact bosilgandan keyingi oddiy xabarni tegishli bo'limga uzatish
    if (!text.startsWith('/')) {
      const db = loadAllUsersDb();
      const pendingSugTs = Number(db.botSuggestPending?.[String(chatId)] || 0);
      if (pendingSugTs > 0 && Date.now() - pendingSugTs < 30 * 60 * 1000) {
        delete db.botSuggestPending[String(chatId)];
        saveAllUsersDb(db);
        await saveAndForwardSuggestion(tgBase, {
          type: 'Kanal',
          linkOrHandle: text,
          userKey: fromId ? `tg_${fromId}` : `bot_${chatId}`,
          telegramId: fromId || String(chatId),
          firstName: fullSenderName,
          username: msg.from?.username || '',
          source: 'Bot',
        });
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Tavsiyangiz qabul qilindi va Adminga yuborildi. Ko‘rib chiqilgach bazaga qo‘shiladi.',
        });
        return;
      }
      const pendingTs = Number(db.botContactPending?.[String(chatId)] || 0);
      if (pendingTs > 0 && Date.now() - pendingTs < 30 * 60 * 1000) {
        delete db.botContactPending[String(chatId)];
        saveAllUsersDb(db);
        const regPhone = fromId && db.userRegistry?.[fromId]?.phoneNumber ? db.userRegistry[fromId].phoneNumber : '';
        await saveAndForwardContactMessage(tgBase, {
          userKey: fromId ? `tg_${fromId}` : `bot_${chatId}`,
          telegramId: fromId || String(chatId),
          firstName: fullSenderName,
          username: msg.from?.username || '',
          phoneNumber: regPhone,
          text,
          source: 'Bot',
        });
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Xabaringiz yuborildi. Javob shu yerga keladi.',
        });
        return;
      }
    }
  }

  if (upd.callback_query) {
    const cq = upd.callback_query;
    const chatId = cq.message?.chat?.id;
    const isCqAdmin = String(cq.from?.id || '') === ADMIN_TELEGRAM_ID;
    const cqGuideMarkup = makeGuideReplyMarkup(isCqAdmin);
    const rawName = cq.from?.first_name || 'Foydalanuvchi';
    const safeName = String(rawName).replace(/[<>&]/g, '');

    await tgApiCall(tgBase, 'answerCallbackQuery', { callback_query_id: cq.id }, 5000);

    if (chatId && cq.data === 'cancel_suggest') {
      const db = loadAllUsersDb();
      if (db.botSuggestPending?.[String(chatId)]) {
        delete db.botSuggestPending[String(chatId)];
        saveAllUsersDb(db);
      }
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: 'Bekor qilindi.',
      });
    } else if (chatId && cq.data === 'start_suggest') {
      const db = loadAllUsersDb();
      if (!db.botSuggestPending) db.botSuggestPending = {};
      db.botSuggestPending[String(chatId)] = Date.now();
      saveAllUsersDb(db);
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: 'Tavsiya qilmoqchi bo‘lgan Telegram kanal, guruh (@username yoki havola) yoki to‘plam nomini yozib yuboring:',
        reply_markup: {
          inline_keyboard: [[{ text: 'Bekor qilish', callback_data: 'cancel_suggest' }]],
        },
      });
    } else if (chatId && cq.data === 'cancel_contact') {
      const db = loadAllUsersDb();
      if (db.botContactPending?.[String(chatId)]) {
        delete db.botContactPending[String(chatId)];
        saveAllUsersDb(db);
      }
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: 'Bekor qilindi.',
      });
    } else if (chatId && cq.data === 'start_contact') {
      const db = loadAllUsersDb();
      db.botContactPending[String(chatId)] = Date.now();
      saveAllUsersDb(db);
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: 'Taklif, kamchilik yoki savolingizni yozib yuboring — xabar muallifga yetkaziladi.',
        reply_markup: {
          inline_keyboard: [[{ text: 'Bekor qilish', callback_data: 'cancel_contact' }]],
        },
      });
    } else if (chatId && cq.data === 'show_full_intro') {
      await sendFullWelcomeWithPhoto(tgBase, chatId, safeName, cqGuideMarkup, isCqAdmin);
    } else if (chatId && cq.data === 'show_modules') {
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: `<b>Modulli Arxitektura (Tezlik va Qulaylik)</b>\n\nProfil bo‘limida o‘zingizga kerak bo‘lmagan yo‘nalishlarni o‘chirib qo‘yishingiz yoki faqat kerakli Chat Folder (papka)larni tanlashingiz mumkin.`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: 'Bo‘limlarni Sozlash (Mini App)',
                web_app: { url: PUBLIC_MINI_APP_URL },
              },
            ],
          ],
        },
      });
    } else if (chatId && cq.data === 'cast_prep_v001') {
      if (!isCqAdmin) {
        await tgApiCall(tgBase, 'sendMessage', { chat_id: chatId, text: 'Ushbu bo‘lim faqat Admin uchun.' });
      } else {
        const nowMs = Date.now();
        const castId = `c_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
        const payload = { kind: 'v001_animation', text: buildReleaseV001Caption() };
        pendingCastMap.set(castId, { payload, createdAt: nowMs });
        const previewRes = await sendCastPayloadToChat(tgBase, chatId, payload);
        if (!previewRes?.ok) {
          pendingCastMap.delete(castId);
          await tgApiCall(tgBase, 'sendMessage', {
            chat_id: chatId,
            text: `Namuna yaratishda xatolik: ${previewRes?.description || 'Noma’lum xato'}`,
          });
        } else {
          const recipientsCount = collectAllBroadcastChatIds(loadAllUsersDb()).length;
          await tgApiCall(tgBase, 'sendMessage', {
            chat_id: chatId,
            text: `Yuqoridagi ko‘rinishda <b>${recipientsCount} ta</b> foydalanuvchiga yuborilsinmi?`,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [
                  { text: `Barchaga yuborish (${recipientsCount} kishi)`, callback_data: `cast_confirm:${castId}` },
                  { text: 'Bekor qilish', callback_data: `cast_cancel:${castId}` },
                ],
              ],
            },
          });
        }
      }
    } else if (chatId && cq.data.startsWith('cast_cancel:')) {
      if (isCqAdmin) {
        const cid = cq.data.slice('cast_cancel:'.length);
        pendingCastMap.delete(cid);
        await tgApiCall(tgBase, 'sendMessage', { chat_id: chatId, text: 'Tarqatish bekor qilindi.' });
      }
    } else if (chatId && cq.data.startsWith('cast_confirm:')) {
      if (!isCqAdmin) {
        await tgApiCall(tgBase, 'sendMessage', { chat_id: chatId, text: 'Ushbu bo‘lim faqat Admin uchun.' });
      } else {
        const cid = cq.data.slice('cast_confirm:'.length);
        const entry = pendingCastMap.get(cid);
        if (!entry) {
          await tgApiCall(tgBase, 'sendMessage', {
            chat_id: chatId,
            text: 'Bu tarqatish muddati tugagan yoki allaqachon yuborilgan. Qaytadan /cast buyrug‘ini yozing.',
          });
        } else {
          pendingCastMap.delete(cid);
          const totalRec = collectAllBroadcastChatIds(loadAllUsersDb()).length;
          await tgApiCall(tgBase, 'sendMessage', {
            chat_id: chatId,
            text: `Tarqatish boshlandi (${totalRec} ta foydalanuvchi)...`,
          });
          await executeBroadcastCast(tgBase, chatId, entry.payload);
        }
      }
    } else if (chatId && cq.data === 'show_security') {
      if (!isCqAdmin) {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: 'Ushbu bo‘lim faqat Admin uchun.',
        });
      } else {
        await tgApiCall(tgBase, 'sendMessage', {
          chat_id: chatId,
          text: buildSecurityGuaranteeText(),
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '2FA Bilan Hisobni Ulash',
                  web_app: { url: PUBLIC_MINI_APP_URL },
                },
              ],
            ],
          },
        });
      }
    }
  }
}

async function pollTelegramBot() {
  if (!BOT_TOKEN) {
    console.error('⚠️ TELEGRAM_BOT_TOKEN .env / Environment Variables ichida topilmadi. Bot polling ishga tushirilmadi.');
    return;
  }
  const tgBase = `https://api.telegram.org/bot${BOT_TOKEN}`;
  try {
    await tgApiCall(tgBase, 'deleteWebhook', { drop_pending_updates: false }, 6000);

    const meData = await tgApiCall(tgBase, 'getMe', null, 6000);
    if (meData.ok) {
      console.log(`✅ [@${meData.result.username}] Telegram Agent jonli ulandi!`);
    }

    const preStartDescription = [
      'acc.asis — Telegram Insight Agent.',
      '',
      'Foydali kanallardagi minglab xabarlar ichidan faqat kerakli e’lonlarni 5 ta yo‘nalishda londa ajratib beradi:',
      '• Tadbirlar, Zakovat va Debate',
      '• Ilmiy Maqolalar, Jurnallar va Oylik Anjumanlar',
      '• Volontyorlik, Xalqaro Stipendiyalar va Tanlovlar',
      '',
      'Boshlash uchun START bosing.',
    ].join('\n');

    await Promise.allSettled([
      tgApiCall(tgBase, 'setMyDescription', { description: preStartDescription }),
      tgApiCall(tgBase, 'setMyShortDescription', {
        short_description:
          'acc.asis — Tadbirlar, ilmiy maqolalar, volontyorlik, stipendiya va tanlovlarni kanallardan londa ajratuvchi AI Agent.',
      }),
      tgApiCall(tgBase, 'setMyCommands', {
        commands: [
          { command: 'start', description: 'Agentni ishga tushirish' },
          { command: 'app', description: 'acc.asis Mini Appni ochish' },
          { command: 'calendar', description: 'Kalendar va eslatmalar savati' },
          { command: 'tavsiya', description: 'Kanal yoki guruh tavsiya qilish' },
          { command: 'contact', description: 'Muallif bilan bog‘lanish' },
          { command: 'modules', description: '5 ta yo‘nalish haqida' },
          { command: 'help', description: 'Yordam va barcha buyruqlar' },
        ],
      }),
    ]);
  } catch (e) {
    console.error('Agent init xatosi:', e.message);
  }

  let last409WarnAt = 0;
  while (true) {
    try {
      lastBotPollAt = Date.now();
      const res = await fetch(
        `${tgBase}/getUpdates?offset=${lastUpdateId + 1}&timeout=15`,
        { signal: AbortSignal.timeout(20000) }
      );
      const data = await res.json();
      lastBotPollAt = Date.now();

      if (!data.ok) {
        if (data.error_code === 409) {
          if (Date.now() - last409WarnAt > 60000) {
            last409WarnAt = Date.now();
            console.warn('⚠️ Telegram Bot 409 Conflict: bir vaqtning o‘zida 2 ta nusxa ishlayotgan bo‘lishi mumkin.');
          }
          await new Promise((r) => setTimeout(r, 5000));
          continue;
        }
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      if (Array.isArray(data.result)) {
        for (const upd of data.result) {
          lastUpdateId = upd.update_id;
          // Har bir xabarni bloklamasdan (async) qayta ishlaymiz — polling sikli HECH QACHON qotib qolmaydi!
          handleBotUpdate(tgBase, upd).catch((err) =>
            console.error('Bot update handler note:', err?.message || err)
          );
        }
      }
    } catch {
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
}

// 4. Real GramJS MTProto Loader + Multi-User Isolated Caches
let gramJsModule = null;
const clientMap = new Map(); // pending login: `${userKey}:${phone}` -> { client, phoneCodeHash }
const userClientsMap = new Map(); // userKey -> { client, sessionString }
const userFolderCacheMap = new Map(); // userKey -> { ts, data }
const userChannelHistoryCache = new Map(); // `${userKey}:${chatId}` -> { ts, msgs }

function clearUserMemoryCaches(userKey) {
  if (!userKey) return;
  userFolderCacheMap.delete(userKey);
  for (const k of userChannelHistoryCache.keys()) {
    if (k.startsWith(`${userKey}:`)) userChannelHistoryCache.delete(k);
  }
}

async function getGramJs() {
  if (gramJsModule) return gramJsModule;
  const searchBases = [
    path.resolve(process.cwd(), '.mtproto/node_modules/telegram'),
    path.resolve(process.cwd(), 'node_modules/telegram'),
  ];
  for (const base of searchBases) {
    if (fs.existsSync(base)) {
      try {
        const { pathToFileURL } = await import('url');
        const tg = await import(pathToFileURL(path.join(base, 'index.js')).href);
        const sessions = await import(pathToFileURL(path.join(base, 'sessions/index.js')).href);
        const pwd = await import(pathToFileURL(path.join(base, 'Password.js')).href);
        gramJsModule = {
          ...(tg.default || tg),
          ...tg,
          ...(sessions.default || sessions),
          ...sessions,
          ...(pwd.default || pwd),
          ...pwd,
        };
        return gramJsModule;
      } catch (err) {
        console.error('GramJS load error:', err.message);
      }
    }
  }
  return null;
}

/**
 * Reconnects the specific user's saved StringSession (strictly isolated per userKey!)
 */
async function getOrRestoreAuthenticatedClient(userKey, clientSecret = '', incomingSessionString = '', incomingSessionMeta = null) {
  if (!userKey) return null;

  let saved = loadUserSession(userKey, clientSecret, incomingSessionString);
  const candidateToken = String(incomingSessionString || saved?.sessionString || '').trim();
  if (!candidateToken || candidateToken.length < 20 || revokedTokensSet.has(candidateToken)) {
    if (revokedTokensSet.has(candidateToken)) {
      await purgeDeadSessionToken(candidateToken);
    }
    return null;
  }

  const existingConn = userClientsMap.get(userKey);
  if (existingConn && existingConn.client && existingConn.sessionString === candidateToken) {
    try {
      if (existingConn.client.connected) return existingConn.client;
      await existingConn.client.connect();
      return existingConn.client;
    } catch (e) {
      if (isAuthKeyUnregisteredError(e)) {
        await purgeDeadSessionToken(candidateToken);
        return null;
      }
    }
    userClientsMap.delete(userKey);
  }

  // Agar ayni shu sessionString boshqa userKey ostida allaqachon ulangan bo'lsa, ikkinchi TelegramClient yaratmaymiz (MTProto to'qnashmasligi uchun)!
  for (const [, conn] of userClientsMap.entries()) {
    if (conn && conn.client && conn.sessionString === candidateToken) {
      try {
        if (!conn.client.connected) await conn.client.connect();
        userClientsMap.set(userKey, conn);
        return conn.client;
      } catch (e) {
        if (isAuthKeyUnregisteredError(e)) {
          await purgeDeadSessionToken(candidateToken);
          return null;
        }
      }
    }
  }

  // If server restarted or updated and this user sent their own valid sessionString, restore their record!
  if (!saved || !saved.sessionString) {
    saved = {
      authenticated: true,
      userKey,
      clientSecret: clientSecret || `sec_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      sessionString: candidateToken,
      session: incomingSessionMeta || { phoneNumber: 'Ulangan hisob', firstName: 'Profil', twoFactorVerified: true },
      folders: [],
      chats: [],
      selectedFolderIds: ['all'],
    };
    saveUserSession(userKey, saved);
  }

  const g = await getGramJs();
  if (!g) return null;

  try {
    const apiId = Number(process.env.TELEGRAM_API_ID || 2040);
    const apiHash = process.env.TELEGRAM_API_HASH || 'b18441a1ff607e10a989891a5462e627';
    const client = new g.TelegramClient(
      new g.StringSession(candidateToken),
      apiId,
      apiHash,
      {
        connectionRetries: 5,
        deviceModel: 'acc.asis Multi-User Agent',
        systemVersion: 'Windows 11',
        appVersion: '4.16.8 x64',
        langCode: 'en',
        systemLangCode: 'en-US',
      }
    );
    await client.connect();

    // Haqiqatan ham AUTH_KEY tirik ekanligini getMe() orqali tekshiramiz; agar AUTH_KEY_UNREGISTERED bo'lsa darhol tozalaymiz!
    try {
      const me = await client.getMe();
      if (me) {
        const tgId = String(me.id || '').replace(/^-/, '').trim();
        const isAdmin = tgId === ADMIN_TELEGRAM_ID || String(userKey).replace(/^tg_/, '') === ADMIN_TELEGRAM_ID;
        saved.session = {
          ...saved.session,
          telegramId: tgId,
          isAdmin,
          phoneNumber: saved.session?.phoneNumber || (me.phone ? `+${me.phone}` : '2FA Hisob'),
          firstName: [me.firstName, me.lastName].filter(Boolean).join(' ') || 'Profil',
          username: me.username || '',
          twoFactorVerified: true,
        };
        saveUserSession(userKey, saved);
      }
    } catch (authErr) {
      if (isAuthKeyUnregisteredError(authErr)) {
        console.warn(`⚠️ [MTProto | ${userKey}] AUTH_KEY_UNREGISTERED — eski sessiya kaliti Telegram tomonidan bekor qilingan. Tozalanmoqda...`);
        try { await client.disconnect(); } catch {}
        await purgeDeadSessionToken(candidateToken);
        return null;
      }
    }

    userClientsMap.set(userKey, { client, sessionString: candidateToken });
    return client;
  } catch (e) {
    if (isAuthKeyUnregisteredError(e)) {
      await purgeDeadSessionToken(candidateToken);
    }
    console.error(`Restore session note [${userKey}]:`, e.message);
    return null;
  }
}

// 5. Real Text & Monthly Conference Digest Parser
function parseDigestOrMessage(
  text,
  channelHandle = 'ilm_fan_anjumanlar_uz',
  channelTitle = 'Telegram Kanal',
  messageId = 5100,
  enabledModules = {
    events: true,
    conferences: true,
    volunteering: true,
    scholarships: true,
    competitions: true,
  }
) {
  const cleanText = (text || '').trim();
  if (!cleanText || cleanText.length < 30) return [];

  const lower = cleanText.toLowerCase();

  // Monthly Conference Digest List
  const blocks = cleanText
    .split(/(?=(?:^|\n)\s*\d+[\.\)]\s+)/g)
    .map((b) => b.trim())
    .filter((b) => /^\d+[\.\)]\s+/.test(b));

  if (
    enabledModules.conferences &&
    blocks.length >= 2 &&
    (lower.includes('anjuman') || lower.includes('konferensiya') || lower.includes('maqola'))
  ) {
    return blocks.map((block, idx) => {
      const clean = block.replace(/^\d+[\.\)]\s+/, '').trim();
      const title = clean.split('\n')[0].replace(/^[«"']|[»"']$/g, '');
      const bLower = clean.toLowerCase();
      const journal =
        (clean.match(/(?:Jurnal|To['‘]plam)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan';
      const org =
        (clean.match(/(?:Tashkilotchi|OTM|Muassasa)\s*[:\-–]\s*([^\n]+)/i) || [])[1] ||
        channelTitle;
      const deadline =
        (clean.match(/(?:Muddat|Deadline)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan';
      const publish =
        (clean.match(/(?:Nashr|Publish)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan';
      const isFree = bLower.includes('bepul') || bLower.includes('tekin');
      const feeVal =
        (clean.match(/To['‘]lov\s*[:\-–]\s*([^\n]+)/i) || [])[1] || (isFree ? 'Bepul' : 'Pulli');
      const scope = bLower.includes('osiyo')
        ? 'Mintaqaviy (Osiyo)'
        : bLower.includes('xalqaro')
        ? 'Xalqaro'
        : 'Mahalliy';
      const fmt = bLower.includes('avtoreferat')
        ? 'Avtoreferat'
        : bLower.includes('tezis')
        ? 'Tezis'
        : 'Maqola';

      return {
        id: `digest-${channelHandle}-${messageId}-${idx}`,
        moduleId: 'conferences',
        title,
        insight: `${org.trim()} • ${fmt} (${scope}, ${isFree ? 'Tekin' : 'Pulli'})`,
        organizer: org.trim(),
        journalName: journal.trim(),
        submissionType: fmt,
        feeType: isFree ? 'Tekin' : 'Pulli',
        feeAmount: feeVal.trim(),
        scope,
        deadlineFormatted: deadline.trim(),
        publishDate: publish.trim(),
        extractedFromDigest: true,
        daysRemaining: 14 + idx * 5,
        channelHandle,
        channelTitle,
        sourceUrl: `https://t.me/${channelHandle.replace(/^@/, '')}/${messageId}`,
      };
    });
  }

  const lines = cleanText.split('\n').map((l) => l.trim()).filter(Boolean);
  const title = lines[0]?.slice(0, 95) || 'E’lon';
  const insight = lines.slice(1).join(' ').slice(0, 125) || title;
  const deadline =
    (cleanText.match(/(?:Muddat|Deadline|Sana)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan';
  const publish =
    (cleanText.match(/(?:Nashr|Publish)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan';

  if (
    enabledModules.conferences &&
    (lower.includes('anjuman') ||
      lower.includes('konferensiya') ||
      lower.includes('maqola') ||
      lower.includes('tezis') ||
      lower.includes('avtoreferat'))
  ) {
    const journal =
      (cleanText.match(/(?:Jurnal|To['‘]plam)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan';
    const isFree = lower.includes('bepul') || lower.includes('tekin');
    return [
      {
        id: `conf-${channelHandle}-${messageId}`,
        moduleId: 'conferences',
        title,
        insight,
        organizer: channelTitle,
        journalName: journal.trim(),
        submissionType: lower.includes('avtoreferat')
          ? 'Avtoreferat'
          : lower.includes('tezis')
          ? 'Tezis'
          : 'Maqola',
        feeType: isFree ? 'Tekin' : 'Pulli',
        feeAmount: isFree ? 'Bepul' : 'Pulli',
        scope: lower.includes('osiyo')
          ? 'Mintaqaviy (Osiyo)'
          : lower.includes('xalqaro')
          ? 'Xalqaro'
          : 'Mahalliy',
        deadlineFormatted: deadline.trim(),
        publishDate: publish.trim(),
        extractedFromDigest: false,
        daysRemaining: 10,
        channelHandle,
        channelTitle,
        sourceUrl: `https://t.me/${channelHandle.replace(/^@/, '')}/${messageId}`,
      },
    ];
  }

  if (
    enabledModules.volunteering &&
    (lower.includes('volontyor') || lower.includes('volunteer') || lower.includes('ko‘ngilli'))
  ) {
    return [
      {
        id: `vol-${channelHandle}-${messageId}`,
        moduleId: 'volunteering',
        title,
        insight,
        eventDates: deadline.trim(),
        quotaLimit:
          (cleanText.match(/(?:Kvota|O['‘]rin)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan',
        requirements:
          (cleanText.match(/(?:Talablar)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Postda ko‘rsatilgan',
        deadlineFormatted: deadline.trim(),
        daysRemaining: 7,
        channelHandle,
        channelTitle,
        sourceUrl: `https://t.me/${channelHandle.replace(/^@/, '')}/${messageId}`,
      },
    ];
  }

  if (
    enabledModules.scholarships &&
    (lower.includes('stipendiya') ||
      lower.includes('exchange') ||
      lower.includes('scholarship') ||
      lower.includes('grant'))
  ) {
    return [
      {
        id: `sch-${channelHandle}-${messageId}`,
        moduleId: 'scholarships',
        title,
        insight,
        programType: lower.includes('exchange')
          ? 'Exchange'
          : lower.includes('grant')
          ? 'Grant'
          : 'Stipendiya',
        country:
          (cleanText.match(/(?:Davlat|Mamlakat)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Xalqaro',
        stipendAmount:
          (cleanText.match(/(?:Stipendiya|Grant)\s*[:\-–]\s*([^\n]+)/i) || [])[1] ||
          'To‘liq / Qisman',
        requirements:
          (cleanText.match(/(?:Talablar)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Postda ko‘rsatilgan',
        deadlineFormatted: deadline.trim(),
        daysRemaining: 21,
        channelHandle,
        channelTitle,
        sourceUrl: `https://t.me/${channelHandle.replace(/^@/, '')}/${messageId}`,
      },
    ];
  }

  if (
    enabledModules.competitions &&
    (lower.includes('tanlov') || lower.includes('mukofot') || lower.includes('universitet bosqichi'))
  ) {
    return [
      {
        id: `comp-${channelHandle}-${messageId}`,
        moduleId: 'competitions',
        title,
        insight,
        currentStage: lower.includes('respublika')
          ? 'Respublika bosqichi'
          : 'Universitet bosqichi',
        prizePool:
          (cleanText.match(/(?:Mukofot|Sovrin)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan',
        stageOrder:
          (cleanText.match(/(?:Bosqichlar)\s*[:\-–]\s*([^\n]+)/i) || [])[1] ||
          'Universitet bosqichi → Respublika bosqichi',
        requiredDocs:
          (cleanText.match(/(?:Hujjatlar)\s*[:\-–]\s*([^\n]+)/i) || [])[1] ||
          'Postda ko‘rsatilgan',
        deadlineFormatted: deadline.trim(),
        daysRemaining: 14,
        channelHandle,
        channelTitle,
        sourceUrl: `https://t.me/${channelHandle.replace(/^@/, '')}/${messageId}`,
      },
    ];
  }

  if (
    enabledModules.events &&
    (lower.includes('tadbir') ||
      lower.includes('zakovat') ||
      lower.includes('debate') ||
      lower.includes('debat') ||
      lower.includes('seminar') ||
      lower.includes('forum') ||
      lower.includes('hackathon'))
  ) {
    return [
      {
        id: `evt-${channelHandle}-${messageId}`,
        moduleId: 'events',
        category: lower.includes('zakovat')
          ? 'Zakovat'
          : lower.includes('debat')
          ? 'Debate'
          : lower.includes('seminar') || lower.includes('forum')
          ? 'Seminar'
          : 'Tadbir',
        title,
        insight,
        dateFormatted: deadline.trim(),
        location:
          (cleanText.match(/(?:Manzil|Joy|Joyi)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || 'Berilmagan',
        organizer:
          (cleanText.match(/(?:Tashkilotchi)\s*[:\-–]\s*([^\n]+)/i) || [])[1] || channelTitle,
        daysRemaining: 5,
        channelHandle,
        channelTitle,
        sourceUrl: `https://t.me/${channelHandle.replace(/^@/, '')}/${messageId}`,
      },
    ];
  }

  return [];
}

/**
 * Fetches the user's real Telegram Chat Folders (Api.messages.GetDialogFilters)
 * AND scans messages from selected folders (or all channels/groups if 'all' is selected).
 */
async function fetchFoldersAndScanChannels(
  client,
  enabledModules,
  selectedFolderIds = ['all']
) {
  const g = await getGramJs();
  const dialogs = await client.getDialogs({ limit: 70 });
  const channelsAndGroups = dialogs.filter((d) => d.isChannel || d.isGroup);

  // 1. Fetch official Telegram Chat Folders (DialogFilters)
  const folders = [
    {
      id: 'all',
      title: 'Barcha kanallar va guruhlar',
      chatsCount: channelsAndGroups.length,
      peerIds: channelsAndGroups.map((d) => String(d.id || '')),
    },
  ];

  if (g && g.Api && g.Api.messages && g.Api.messages.GetDialogFilters) {
    try {
      const rawFilters = await client.invoke(new g.Api.messages.GetDialogFilters());
      const filterList = Array.isArray(rawFilters)
        ? rawFilters
        : Array.isArray(rawFilters?.filters)
        ? rawFilters.filters
        : [];

      for (const f of filterList) {
        const rawTitle =
          typeof f.title === 'string'
            ? f.title
            : typeof f.title?.text === 'string'
            ? f.title.text
            : null;
        if (!rawTitle) continue;

        const includePeers = Array.isArray(f.includePeers) ? f.includePeers : [];
        const peerIdSet = new Set();
        for (const p of includePeers) {
          if (p.channelId) peerIdSet.add(`-100${String(p.channelId)}`);
          if (p.chatId) peerIdSet.add(`-${String(p.chatId)}`);
          if (p.userId) peerIdSet.add(String(p.userId));
        }

        const matchingDialogs = channelsAndGroups.filter((d) => {
          const dId = String(d.id || '');
          if (peerIdSet.has(dId)) return true;
          if (f.broadcasts && d.isChannel && !d.isGroup) return true;
          if (f.groups && d.isGroup) return true;
          return false;
        });

        folders.push({
          id: `folder_${f.id || rawTitle}`,
          title: rawTitle,
          chatsCount: matchingDialogs.length,
          peerIds: matchingDialogs.map((d) => String(d.id || '')),
        });
      }
    } catch (e) {
      console.log('DialogFilters note:', e.message);
    }
  }

  // Also add individual channels/groups as selectable items if user wants granular folder/chat control
  const publicChannels = channelsAndGroups.filter((d) => d.entity && d.entity.username);
  if (publicChannels.length > 0 && folders.length === 1) {
    folders.push({
      id: 'folder_public_channels',
      title: 'Ommaviy Kanallar',
      chatsCount: publicChannels.length,
      peerIds: publicChannels.map((d) => String(d.id || '')),
    });
  }

  // 2. Determine which dialogs to scan based on selectedFolderIds
  const scanAll =
    !Array.isArray(selectedFolderIds) ||
    selectedFolderIds.length === 0 ||
    selectedFolderIds.includes('all');

  let allowedPeerIds = null;
  if (!scanAll) {
    allowedPeerIds = new Set();
    for (const f of folders) {
      if (selectedFolderIds.includes(f.id)) {
        for (const pid of f.peerIds) allowedPeerIds.add(pid);
      }
    }
  }

  const targetDialogs = scanAll
    ? channelsAndGroups.slice(0, 25)
    : channelsAndGroups.filter((d) => allowedPeerIds.has(String(d.id || ''))).slice(0, 25);

  const extracted = [];
  let totalMessagesRead = 0;

  for (const dialog of targetDialogs) {
    if (!dialog.entity) continue;
    const handle =
      dialog.entity.username ||
      `c/${String(dialog.entity.id || '').replace(/^-100/, '')}`;
    const channelTitle = dialog.title || dialog.entity.title || handle;

    try {
      const messages = await client.getMessages(dialog.entity, { limit: 18 });
      for (const m of messages) {
        if (!m.message || m.message.length < 30) continue;
        // 90 kundan eski postlarni o'qimaymiz
        if (m.date && Date.now() / 1000 - m.date > 90 * 86400) continue;
        totalMessagesRead++;
        const parsed = extractInsights(m.message, handle, channelTitle, m.id, enabledModules);
        if (parsed.length > 0) extracted.push(...parsed);
      }
    } catch {}
  }

  return {
    channelsCount: targetDialogs.length,
    totalChannelsCount: channelsAndGroups.length,
    messagesReadCount: totalMessagesRead,
    folders: folders.map(({ id, title, chatsCount }) => ({ id, title, chatsCount })),
    insights: extracted,
  };
}

// 6. Local & Cloud Multi-User HTTP Server Handler
async function handleRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, X-Acas-Session, X-Acas-User-Key, X-Acas-Secret'
  );
  res.setHeader('Access-Control-Allow-Private-Network', 'true');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url || '/', 'http://localhost:4000');

  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, mode: process.env.RENDER ? 'render-cloud' : 'local-pc', multiUser: true }));
  }

  if (url.pathname === '/api/bot/heartbeat') {
    const alive = Date.now() - lastBotPollAt < 35000;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, botPollingAlive: alive, lastBotPollAt }));
  }

  if (url.pathname === '/api/live-reload') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('data: connected\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (url.pathname === '/acas-logo.svg') {
    const svgPath = path.resolve(process.cwd(), 'public/acas-logo.svg');
    if (fs.existsSync(svgPath)) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return res.end(fs.readFileSync(svgPath));
    }
  }

  if (url.pathname === '/bot-banner.jpg') {
    if (fs.existsSync(bannerDest)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(fs.readFileSync(bannerDest));
    }
  }

  if (url.pathname === '/api/release-animation.gif' && req.method === 'GET') {
    const gifBuf = getReleaseV001GifBuffer();
    res.writeHead(200, {
      'Content-Type': 'image/gif',
      'Cache-Control': 'public, max-age=3600',
    });
    return res.end(gifBuf);
  }

  const readJson = () =>
    new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        try {
          resolve(JSON.parse(body || '{}'));
        } catch {
          resolve({});
        }
      });
    });

  const headerToken = String(req.headers['x-acas-session'] || url.searchParams.get('token') || '').trim();
  const headerUserKey = String(req.headers['x-acas-user-key'] || url.searchParams.get('userKey') || '').trim();
  const headerSecret = String(req.headers['x-acas-secret'] || url.searchParams.get('secret') || '').trim();

  // OCHIQ UMUMIY OQIM (Zero-Login Public Shared Feed — Admin hisobidagi barcha ma'lumotlarni hammaga ko'rsatadi)
  if (url.pathname === '/api/public/feed' && req.method === 'GET') {
    const db = loadAllUsersDb();
    const callerKey = headerUserKey || `anon_${Date.now()}`;
    const savedRec = loadUserSession(callerKey, headerSecret, headerToken);
    const isCallerAdmin = checkIsAdminRecord(callerKey, savedRec);
    const shared = getSharedAdminFeedData(db, { includePrivate: isCallerAdmin });
    const tgId = callerKey.startsWith('tg_') ? callerKey.slice(3) : String(savedRec?.session?.telegramId || '');
    const existedBeforeFeed = hasExistingUserRecord(db, { telegramId: tgId, userKey: callerKey });
    let feedRegEntry = null;
    if (callerKey && !callerKey.startsWith('anon_')) {
      feedRegEntry = upsertUserRegistry(db, {
        userKey: callerKey,
        telegramId: tgId,
        hasUsedMiniApp: true,
        authStatus: isCallerAdmin && savedRec?.sessionString ? 'connected' : 'public_viewer',
        lastSeenAt: Date.now(),
      });
      saveAllUsersDb(db);
      if (!existedBeforeFeed && feedRegEntry) {
        notifyAdminIfNewUser(db, feedRegEntry, { source: tgId ? 'Telegram Mini App' : 'Web Brauzer' }).catch(() => {});
      }
    }
    const canonKey = resolveCanonicalRegistryKey(db, { telegramId: tgId, userKey: callerKey });
    const regPrefs = canonKey && db.userRegistry?.[canonKey]?.savedPrefs ? db.userRegistry[canonKey].savedPrefs : null;
    const savedPrefs = pickNewestSavedPrefs([savedRec, regPrefs]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        authenticated: true,
        publicMode: !isCallerAdmin,
        isAdmin: isCallerAdmin,
        adminConnected: shared.adminConnected,
        isDemoFallback: shared.isDemoFallback,
        userKey: callerKey,
        folders: shared.folders,
        chats: shared.chats,
        insights: shared.insights,
        updatedAt: shared.updatedAt,
        selectedFolderIds: savedPrefs?.selectedFolderIds || ['all'],
        enabledModules: savedPrefs?.enabledModules || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
        uiPrefs: savedPrefs?.uiPrefs || sanitizeUiPrefs(null),
        prefsUpdatedAt: Number(savedPrefs?.prefsUpdatedAt || 0),
        savedReminders: savedRec?.savedReminders || [],
      })
    );
  }

  // KANAL / GURUH / TO'PLAM TAVSIYALARI API
  if (url.pathname === '/api/suggestions' && req.method === 'GET') {
    const db = loadAllUsersDb();
    const callerRecord = loadUserSession(headerUserKey, headerSecret, headerToken);
    const isCallerAdmin = checkIsAdminRecord(headerUserKey, callerRecord);
    const allList = Array.isArray(db.suggestions) ? db.suggestions : [];
    const tgId = String(callerRecord?.session?.telegramId || (headerUserKey.startsWith('tg_') ? headerUserKey.slice(3) : '')).trim();
    const list = isCallerAdmin
      ? allList
      : allList.filter((s) => s && ((headerUserKey && s.userKey === headerUserKey) || (tgId && s.telegramId === tgId)));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, isAdmin: isCallerAdmin, suggestions: list }));
  }

  if (url.pathname === '/api/suggestions' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const saved = loadUserSession(userKey, headerSecret, headerToken);
    const tgBase = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : '';
    const result = await saveAndForwardSuggestion(tgBase, {
      type: body?.type || 'Kanal',
      linkOrHandle: body?.linkOrHandle || '',
      title: body?.title || '',
      note: body?.note || '',
      userKey,
      telegramId: body?.telegramId || saved?.session?.telegramId || '',
      firstName: body?.firstName || saved?.session?.firstName || 'Foydalanuvchi',
      username: body?.username || saved?.session?.username || '',
      source: 'Mini App',
    });
    if (!result.ok) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, suggestion: result.suggestion }));
  }

  if (url.pathname === '/api/suggestions/status' && req.method === 'POST') {
    const body = await readJson();
    const callerKey = String(body?.userKey || headerUserKey || '').trim();
    const callerRecord = loadUserSession(callerKey, headerSecret, headerToken);
    if (!checkIsAdminRecord(callerKey, callerRecord)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Ruxsat rad etildi.' }));
    }
    const sid = String(body?.id || '').trim();
    const nextStatus = ['approved', 'rejected', 'pending'].includes(body?.status) ? body.status : '';
    if (!sid || !nextStatus) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Noto‘g‘ri so‘rov.' }));
    }
    const db = loadAllUsersDb();
    const idx = (db.suggestions || []).findIndex((s) => s && s.id === sid);
    if (idx < 0) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Tavsiya topilmadi.' }));
    }
    db.suggestions[idx] = { ...db.suggestions[idx], status: nextStatus, updatedAt: Date.now() };
    saveAllUsersDb(db);

    const sug = db.suggestions[idx];
    if (nextStatus === 'approved' && BOT_TOKEN && /^\d+$/.test(String(sug.telegramId || ''))) {
      const tgBase = `https://api.telegram.org/bot${BOT_TOKEN}`;
      await tgApiCall(tgBase, 'sendMessage', {
        chat_id: sug.telegramId,
        text: `<b>acc.asis</b>: Tavsiyangiz (<code>${escapeTgHtml(sug.linkOrHandle)}</code>) ko‘rib chiqildi va qo‘shish uchun tasdiqlandi.`,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, suggestion: db.suggestions[idx] }));
  }

  // Check persistent session on page load — Admin keeps live MTProto access; everyone else gets zero-login public feed!
  if (url.pathname === '/api/auth/session' && (req.method === 'GET' || req.method === 'POST')) {
    let userKey = headerUserKey;
    let clientSecret = headerSecret;
    let incomingToken = headerToken;
    let incomingMeta = null;
    let body = {};

    if (req.method === 'POST') {
      body = await readJson();
      if (body?.userKey) userKey = String(body.userKey).trim();
      if (body?.clientSecret) clientSecret = String(body.clientSecret).trim();
      if (body?.sessionString && String(body.sessionString).length > 20) {
        incomingToken = String(body.sessionString).trim();
        incomingMeta = body.session || null;
      }
    }

    // Foydalanuvchining userKey yoki sessionString kaliti bo'yicha sessiyani tekshiramiz va tiklaymiz
    const existingSaved = loadUserSession(userKey, clientSecret, incomingToken);
    if (isDemoTokenOrRecord(incomingToken, existingSaved)) {
      const demo = buildDemoDataset();
      const demoToken = incomingToken.startsWith(DEMO_SESSION_PREFIX)
        ? incomingToken
        : `${DEMO_SESSION_PREFIX}_${userKey || 'demo'}`;
      const baseRec = existingSaved || {};
      const demoSessionObj = {
        telegramId: 'demo_123456789',
        isDemo: true,
        isAdmin: false,
        phoneNumber: DEMO_PHONE_DISPLAY,
        firstName: 'Demo Hisob',
        username: 'acc_asis_demo',
        twoFactorVerified: true,
        connectedChannelsCount: demo.chats.length,
        scannedMessagesCount: 240,
      };
      const incomingTs = Number(body?.prefsUpdatedAt || 0);
      const savedTs = Number(baseRec.prefsUpdatedAt || 0);
      const useIncoming = incomingTs > savedTs;
      const finalFolders =
        useIncoming && Array.isArray(body?.selectedFolderIds) && body.selectedFolderIds.length > 0
          ? body.selectedFolderIds
          : Array.isArray(baseRec.selectedFolderIds) && baseRec.selectedFolderIds.length > 0
          ? baseRec.selectedFolderIds
          : ['all'];
      const finalModules =
        (useIncoming && sanitizeEnabledModules(body?.enabledModules)) ||
        sanitizeEnabledModules(baseRec.enabledModules) || {
          events: true,
          conferences: true,
          volunteering: true,
          scholarships: true,
          competitions: true,
        };
      const finalUiPrefs = sanitizeUiPrefs(useIncoming ? body?.uiPrefs : baseRec.uiPrefs, baseRec.uiPrefs);
      const finalTs = Math.max(incomingTs, savedTs);
      const demoRec = {
        ...baseRec,
        authenticated: true,
        isDemo: true,
        userKey,
        clientSecret: clientSecret || baseRec.clientSecret || `sec_demo_${Date.now()}`,
        sessionString: demoToken,
        session: demoSessionObj,
        folders: demo.folders,
        chats: demo.chats,
        selectedFolderIds: finalFolders,
        enabledModules: finalModules,
        uiPrefs: finalUiPrefs,
        prefsUpdatedAt: finalTs,
        insights: demo.insights,
      };
      if (userKey) saveUserSession(userKey, demoRec);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          authenticated: true,
          isDemo: true,
          isAdmin: false,
          userKey,
          clientSecret: demoRec.clientSecret,
          sessionString: demoToken,
          session: demoSessionObj,
          folders: demo.folders,
          chats: demo.chats,
          selectedFolderIds: finalFolders,
          enabledModules: finalModules,
          uiPrefs: finalUiPrefs,
          prefsUpdatedAt: finalTs,
          insights: demo.insights,
          savedReminders: baseRec.savedReminders || [],
        })
      );
    }
    if ((!existingSaved || !existingSaved.sessionString) && incomingToken.length > 20 && userKey) {
      saveUserSession(userKey, {
        authenticated: true,
        userKey,
        clientSecret: clientSecret || `sec_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        sessionString: incomingToken,
        session: body.session || { phoneNumber: 'Ulangan hisob', firstName: 'Profil', twoFactorVerified: true },
        folders: body.folders || [],
        chats: body.chats || [],
        selectedFolderIds: body.selectedFolderIds || ['all'],
        enabledModules: sanitizeEnabledModules(body.enabledModules) || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
        uiPrefs: sanitizeUiPrefs(body.uiPrefs),
        prefsUpdatedAt: Number(body.prefsUpdatedAt || 0),
        insights: body.insights || [],
      });
    }

    const isCallerAdminInit = checkIsAdminRecord(userKey, existingSaved);
    if (!isCallerAdminInit) {
      const pubDb = loadAllUsersDb();
      const shared = getSharedAdminFeedData(pubDb, { includePrivate: false });
      const tgIdPub = userKey.startsWith('tg_') ? userKey.slice(3) : '';
      const canonPub = resolveCanonicalRegistryKey(pubDb, { telegramId: tgIdPub, userKey });
      const existedBeforePub = hasExistingUserRecord(pubDb, { telegramId: tgIdPub, userKey });
      let pubRegEntry = null;
      if (userKey && !userKey.startsWith('anon_')) {
        pubRegEntry = upsertUserRegistry(pubDb, {
          userKey,
          telegramId: tgIdPub,
          firstName: body?.firstName || '',
          username: body?.username || '',
          hasUsedMiniApp: true,
          authStatus: 'public_viewer',
          lastSeenAt: Date.now(),
        });
      }
      const regPrefsPub = canonPub && pubDb.userRegistry?.[canonPub]?.savedPrefs ? pubDb.userRegistry[canonPub].savedPrefs : null;
      const incomingTsPub = Number(body?.prefsUpdatedAt || 0);
      const regTsPub = Number(regPrefsPub?.prefsUpdatedAt || 0);
      const hasIncPub =
        Array.isArray(body?.selectedFolderIds) ||
        Boolean(sanitizeEnabledModules(body?.enabledModules)) ||
        Boolean(body?.uiPrefs && typeof body.uiPrefs === 'object');
      let finalPubPrefs = regPrefsPub;
      if (hasIncPub && incomingTsPub > regTsPub) {
        finalPubPrefs = persistUserPreferences(pubDb, {
          userKey,
          telegramId: tgIdPub,
          selectedFolderIds: body?.selectedFolderIds,
          enabledModules: body?.enabledModules,
          uiPrefs: body?.uiPrefs,
          prefsUpdatedAt: incomingTsPub,
        });
      }
      saveAllUsersDb(pubDb);
      if (!existedBeforePub && pubRegEntry) {
        notifyAdminIfNewUser(pubDb, pubRegEntry, { source: tgIdPub ? 'Telegram Mini App' : 'Web Brauzer' }).catch(() => {});
      }
      const savedPubRec = pubDb.users?.[userKey] || pubDb.users?.[`tg_${tgIdPub}`] || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          authenticated: true,
          publicMode: true,
          isAdmin: false,
          adminConnected: shared.adminConnected,
          isDemoFallback: shared.isDemoFallback,
          userKey,
          folders: shared.folders,
          chats: shared.chats,
          insights: shared.insights,
          updatedAt: shared.updatedAt,
          selectedFolderIds: finalPubPrefs?.selectedFolderIds || ['all'],
          enabledModules: finalPubPrefs?.enabledModules || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
          uiPrefs: sanitizeUiPrefs(finalPubPrefs?.uiPrefs),
          prefsUpdatedAt: Number(finalPubPrefs?.prefsUpdatedAt || 0),
          savedReminders: savedPubRec?.savedReminders || [],
        })
      );
    }

    const client = await getOrRestoreAuthenticatedClient(userKey, clientSecret, incomingToken, incomingMeta);
    let saved = loadUserSession(userKey, clientSecret, incomingToken);

    if (!saved || !saved.sessionString) {
      const admDb = loadAllUsersDb();
      const sharedAdm = getSharedAdminFeedData(admDb, { includePrivate: true });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          authenticated: true,
          publicMode: false,
          isAdmin: true,
          adminConnected: sharedAdm.adminConnected,
          userKey,
          folders: sharedAdm.folders,
          chats: sharedAdm.chats,
          insights: sharedAdm.insights,
          updatedAt: sharedAdm.updatedAt,
          selectedFolderIds: ['all'],
          enabledModules: { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
          uiPrefs: sanitizeUiPrefs(null),
          prefsUpdatedAt: 0,
          savedReminders: [],
        })
      );
    }

    // Mijozdagi va serverdagi/registrydagi preference'larni prefsUpdatedAt bo'yicha solishtirib eng yangisini saqlaymiz
    const prefsDb = loadAllUsersDb();
    const regKey = resolveCanonicalRegistryKey(prefsDb, {
      telegramId: saved.session?.telegramId || '',
      phoneNumber: saved.session?.phoneNumber || '',
      userKey,
    });
    const regPrefs = regKey && prefsDb.userRegistry?.[regKey]?.savedPrefs ? prefsDb.userRegistry[regKey].savedPrefs : null;
    const incomingTs = Number(body?.prefsUpdatedAt || 0);
    const savedTs = Number(saved.prefsUpdatedAt || 0);
    const regTs = Number(regPrefs?.prefsUpdatedAt || 0);
    const hasIncomingPrefs =
      Array.isArray(body?.selectedFolderIds) ||
      Boolean(sanitizeEnabledModules(body?.enabledModules)) ||
      Boolean(body?.uiPrefs && typeof body.uiPrefs === 'object');

    if (hasIncomingPrefs && incomingTs > Math.max(savedTs, regTs)) {
      const mergedPrefs = persistUserPreferences(prefsDb, {
        userKey,
        telegramId: saved.session?.telegramId || '',
        selectedFolderIds: body.selectedFolderIds,
        enabledModules: body.enabledModules,
        uiPrefs: body.uiPrefs,
        prefsUpdatedAt: incomingTs,
      });
      saveAllUsersDb(prefsDb);
      if (mergedPrefs) {
        saved = { ...saved, ...mergedPrefs };
      }
    } else if (regTs > savedTs && regPrefs) {
      const mergedPrefs = persistUserPreferences(prefsDb, {
        userKey,
        telegramId: saved.session?.telegramId || '',
        ...regPrefs,
        prefsUpdatedAt: regTs,
      });
      saveAllUsersDb(prefsDb);
      if (mergedPrefs) {
        saved = { ...saved, ...mergedPrefs };
      }
    }

    let folders = saved.folders || [];
    let chats = saved.chats || [];
    if (client) {
      try {
        const fd = await fetchFolderData(client, false, userKey);
        if (fd && fd.dialogs && fd.dialogs.length > 0) {
          folders = publicFolders(fd);
          chats = fd.chats;
          saveUserSession(userKey, {
            ...saved,
            folders,
            chats,
          });
        }
      } catch {}
    }

    const isAdmin = checkIsAdminRecord(userKey, saved);
    if (saved.session) saved.session.isAdmin = isAdmin;

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        authenticated: true,
        isAdmin,
        userKey,
        clientSecret: saved.clientSecret,
        sessionString: saved.sessionString,
        session: saved.session,
        folders,
        chats,
        selectedFolderIds: saved.selectedFolderIds || ['all'],
        enabledModules: sanitizeEnabledModules(saved.enabledModules) || { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true },
        uiPrefs: sanitizeUiPrefs(saved.uiPrefs),
        prefsUpdatedAt: Number(saved.prefsUpdatedAt || 0),
        insights: saved.insights || [],
        savedReminders: saved.savedReminders || [],
      })
    );
  }

  // ADMIN ANALYTICS & VISUALIZATION ENDPOINT — STRICTLY FOR ADMIN ID 8004724563 ONLY!
  if (url.pathname === '/api/admin/stats' && req.method === 'GET') {
    const callerRecord = loadUserSession(headerUserKey, headerSecret, headerToken);
    const isCallerAdmin = checkIsAdminRecord(headerUserKey, callerRecord);

    if (!isCallerAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: false,
          message: 'Ruxsat rad etildi. Ushbu bo‘lim faqat Admin (ID: 8004724563) uchun.',
        })
      );
    }

    const db = loadAllUsersDb();
    const userRecords = Object.values(db.users || {}).filter((u) => u && u.session);
    const botVisitorRecords = Object.values(db.botVisitors || {});
    const now = Date.now();

    // Barcha manbalardan (userRegistry + users + botVisitors) yagona deduplikatsiyalangan UMUMIY foydalanuvchilar bazasini yig'amiz!
    const workingDb = {
      ...db,
      userRegistry: JSON.parse(JSON.stringify(db.userRegistry || {})),
    };
    let registryHydrated = false;

    for (const u of userRecords) {
      const s = u.session || {};
      const resEntry = upsertUserRegistry(workingDb, {
        userKey: u.userKey,
        telegramId: s.telegramId || '',
        phoneNumber: s.phoneNumber || '',
        firstName: s.firstName || '',
        username: s.username || '',
        hasUsedMiniApp: true,
        authStatus: 'connected',
        channelsCount: (u.chats || []).length || s.connectedChannelsCount || 0,
        foldersCount: (u.folders || []).length || 0,
        insightsCount: Array.isArray(u.insights) ? u.insights.length : 0,
        savedRemindersCount: Array.isArray(u.savedReminders) ? u.savedReminders.length : 0,
        firstSeenAt: u.createdAt || now,
        lastSeenAt: u.updatedAt || u.createdAt || now,
      });
      if (resEntry && !db.userRegistry?.[resEntry.canonicalId]) registryHydrated = true;
    }

    for (const bv of botVisitorRecords) {
      const resEntry = upsertUserRegistry(workingDb, {
        telegramId: bv.telegramId || '',
        userKey: bv.telegramId ? `tg_${bv.telegramId}` : '',
        firstName: bv.firstName || '',
        username: bv.username || '',
        hasUsedBot: true,
        authStatus: 'bot_only',
        firstSeenAt: bv.firstSeenAt || now,
        lastSeenAt: bv.lastSeenAt || bv.firstSeenAt || now,
      });
      if (resEntry) {
        resEntry.botStartsCount = Math.max(resEntry.botStartsCount || 0, Number(bv.startsCount || 1));
        if (!db.userRegistry?.[resEntry.canonicalId]) registryHydrated = true;
      }
    }

    if (registryHydrated) {
      db.userRegistry = workingDb.userRegistry;
      saveAllUsersDb(db);
    }

    // Jonli MTProto online sessiyalarini (userKey, tg_<id> va sessionString bo'yicha) aniq tekshiramiz
    const onlineTokens = new Set();
    const onlineKeys = new Set();
    for (const [k, conn] of userClientsMap.entries()) {
      onlineKeys.add(k);
      if (conn?.sessionString) onlineTokens.add(conn.sessionString);
    }

    let totalChannels = 0;
    let totalMessagesScanned = 0;
    let totalInsightsFound = 0;
    let totalScansRun = 0;
    let scanSpeedSum = 0;
    let scanSpeedCount = 0;
    let active24hUsers = 0;
    let active7dUsers = 0;
    let onlineSessionsCount = 0;
    let connectedActiveCount = 0;
    let miniAppUsersCount = 0;
    let botOnlyUsersCount = 0;
    let loggedOutCount = 0;
    let sumAppOpens = 0;
    let sumBotStarts = 0;
    let sumPostClicks = 0;
    let sumSearches = 0;
    let sumSavedReminders = 0;

    const moduleCounts = {
      events: 0,
      conferences: 0,
      volunteering: 0,
      scholarships: 0,
      competitions: 0,
    };
    const moduleEnabledByUsers = {
      events: 0,
      conferences: 0,
      volunteering: 0,
      scholarships: 0,
      competitions: 0,
    };
    const moduleEngagementMap = {
      events: Number(db.analytics?.moduleEngagement?.events || 0),
      conferences: Number(db.analytics?.moduleEngagement?.conferences || 0),
      volunteering: Number(db.analytics?.moduleEngagement?.volunteering || 0),
      scholarships: Number(db.analytics?.moduleEngagement?.scholarships || 0),
      competitions: Number(db.analytics?.moduleEngagement?.competitions || 0),
    };
    const MODULE_LABELS = {
      events: 'Tadbirlar',
      conferences: 'Ilmiy & Maqola',
      volunteering: 'Volontyorlik',
      scholarships: 'Stipendiya & Exchange',
      competitions: 'Musobaqa & Tanlov',
    };
    const channelStatsMap = new Map();

    // Active db.users ichidagi kanallar va e'lonlar statistikasini yig'amiz (telegramId bo'yicha deduplikatsiya qilib)
    const activeByCanon = new Map();
    const countedInsightUsers = new Set();
    for (const u of userRecords) {
      const s = u.session || {};
      const cKey = resolveCanonicalRegistryKey(workingDb, {
        telegramId: s.telegramId || '',
        phoneNumber: s.phoneNumber || '',
        userKey: u.userKey,
      });
      if (cKey && !activeByCanon.has(cKey)) {
        activeByCanon.set(cKey, u);
      }
      if (!cKey || countedInsightUsers.has(cKey)) continue;
      countedInsightUsers.add(cKey);

      const ins = Array.isArray(u.insights) ? u.insights : [];
      totalInsightsFound += ins.length;
      for (const item of ins) {
        if (item?.moduleId && moduleCounts[item.moduleId] !== undefined) {
          moduleCounts[item.moduleId]++;
        }
        const h = item?.channelHandle || 'canal';
        const prevCh = channelStatsMap.get(h) || {
          handle: h,
          title: item?.channelTitle || h,
          count: 0,
        };
        prevCh.count++;
        channelStatsMap.set(h, prevCh);
      }
    }

    const usersList = Object.values(workingDb.userRegistry || {})
      .map((reg) => {
        const tgId = String(reg.telegramId || '').trim();
        const bv = tgId ? db.botVisitors?.[tgId] : null;
        const activeRec = activeByCanon.get(reg.canonicalId) || null;
        const s = activeRec?.session || {};

        const userKeys = Array.isArray(reg.userKeys) ? reg.userKeys : [];
        const isOnline =
          userKeys.some((k) => onlineKeys.has(k)) ||
          (tgId && onlineKeys.has(`tg_${tgId}`)) ||
          (activeRec?.sessionString && onlineTokens.has(activeRec.sessionString));

        const chCount = (activeRec?.chats || []).length || s.connectedChannelsCount || reg.channelsCount || 0;
        const fldCount = (activeRec?.folders || []).length || reg.foldersCount || 0;
        const insCount = Array.isArray(activeRec?.insights) ? activeRec.insights.length : reg.insightsCount || 0;
        const msgCount = Math.max(Number(s.scannedMessagesCount || 0), Number(reg.totalMessagesRead || 0));
        const scansCount = Math.max(Number(activeRec?.scansCount || 0), Number(reg.totalScans || 0), insCount > 0 ? 1 : 0);
        const lastScanMs = activeRec?.lastScanElapsedMs || reg.lastScanMs || 0;
        const firstSeenAt = Math.min(reg.firstSeenAt || now, bv?.firstSeenAt || now, activeRec?.createdAt || now);
        const lastSeenAt = Math.max(reg.lastSeenAt || 0, bv?.lastSeenAt || 0, activeRec?.updatedAt || 0);
        const hasBot = Boolean(reg.hasUsedBot || bv);
        const hasMiniApp = Boolean(reg.hasUsedMiniApp || activeRec);
        const botStartsCount = Math.max(Number(reg.botStartsCount || 0), Number(bv?.startsCount || 0));
        const appOpensCount = Number(reg.appOpensCount || (hasMiniApp ? 1 : 0));
        const postClicksCount = Number(reg.postClicksCount || 0);
        const searchesCount = Number(reg.searchesCount || 0);
        const totalVisits = appOpensCount + botStartsCount;
        const savedRemindersCount = Math.max(
          Array.isArray(activeRec?.savedReminders) ? activeRec.savedReminders.length : 0,
          Number(reg.savedRemindersCount || 0)
        );
        const authStatus = activeRec ? 'connected' : reg.authStatus || (hasBot ? 'bot_only' : 'logged_out');
        const sourceLabel = hasBot && hasMiniApp ? 'Bot + Mini App' : hasMiniApp ? 'Mini App' : 'Faqat Bot';

        const em = sanitizeEnabledModules(reg.savedPrefs?.enabledModules || activeRec?.enabledModules) || {
          events: true,
          conferences: true,
          volunteering: true,
          scholarships: true,
          competitions: true,
        };
        if (hasMiniApp) {
          for (const mk of Object.keys(moduleEnabledByUsers)) {
            if (em[mk]) moduleEnabledByUsers[mk]++;
          }
        }
        const enabledModulesList = Object.keys(MODULE_LABELS).filter((mk) => em[mk]).map((mk) => MODULE_LABELS[mk]);

        const modClicksObj = {};
        let topModId = '';
        let topModCount = 0;
        for (const mk of Object.keys(MODULE_LABELS)) {
          const val = Number(reg.moduleClicks?.[mk] || 0);
          modClicksObj[mk] = val;
          if (val > topModCount) {
            topModCount = val;
            topModId = mk;
          }
        }

        const userTopChannels = Object.entries(reg.channelClicks || {})
          .map(([handle, info]) => ({
            handle,
            title: info?.title || handle,
            count: Number(info?.count || 0),
          }))
          .filter((x) => x.count > 0)
          .sort((a, b) => b.count - a.count)
          .slice(0, 5);

        if (isOnline) onlineSessionsCount++;
        if (authStatus === 'connected') connectedActiveCount++;
        else if (authStatus === 'logged_out' || authStatus === 'session_expired') loggedOutCount++;
        if (hasMiniApp) miniAppUsersCount++;
        if (hasBot && !hasMiniApp) botOnlyUsersCount++;
        if (now - lastSeenAt <= 86400 * 1000) active24hUsers++;
        if (now - lastSeenAt <= 7 * 86400 * 1000) active7dUsers++;

        sumAppOpens += appOpensCount;
        sumBotStarts += botStartsCount;
        sumPostClicks += postClicksCount;
        sumSearches += searchesCount;
        sumSavedReminders += savedRemindersCount;
        totalChannels += chCount;
        totalMessagesScanned += msgCount;
        totalScansRun += scansCount;
        if (lastScanMs > 0) {
          scanSpeedSum += lastScanMs;
          scanSpeedCount++;
        }

        return {
          canonicalId: reg.canonicalId,
          userKey: activeRec?.userKey || userKeys[0] || reg.canonicalId,
          telegramId: tgId,
          firstName: isMeaningfulName(s.firstName) ? s.firstName : isMeaningfulName(bv?.firstName) ? bv.firstName : reg.firstName || 'Foydalanuvchi',
          username: s.username || reg.username || bv?.username || '',
          phoneNumber: s.phoneNumber || reg.phoneNumber || '',
          authStatus,
          sourceLabel,
          hasUsedBot: hasBot,
          hasUsedMiniApp: hasMiniApp,
          channelsCount: chCount,
          foldersCount: fldCount,
          messagesRead: msgCount,
          insightsCount: insCount,
          scansCount,
          botStartsCount,
          appOpensCount,
          totalVisits,
          postClicksCount,
          searchesCount,
          savedRemindersCount,
          moduleClicks: modClicksObj,
          topModule: topModId ? { id: topModId, title: MODULE_LABELS[topModId], count: topModCount } : null,
          enabledModulesList,
          topChannels: userTopChannels,
          recentSearches: Array.isArray(reg.recentSearches) ? reg.recentSearches.slice(0, 6) : [],
          lastScanMs,
          firstSeenAt,
          updatedAt: lastSeenAt,
          isOnline: Boolean(isOnline),
          isAdmin: Boolean(reg.isAdmin || tgId === ADMIN_TELEGRAM_ID),
        };
      })
      .sort((a, b) => Number(b.isOnline) - Number(a.isOnline) || b.updatedAt - a.updatedAt);

    const allTimeScans = Math.max(Number(db.allTimeTotals?.scans || 0), totalScansRun);
    const allTimeMessages = Math.max(Number(db.allTimeTotals?.messagesRead || 0), totalMessagesScanned);
    const allTimeInsights = Math.max(Number(db.allTimeTotals?.insightsFound || 0), totalInsightsFound);

    // 7-day activity series for visual SVG chart
    const dailySeries = [];
    const uzDayNames = ['Yak', 'Dush', 'Sesh', 'Chor', 'Pay', 'Jum', 'Shan'];
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(now - i * 86400 * 1000);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      const dKey = `${y}-${m}-${day}`;
      const rec = db.dailyActivity?.[dKey] || {};
      const isToday = i === 0;
      dailySeries.push({
        date: dKey,
        label: `${uzDayNames[dt.getDay()]} (${day}.${m})`,
        activeUsers: Array.isArray(rec.activeUserKeys)
          ? Math.max(rec.activeUserKeys.length, isToday ? active24hUsers : 0)
          : isToday
          ? active24hUsers
          : 0,
        appOpens: Number(rec.appOpens || 0),
        postClicks: Number(rec.postClicks || 0),
        searches: Number(rec.searches || 0),
        scans: rec.scans || (isToday ? allTimeScans : 0),
        messagesRead: rec.messagesRead || (isToday ? allTimeMessages : 0),
        insightsFound: rec.insightsFound || (isToday ? allTimeInsights : 0),
      });
    }

    const totalModEngagement = Object.values(moduleEngagementMap).reduce((a, b) => a + b, 0);
    const moduleBreakdown = Object.keys(MODULE_LABELS).map((id) => {
      const cnt = moduleCounts[id] || 0;
      const pct = totalInsightsFound > 0 ? Math.round((cnt / totalInsightsFound) * 100) : 0;
      const eng = moduleEngagementMap[id] || 0;
      const engPct = totalModEngagement > 0 ? Math.round((eng / totalModEngagement) * 100) : 0;
      const interestedUsers = usersList
        .filter((u) => Number(u.moduleClicks?.[id] || 0) > 0)
        .sort((a, b) => Number(b.moduleClicks?.[id] || 0) - Number(a.moduleClicks?.[id] || 0))
        .slice(0, 5)
        .map((u) => ({
          name: u.firstName,
          username: u.username,
          count: Number(u.moduleClicks?.[id] || 0),
        }));
      return {
        id,
        title: MODULE_LABELS[id],
        count: cnt,
        pct,
        engagementCount: eng,
        engagementPct: engPct,
        enabledUsers: moduleEnabledByUsers[id] || 0,
        interestedUsers,
      };
    });

    const totalAllPostClicks = Math.max(Number(db.analytics?.totalPostClicks || 0), sumPostClicks);
    const topClickedChannels = Object.values(db.analytics?.channelClicks || {})
      .filter((c) => c && Number(c.clicks || 0) > 0)
      .sort((a, b) => Number(b.clicks || 0) - Number(a.clicks || 0))
      .slice(0, 10)
      .map((c) => ({
        handle: c.handle,
        title: c.title || c.handle,
        clicks: Number(c.clicks || 0),
        uniqueUsersCount: Array.isArray(c.uniqueUsers) ? c.uniqueUsers.length : 1,
        pct: totalAllPostClicks > 0 ? Math.round((Number(c.clicks || 0) / totalAllPostClicks) * 100) : 0,
      }));

    const topClickedPosts = Object.values(db.analytics?.postClicks || {})
      .filter((p) => p && Number(p.clicks || 0) > 0)
      .sort((a, b) => Number(b.clicks || 0) - Number(a.clicks || 0))
      .slice(0, 6);

    const topSearchTerms = Object.values(db.analytics?.searchTerms || {})
      .filter((t) => t && Number(t.count || 0) > 0)
      .sort((a, b) => Number(b.count || 0) - Number(a.count || 0))
      .slice(0, 10);

    const topChannels = Array.from(channelStatsMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map((c) => ({
        ...c,
        pct: totalInsightsFound > 0 ? Math.round((c.count / totalInsightsFound) * 100) : 0,
      }));

    const memMb = Math.round((process.memoryUsage().rss || 0) / (1024 * 1024));
    const totalSuggestions = Array.isArray(db.suggestions) ? db.suggestions.length : 0;
    const totalContactThreads = Object.keys(db.contactThreads || {}).length;

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        adminId: ADMIN_TELEGRAM_ID,
        generatedAt: now,
        kpis: {
          totalAllTimeUsers: usersList.length,
          totalConnectedUsers: connectedActiveCount,
          onlineSessionsCount,
          miniAppUsersCount,
          botOnlyUsersCount,
          loggedOutCount,
          active24hUsers: Math.max(active24hUsers, onlineSessionsCount),
          active7dUsers: Math.max(active7dUsers, active24hUsers),
          botVisitorsCount: Math.max(botVisitorRecords.length, usersList.filter((u) => u.hasUsedBot).length),
          totalAppOpens: Math.max(Number(db.analytics?.totalAppOpens || 0), sumAppOpens),
          totalBotStarts: sumBotStarts,
          totalPostClicks: totalAllPostClicks,
          totalSearches: Math.max(Number(db.analytics?.totalSearches || 0), sumSearches),
          totalSavedReminders: sumSavedReminders,
          totalSuggestions,
          totalContactThreads,
          totalChannels,
          totalMessagesScanned: allTimeMessages,
          totalInsightsFound: allTimeInsights,
          totalScansRun: allTimeScans,
          avgScanSpeedMs: scanSpeedCount > 0 ? Math.round(scanSpeedSum / scanSpeedCount) : 950,
          serverUptimeSec: Math.round((now - SERVER_STARTED_AT) / 1000),
          memoryMb: memMb,
        },
        moduleBreakdown,
        dailySeries,
        topChannels,
        topClickedChannels,
        topClickedPosts,
        topSearchTerms,
        usersList,
      })
    );
  }

  // Explicit Log Out endpoint — FAQAT shu foydalanuvchining o'z hisobidan chiqadi!
  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const sessionString = String(body?.sessionString || headerToken || '').trim();
    const telegramId = String(body?.telegramId || '').replace(/^tg_/, '').trim();
    const dbCheck = loadAllUsersDb();
    if (isDemoTokenOrRecord(sessionString, userKey ? dbCheck.users?.[userKey] : null)) {
      clearUserSession(userKey, { sessionString, telegramId });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, message: 'Demo hisobdan chiqildi.' }));
    }
    const g = await getGramJs();

    const db = loadAllUsersDb();
    const matchedKeys = new Set();
    if (userKey) matchedKeys.add(userKey);
    if (telegramId) matchedKeys.add(`tg_${telegramId}`);

    for (const [uk, rec] of Object.entries(db.users || {})) {
      if (!rec) continue;
      const recTgId = String(rec.session?.telegramId || '');
      if (
        matchedKeys.has(uk) ||
        (telegramId && recTgId === telegramId) ||
        (sessionString && rec.sessionString === sessionString) ||
        !process.env.RENDER
      ) {
        matchedKeys.add(uk);
      }
    }

    for (const uk of matchedKeys) {
      try {
        const conn = userClientsMap.get(uk);
        if (conn && conn.client) {
          if (conn.sessionString) revokedTokensSet.add(conn.sessionString);
          if (g && g.Api && g.Api.auth && g.Api.auth.LogOut) {
            await conn.client.invoke(new g.Api.auth.LogOut()).catch(() => {});
          }
          await conn.client.disconnect().catch(() => {});
        }
        userClientsMap.delete(uk);
      } catch {}
      clearUserMemoryCaches(uk);
    }

    if (sessionString) revokedTokensSet.add(sessionString);
    clearUserSession(userKey, { sessionString, telegramId });
    console.log(`🔒 [Log Out] Foydalanuvchi (${userKey}${telegramId ? `, tg_${telegramId}` : ''}) o‘z xohishi bilan hisobdan chiqdi.`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, message: 'Hisobdan muvaffaqiyatli chiqildi.' }));
  }

  // KALENDAR VA ESLATMALAR SAVATI: Saqlash (Sync) va Telegramga Eslatma Yuborish (Notify)
  if (url.pathname === '/api/reminders/sync' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const tgId = String(body?.telegramId || '').replace(/^tg_/, '').trim();
    const savedReminders = Array.isArray(body?.savedReminders) ? body.savedReminders.slice(0, 120) : [];

    const db = loadAllUsersDb();
    if (userKey && db.users[userKey]) {
      db.users[userKey].savedReminders = savedReminders;
      db.users[userKey].updatedAt = Date.now();
    }
    if (tgId && db.users[`tg_${tgId}`]) {
      db.users[`tg_${tgId}`].savedReminders = savedReminders;
      db.users[`tg_${tgId}`].updatedAt = Date.now();
    }
    saveAllUsersDb(db);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, count: savedReminders.length }));
  }

  // FOYDALANUVCHI SOZLAMALARI (Papka, Bo'lim, Tab, Vaqt va Subfiltrlar) — har kirishda saqlanib qolishi uchun!
  if (url.pathname === '/api/preferences' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const saved = loadUserSession(userKey, headerSecret, headerToken);
    const tgId = String(body?.telegramId || saved?.session?.telegramId || '')
      .replace(/^tg_/, '')
      .trim();

    const db = loadAllUsersDb();
    const savedPrefs = persistUserPreferences(db, {
      userKey,
      telegramId: tgId,
      selectedFolderIds: body?.selectedFolderIds,
      enabledModules: body?.enabledModules,
      uiPrefs: body?.uiPrefs,
      prefsUpdatedAt: body?.prefsUpdatedAt || Date.now(),
    });
    saveAllUsersDb(db);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, ...savedPrefs }));
  }

  // ANALITIKA HODISALARI (Kirishlar, Bo'lim qiziqishlari, Kanal/Post clicklari, Qidiruvlar)
  if (url.pathname === '/api/analytics/event' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const saved = loadUserSession(userKey, headerSecret, headerToken);
    const tgId = String(body?.telegramId || saved?.session?.telegramId || (userKey.startsWith('tg_') ? userKey.slice(3) : ''))
      .replace(/^tg_/, '')
      .trim();

    const db = loadAllUsersDb();
    const existedBeforeEv = hasExistingUserRecord(db, { telegramId: tgId, userKey });
    const evRegEntry = recordAnalyticsEvent(db, {
      ...body,
      userKey,
      telegramId: tgId,
      firstName: body?.firstName || saved?.session?.firstName || '',
      username: body?.username || saved?.session?.username || '',
    });
    saveAllUsersDb(db);
    if (!existedBeforeEv && evRegEntry) {
      notifyAdminIfNewUser(db, evRegEntry, { source: tgId ? 'Telegram Mini App' : 'Web Brauzer' }).catch(() => {});
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }

  // ALOQA (CONTACT CHAT): Foydalanuvchi <-> Muallif (Admin ID: 8004724563)
  if (url.pathname === '/api/contact/messages' && req.method === 'GET') {
    const callerRecord = loadUserSession(headerUserKey, headerSecret, headerToken);
    const isCallerAdmin = checkIsAdminRecord(headerUserKey, callerRecord);
    const db = loadAllUsersDb();

    if (isCallerAdmin) {
      const threads = Object.values(db.contactThreads || {})
        .filter((t) => t && Array.isArray(t.messages) && t.messages.length > 0)
        .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
      const unreadCount = threads.reduce((acc, t) => acc + Number(t.unreadForAdmin || 0), 0);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, isAdmin: true, totalThreads: threads.length, unreadCount, threads }));
    }

    const tgId = String(callerRecord?.session?.telegramId || (headerUserKey.startsWith('tg_') ? headerUserKey.slice(3) : ''))
      .replace(/^tg_/, '')
      .trim();
    const threadId = /^\d+$/.test(tgId) ? `tg_${tgId}` : headerUserKey;
    const thread = db.contactThreads?.[threadId] || null;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        isAdmin: false,
        threadId,
        messages: Array.isArray(thread?.messages) ? thread.messages : [],
      })
    );
  }

  if (url.pathname === '/api/contact/send' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const saved = loadUserSession(userKey, headerSecret, headerToken);
    const text = String(body?.text || '').trim();
    if (!text) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Xabar matnini kiriting.' }));
    }
    const tgBase = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : '';
    const result = await saveAndForwardContactMessage(tgBase, {
      userKey,
      telegramId: body?.telegramId || saved?.session?.telegramId || '',
      firstName: body?.firstName || saved?.session?.firstName || 'Foydalanuvchi',
      username: body?.username || saved?.session?.username || '',
      phoneNumber: body?.phoneNumber || saved?.session?.phoneNumber || '',
      text,
      source: body?.source === 'Bot' ? 'Bot' : 'Mini App',
      skipTelegramForward: Boolean(body?.skipTelegramForward),
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        threadId: result?.threadId || '',
        message: result?.message || null,
        messages: result?.thread?.messages || [],
      })
    );
  }

  if (url.pathname === '/api/contact/reply' && req.method === 'POST') {
    const body = await readJson();
    const callerKey = String(body?.userKey || headerUserKey || '').trim();
    const callerRecord = loadUserSession(callerKey, headerSecret, headerToken);
    if (!checkIsAdminRecord(callerKey, callerRecord)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Ruxsat rad etildi.' }));
    }
    const tgBase = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : '';
    const resReply = await deliverAdminContactReply(tgBase, {
      threadId: body?.threadId,
      text: body?.text,
    });
    if (!resReply.ok) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(resReply));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(resReply));
  }

  if (url.pathname === '/api/reminders/notify' && req.method === 'POST') {
    const body = await readJson();
    const userKey = String(body?.userKey || headerUserKey || '').trim();
    const saved = loadUserSession(userKey, headerSecret, headerToken);
    const rawChatId = String(
      body?.telegramId ||
        saved?.session?.telegramId ||
        (userKey.startsWith('tg_') ? userKey.slice(3) : '') ||
        (!process.env.RENDER ? ADMIN_TELEGRAM_ID : '')
    ).trim();

    const items = Array.isArray(body?.items) ? body.items.slice(0, 10) : [];
    if (!rawChatId || !/^\d+$/.test(rawChatId)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: false,
          message: 'Telegram chat ID aniqlanmadi. Ilovani Telegram bot (@accass_agent) ichidan oching.',
        })
      );
    }
    if (items.length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Yuborish uchun tadbir tanlanmadi.' }));
    }

    const esc = (s) => String(s || '').replace(/[<>&]/g, '');
    const lines = items.map((it, idx) => {
      const dateStr = esc(it.humanDateLabel || it.dateFormatted || it.deadlineFormatted || it.targetDateKey || 'Yaqinda');
      const rem = typeof it.daysRemaining === 'number' ? ` (${it.daysRemaining === 0 ? 'Bugun' : `${it.daysRemaining} kun qoldi`})` : '';
      const ch = it.channelHandle ? ` • @${esc(it.channelHandle)}` : '';
      return `${idx + 1}. <b>${esc(it.title)}</b>\n   Sana: <b>${dateStr}</b>${rem}${ch}${it.sourceUrl ? `\n   Manba: ${esc(it.sourceUrl)}` : ''}`;
    });

    const msgText = [
      `<b>acc.asis — Tadbir Eslatmasi</b>`,
      ``,
      ...lines,
    ].join('\n');

    if (!BOT_TOKEN) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: 'Serverda TELEGRAM_BOT_TOKEN sozlanmagan.' }));
    }
    const tgBase = `https://api.telegram.org/bot${BOT_TOKEN}`;
    const firstUrl = items[0]?.sourceUrl;
    const inlineRows = [];
    if (firstUrl && String(firstUrl).startsWith('https://t.me/')) {
      inlineRows.push([{ text: 'Original Postni Ochish', url: firstUrl }]);
    }
    inlineRows.push([{ text: 'Kalendarni Ochish (Mini App)', web_app: { url: PUBLIC_MINI_APP_URL } }]);

    const tgRes = await tgApiCall(tgBase, 'sendMessage', {
      chat_id: rawChatId,
      text: msgText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: inlineRows },
    });

    if (tgRes?.ok) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, sentCount: items.length }));
    }
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: false,
        message: tgRes?.description || 'Telegram botga xabar yuborib bo‘lmadi. Avval @accass_agent ga /start bosing.',
      })
    );
  }

  // Papkalar + alohida kanallar ro'yxati (faqat shu foydalanuvchi uchun)
  if (url.pathname === '/api/folders' && req.method === 'GET') {
    const saved = loadUserSession(headerUserKey, headerSecret, headerToken);
    if (isDemoTokenOrRecord(headerToken, saved)) {
      const demo = buildDemoDataset();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, isDemo: true, folders: demo.folders, chats: demo.chats }));
    }
    const client = await getOrRestoreAuthenticatedClient(headerUserKey, headerSecret, headerToken);
    if (!client) {
      if (saved && saved.folders && saved.folders.length > 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, folders: saved.folders || [], chats: saved.chats || [] }));
      }
      const sharedFd = getSharedAdminFeedData(loadAllUsersDb(), { includePrivate: checkIsAdminRecord(headerUserKey, saved) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, publicMode: true, folders: sharedFd.folders, chats: sharedFd.chats }));
    }
    try {
      const force = url.searchParams.get('refresh') === '1';
      const fd = await fetchFolderData(client, force, headerUserKey);
      if (saved) {
        saveUserSession(headerUserKey, { ...saved, folders: publicFolders(fd), chats: fd.chats });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, folders: publicFolders(fd), chats: fd.chats }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: e.message }));
    }
  }

  // JONLI SKAN (SSE) — 8X PARALLEL RAW MTPROTO TURBO SCANNER (Isolated per userKey)
  if (url.pathname === '/api/insights/stream' && req.method === 'GET') {
    const selected = (url.searchParams.get('folders') || 'all').split(',').filter(Boolean);
    const forceFresh = url.searchParams.get('fresh') === '1';
    let enabled = { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true };
    try {
      enabled = { ...enabled, ...JSON.parse(url.searchParams.get('modules') || '{}') };
    } catch {}

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const send = (ev, data) => {
      try {
        res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {}
    };
    let aborted = false;
    req.on('close', () => (aborted = true));

    const savedForDemo = loadUserSession(headerUserKey, headerSecret, headerToken);
    if (isDemoTokenOrRecord(headerToken, savedForDemo)) {
      const demo = buildDemoDataset();
      send('folders', { folders: demo.folders, chats: demo.chats });
      const filteredItems = demo.insights.filter((it) => {
        if (!enabled[it.moduleId]) return false;
        if (selected.includes('all')) return true;
        const ch = demo.chats.find((c) => c.username === it.channelHandle);
        if (!ch) return true;
        if (selected.includes(ch.id)) return true;
        return Array.isArray(ch.folders) && ch.folders.some((fid) => selected.includes(fid));
      });
      send('start', { total: demo.chats.length });
      for (const it of filteredItems) {
        if (aborted) break;
        send('item', it);
      }
      send('progress', { done: demo.chats.length, total: demo.chats.length, read: 240, found: filteredItems.length, chat: 'Demo' });
      if (savedForDemo && headerUserKey) {
        saveUserSession(headerUserKey, {
          ...savedForDemo,
          folders: demo.folders,
          chats: demo.chats,
          selectedFolderIds: selected,
          enabledModules: enabled,
          insights: demo.insights,
        });
      }
      send('done', { total: demo.chats.length, read: 240, found: filteredItems.length, elapsedMs: 120 });
      return res.end();
    }

    const client = await getOrRestoreAuthenticatedClient(headerUserKey, headerSecret, headerToken);
    if (!client) {
      send('scan-error', { message: 'Hisobga qayta ulanmoqda, Yangilash tugmasini bosing.' });
      return res.end();
    }

    try {
      const ALL_MODULES_ON = { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true };
      const isCallerAdminScan = checkIsAdminRecord(headerUserKey, loadUserSession(headerUserKey, headerSecret, headerToken));
      const scanModules = isCallerAdminScan ? ALL_MODULES_ON : enabled;

      const t0 = Date.now();
      const g = await getGramJs();
      const fd = await fetchFolderData(client, false, headerUserKey);
      send('folders', { folders: publicFolders(fd), chats: fd.chats });

      let targets = fd.dialogs;
      if (!isCallerAdminScan && !selected.includes('all')) {
        const allowed = new Set();
        for (const f of fd.folders) if (selected.includes(f.id)) f.entityIds.forEach((x) => allowed.add(String(x)));
        for (const s of selected) if (s.startsWith('chat_')) allowed.add(String(s.slice(5)));
        targets = fd.dialogs.filter((d) => allowed.has(String(d.id ?? '')));
      }

      targets = [...targets].sort((a, b) => Number(b.isChannel) - Number(a.isChannel));

      console.log(`⚡ [Turbo Skan | ${headerUserKey}] ${targets.length} ta chat 8x parallel o'qilmoqda...`);
      send('start', { total: targets.length });

      const all = [];
      const seen = new Set();
      let read = 0;
      let doneCount = 0;
      let cursor = 0;
      const CONCURRENCY = Math.min(8, Math.max(1, targets.length));
      const cutoffSec = Date.now() / 1000 - 120 * 86400;

      const fetchChatMessagesFast = async (dlg) => {
        const cacheKey = `${headerUserKey}:${String(dlg.id)}`;
        const cached = userChannelHistoryCache.get(cacheKey);
        if (!forceFresh && cached && Date.now() - cached.ts < 120000) {
          return cached.msgs;
        }
        const msgLimit = dlg.isChannel ? 40 : 22;
        if (g?.Api?.messages?.GetHistory) {
          const hist = await client.invoke(
            new g.Api.messages.GetHistory({
              peer: dlg.entity,
              offsetId: 0,
              offsetDate: 0,
              addOffset: 0,
              limit: msgLimit,
              maxId: 0,
              minId: 0,
              hash: 0,
            })
          );
          const rawMsgs = hist?.messages || [];
          userChannelHistoryCache.set(cacheKey, { ts: Date.now(), msgs: rawMsgs });
          return rawMsgs;
        }
        const fallbackMsgs = await client.getMessages(dlg.entity, { limit: msgLimit });
        userChannelHistoryCache.set(cacheKey, { ts: Date.now(), msgs: fallbackMsgs });
        return fallbackMsgs;
      };

      const worker = async () => {
        while (!aborted) {
          const idx = cursor++;
          if (idx >= targets.length) break;
          const dlg = targets[idx];
          const ent = dlg.entity;
          const handle = ent?.username || `c/${String(dlg.id ?? '')}`;
          const title = dlg.title || ent?.title || handle;

          try {
            const msgs = await fetchChatMessagesFast(dlg);
            // Kompyuter soati (Date.now()) oldinga surilgan bo'lsa ham xabarlarni o'tkazib yubormaslik uchun
            // eng oxirgi xabar vaqtini (maxMsgDate) tayanch vaqt sifatida olamiz!
            let latestMsgSec = 0;
            for (const m of msgs) {
              if (m?.date && m.date > latestMsgSec) latestMsgSec = m.date;
            }
            const effectiveCutoffSec =
              latestMsgSec > 0 ? latestMsgSec - 150 * 86400 : cutoffSec;

            for (const m of msgs) {
              if (aborted) break;
              const txt = m?.message;
              if (!txt || txt.length < 30) continue;
              if (m.date && m.date < effectiveCutoffSec) break;
              read++;
              const items = extractInsights(txt, handle, title, m.id, scanModules, m.date || 0);
              for (const it of items) {
                if (seen.has(it.id)) continue;
                seen.add(it.id);
                all.push(it);
                send('item', it);
              }
            }
          } catch {}

          doneCount++;
          send('progress', {
            done: doneCount,
            total: targets.length,
            read,
            found: all.length,
            chat: title,
          });
        }
      };

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

      const elapsedMs = Date.now() - t0;
      recordScanTelemetry(headerUserKey, read, all.length, elapsedMs);
      const saved = loadUserSession(headerUserKey, headerSecret, headerToken);
      if (saved) {
        const nextPrefsTs = Math.max(Number(saved.prefsUpdatedAt || 0), Date.now());
        const keepFolders = isCallerAdminScan && Array.isArray(saved.selectedFolderIds) && saved.selectedFolderIds.length > 0 ? saved.selectedFolderIds : selected;
        const keepModules = isCallerAdminScan ? (sanitizeEnabledModules(saved.enabledModules) || enabled) : enabled;
        saveUserSession(headerUserKey, {
          ...saved,
          folders: fd.dialogs.length > 0 ? publicFolders(fd) : (saved.folders || publicFolders(fd)),
          chats: fd.chats.length > 0 ? fd.chats : (saved.chats || []),
          selectedFolderIds: keepFolders,
          enabledModules: keepModules,
          uiPrefs: sanitizeUiPrefs(saved.uiPrefs),
          prefsUpdatedAt: nextPrefsTs,
          insights: all.length > 0 ? all : (saved.insights || []),
          lastScanElapsedMs: elapsedMs,
          session: {
            ...saved.session,
            connectedChannelsCount: targets.length || saved.session?.connectedChannelsCount || 0,
            scannedMessagesCount: read || saved.session?.scannedMessagesCount || 0,
          },
        });
        const prefsDb = loadAllUsersDb();
        persistUserPreferences(prefsDb, {
          userKey: headerUserKey,
          telegramId: saved.session?.telegramId || '',
          selectedFolderIds: keepFolders,
          enabledModules: keepModules,
          uiPrefs: saved.uiPrefs,
          prefsUpdatedAt: nextPrefsTs,
        });
        saveAllUsersDb(prefsDb);
      }
      console.log(`✅ [Turbo Skan | ${headerUserKey}] ${targets.length} chat, ${read} xabar -> ${all.length} ta e'lon (${elapsedMs}ms)`);
      send('done', { total: targets.length, read, found: all.length, elapsedMs });
    } catch (e) {
      send('scan-error', { message: e.message });
    }
    return res.end();
  }

  if (url.pathname === '/api/auth/send-code' && req.method === 'POST') {
    const body = await readJson();
    const { phoneNumber, userKey: bodyUserKey } = body;
    const userKey = String(bodyUserKey || headerUserKey || 'anon').trim();
    const isAllowedAdminCaller =
      userKey === `tg_${ADMIN_TELEGRAM_ID}` ||
      !process.env.RENDER;
    if (!isAllowedAdminCaller) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: false,
          message: 'Faqat Admin hisobini ulash mumkin. Oddiy foydalanuvchilar tizimdan loginsiz foydalanadi.',
        })
      );
    }
    const cleanPhone = String(phoneNumber || '').replace(/[^\d+]/g, '');
    if (isDemoPhoneNumber(cleanPhone)) {
      ensurePermanentDemoSeedInDb();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          isDemo: true,
          skipCodeStep: true,
          status: '2fa_required',
          message: `Demo hisob aniqlandi (${DEMO_PHONE_DISPLAY}). Endi 2FA parolini kiriting.`,
        })
      );
    }
    const pendingKey = `${userKey}:${cleanPhone}`;
    const g = await getGramJs();
    if (!g) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: false,
          message:
            'MTProto dvigateli hali yuklanmagan. Terminalda .\\local.ps1 ni qaytadan ishga tushiring!',
        })
      );
    }

    try {
      console.log(`📲 [MTProto | ${userKey}] ${cleanPhone} raqamiga Telegram kodi yuborilmoqda...`);
      const apiId = Number(process.env.TELEGRAM_API_ID || 2040);
      const apiHash = process.env.TELEGRAM_API_HASH || 'b18441a1ff607e10a989891a5462e627';
      const client = new g.TelegramClient(new g.StringSession(''), apiId, apiHash, {
        connectionRetries: 3,
        deviceModel: 'acc.asis Multi-User Agent',
        systemVersion: 'Windows 11',
        appVersion: '4.16.8 x64',
        langCode: 'en',
        systemLangCode: 'en-US',
      });
      await client.connect();
      const result = await client.sendCode({ apiId, apiHash }, cleanPhone);
      clientMap.set(pendingKey, { client, phoneCodeHash: result.phoneCodeHash });
      const dbCode = loadAllUsersDb();
      upsertUserRegistry(dbCode, {
        userKey,
        phoneNumber: cleanPhone,
        hasUsedMiniApp: true,
        authStatus: 'code_sent',
        lastSeenAt: Date.now(),
      });
      saveAllUsersDb(dbCode);
      console.log(`✅ [MTProto | ${userKey}] ${cleanPhone} ga kod yuborildi!`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          phoneCodeHash: result.phoneCodeHash,
          message: `Kod ${cleanPhone} raqamiga yuborildi! Telegram ilovangiz ichidagi "Telegram" xizmat chatini tekshiring.`,
        })
      );
    } catch (e) {
      console.error(`❌ [MTProto Xato]:`, e.message);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: `Telegram xatosi: ${e.message}` }));
    }
  }

  if (url.pathname === '/api/auth/verify-code' && req.method === 'POST') {
    const { phoneNumber, code, userKey: bodyUserKey } = await readJson();
    const userKey = String(bodyUserKey || headerUserKey || 'anon').trim();
    const cleanPhone = String(phoneNumber || '').replace(/[^\d+]/g, '');
    if (isDemoPhoneNumber(cleanPhone)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          isDemo: true,
          status: '2fa_required',
          message: 'Demo hisob tasdiqlandi! Endi 2FA parolini kiriting.',
        })
      );
    }
    const pendingKey = `${userKey}:${cleanPhone}`;
    const entry = clientMap.get(pendingKey) || clientMap.get(cleanPhone);
    const g = await getGramJs();

    if (!g || !entry) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({ ok: false, message: 'Sessiya topilmadi. Raqamni qaytadan kiriting.' })
      );
    }

    try {
      await entry.client.invoke(
        new g.Api.auth.SignIn({
          phoneNumber: cleanPhone,
          phoneCodeHash: entry.phoneCodeHash,
          phoneCode: String(code).trim(),
        })
      );
      const pwdState = await entry.client.invoke(new g.Api.account.GetPassword());
      if (!pwdState.hasPassword) {
        await entry.client.invoke(new g.Api.auth.LogOut());
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            ok: false,
            status: '2fa_missing_blocked',
            message:
              'XAVFSIZLIK TALABI: Hisobingizda 2FA (Ikki bosqichli parol) yoqilmagan! acc.asis faqat 2FA yoqilgan hisoblarni ulaydi.',
          })
        );
      }
    } catch (err) {
      const msg = err.errorMessage || err.message || String(err);
      if (!msg.includes('SESSION_PASSWORD_NEEDED')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, message: `Kod xatosi: ${msg}` }));
      }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        status: '2fa_required',
        message: 'Kod tasdiqlandi! Endi 2-bosqichli Cloud parolingizni (2FA) kiriting.',
      })
    );
  }

  if (url.pathname === '/api/auth/verify-2fa' && req.method === 'POST') {
    const body = await readJson();
    const { phoneNumber, password, enabledModules, userKey: bodyUserKey } = body;
    const userKey = String(bodyUserKey || headerUserKey || `user_${Date.now()}`).trim();
    const cleanPhone = String(phoneNumber || '').replace(/[^\d+]/g, '');

    if (isDemoPhoneNumber(cleanPhone)) {
      if (String(password || '').trim() !== DEMO_PASSWORD) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            ok: false,
            message: 'Demo 2FA paroli noto‘g‘ri. Demo parol: 123456789',
          })
        );
      }
      ensurePermanentDemoSeedInDb();
      const demo = buildDemoDataset();
      const clientSecret = `sec_demo_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const sessionString = `${DEMO_SESSION_PREFIX}_${userKey}`;
      const sessionObj = {
        telegramId: 'demo_123456789',
        isDemo: true,
        isAdmin: false,
        phoneNumber: DEMO_PHONE_DISPLAY,
        firstName: 'Demo Hisob',
        username: 'acc_asis_demo',
        twoFactorVerified: true,
        connectedChannelsCount: demo.chats.length,
        scannedMessagesCount: 240,
      };
      const defaultModules = {
        events: true,
        conferences: true,
        volunteering: true,
        scholarships: true,
        competitions: true,
      };
      const uiPrefs = sanitizeUiPrefs(null);
      const prefsTs = Date.now();
      saveUserSession(userKey, {
        authenticated: true,
        isDemo: true,
        userKey,
        clientSecret,
        sessionString,
        session: sessionObj,
        folders: demo.folders,
        chats: demo.chats,
        selectedFolderIds: ['all'],
        enabledModules: defaultModules,
        uiPrefs,
        prefsUpdatedAt: prefsTs,
        insights: demo.insights,
      });
      console.log(`✅ [Demo Kirish | ${userKey}] ${DEMO_PHONE_DISPLAY} (${demo.insights.length} ta namuna e'lon) ulandi.`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          isDemo: true,
          isAdmin: false,
          userKey,
          clientSecret,
          sessionString,
          session: sessionObj,
          folders: demo.folders,
          chats: demo.chats,
          selectedFolderIds: ['all'],
          enabledModules: defaultModules,
          uiPrefs,
          prefsUpdatedAt: prefsTs,
          insights: demo.insights,
          message: 'Demo hisob ochildi — barcha 5 yo‘nalishdagi namunalar tayyor!',
        })
      );
    }

    const pendingKey = `${userKey}:${cleanPhone}`;
    const entry = clientMap.get(pendingKey) || clientMap.get(cleanPhone);
    const g = await getGramJs();

    if (!g || !entry) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({ ok: false, message: 'Sessiya topilmadi. Qaytadan urinib ko‘ring.' })
      );
    }

    try {
      const pwdState = await entry.client.invoke(new g.Api.account.GetPassword());
      const srp = await g.computeCheck(pwdState, password);
      await entry.client.invoke(new g.Api.auth.CheckPassword({ password: srp }));

      const sessionString = String(entry.client.session.save() || '');
      const clientSecret = `sec_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
      userClientsMap.set(userKey, { client: entry.client, sessionString });
      clientMap.delete(pendingKey);

      const me = await entry.client.getMe().catch(() => ({}));
      const tgId = String(me?.id || '').replace(/^-/, '').trim();
      const isAdmin = tgId === ADMIN_TELEGRAM_ID;
      if (!isAdmin) {
        try {
          if (g?.Api?.auth?.LogOut) await entry.client.invoke(new g.Api.auth.LogOut()).catch(() => {});
          await entry.client.disconnect().catch(() => {});
        } catch {}
        userClientsMap.delete(userKey);
        clientMap.delete(pendingKey);
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            ok: false,
            message: 'Faqat loyiha Admini (ID: 8004724563) MTProto hisobini ulay oladi. Oddiy foydalanuvchilarga kirish loginsiz ochiq.',
          })
        );
      }
      const fullName =
        [me?.firstName, me?.lastName].filter(Boolean).join(' ') || cleanPhone;

      let foldersList = [];
      let chatsList = [];
      try {
        const fd = await fetchFolderData(entry.client, true, userKey);
        foldersList = publicFolders(fd);
        chatsList = fd.chats;
      } catch (e) {
        console.log('Login folders fetch note:', e.message);
      }

      console.log(`✅ [MTProto | ${userKey}] ${cleanPhone} (${fullName}, ID:${tgId}) ulandi. ${chatsList.length} ta chat va ${foldersList.length} ta papka topildi.`);

      const sessionObj = {
        telegramId: tgId,
        isAdmin,
        phoneNumber: cleanPhone,
        firstName: fullName,
        username: me?.username || '',
        twoFactorVerified: true,
        connectedChannelsCount: chatsList.length,
        scannedMessagesCount: 0,
      };

      // Agar foydalanuvchi avval papka/bo'lim/filtr sozlamalarini saqlagan bo'lsa, qayta kirganda ham tiklaymiz!
      const prefsDb = loadAllUsersDb();
      const canonKey = resolveCanonicalRegistryKey(prefsDb, {
        telegramId: tgId,
        phoneNumber: cleanPhone,
        userKey,
      });
      const restoredPrefs = pickNewestSavedPrefs([
        tgId ? prefsDb.users?.[`tg_${tgId}`] : null,
        prefsDb.users?.[userKey],
        canonKey ? prefsDb.userRegistry?.[canonKey]?.savedPrefs : null,
        {
          selectedFolderIds: body?.selectedFolderIds,
          enabledModules,
          uiPrefs: body?.uiPrefs,
          prefsUpdatedAt: body?.prefsUpdatedAt || 0,
        },
      ]);
      const finalFolders = restoredPrefs?.selectedFolderIds || ['all'];
      const finalModules = restoredPrefs?.enabledModules || sanitizeEnabledModules(enabledModules) || {
        events: true,
        conferences: true,
        volunteering: true,
        scholarships: true,
        competitions: true,
      };
      const finalUiPrefs = restoredPrefs?.uiPrefs || sanitizeUiPrefs(body?.uiPrefs);
      const finalPrefsTs = Number(restoredPrefs?.prefsUpdatedAt || body?.prefsUpdatedAt || 0);

      // Save strictly under THIS user's userKey AND their Telegram ID key (tg_<id>) so both Browser & Real Telegram Mini App share the session!
      const recordToSave = {
        authenticated: true,
        userKey,
        clientSecret,
        sessionString,
        session: sessionObj,
        folders: foldersList,
        chats: chatsList,
        selectedFolderIds: finalFolders,
        enabledModules: finalModules,
        uiPrefs: finalUiPrefs,
        prefsUpdatedAt: finalPrefsTs,
        insights: [],
      };
      saveUserSession(userKey, recordToSave);
      if (tgId) {
        const tgUserKey = `tg_${tgId}`;
        userClientsMap.set(tgUserKey, { client: entry.client, sessionString });
        saveUserSession(tgUserKey, { ...recordToSave, userKey: tgUserKey });
      }
      if (finalPrefsTs > 0) {
        const pDb = loadAllUsersDb();
        persistUserPreferences(pDb, {
          userKey,
          telegramId: tgId,
          selectedFolderIds: finalFolders,
          enabledModules: finalModules,
          uiPrefs: finalUiPrefs,
          prefsUpdatedAt: finalPrefsTs,
        });
        saveAllUsersDb(pDb);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          isAdmin,
          userKey,
          clientSecret,
          sessionString,
          session: sessionObj,
          folders: foldersList,
          chats: chatsList,
          selectedFolderIds: finalFolders,
          enabledModules: finalModules,
          uiPrefs: finalUiPrefs,
          prefsUpdatedAt: finalPrefsTs,
          insights: [],
          message: '2FA tasdiqlandi va chatlaringiz o‘qib chiqildi!',
        })
      );
    } catch (err) {
      const msg = err.errorMessage || err.message || String(err);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, message: `2FA parol xatosi: ${msg}` }));
    }
  }

  const appHtmlPath = path.resolve(process.cwd(), 'public/app.html');
  if (fs.existsSync(appHtmlPath)) {
    const uiHtml = fs.readFileSync(appHtmlPath, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(uiHtml);
  }
  res.writeHead(302, { Location: PUBLIC_MINI_APP_URL });
  return res.end();
}

// ============================================================================
// STRICT SCORING CLASSIFIER
// Eski parser bitta so'z (masalan "maqola") uchrasa postni qabul qilardi.
// Endi: kuchli belgi (strong) shart, shovqin (konsert, aksiya...) rad etiladi,
// muddati o'tgan e'lonlar tashlanadi, sana postdan haqiqatan o'qiladi.
// ============================================================================
const AP = "['‘’`ʻʼ]?";
const rx = (s) => new RegExp(s, 'i');

const SIGNALS = {
  competitions: {
    strong: [rx('hackathon|xakaton|hakaton'), rx('ideathon|ideaton'), rx('datathon|dataton'), rx('case[-\\s]?championship|keys[-\\s]?chempionat'), rx('coding[-\\s]?challenge'), rx('\\bmusobaqa'), rx('\\btanlov'), rx('\\bolimpiada|olympiad'), rx('\\bchempionat'), rx('\\bgrand\\s?final'), rx('pul mukofot'), rx('\\bsovrin'), rx('\\bcontest\\b'), rx('\\bcompetition\\b')],
    weak: [rx('\\bmukofot'), rx('\\bbosqich'), rx('\\bfinal'), rx(`g${AP}olib`)],
  },
  scholarships: {
    strong: [rx('\\bstipendiya'), rx('\\bgrant\\b'), rx('scholarship'), rx('fellowship'), rx('\\berasmus'), rx('\\bdaad\\b'), rx('chevening'), rx('fulbright'), rx('\\bexchange\\b'), rx('almashinuv'), rx('\\bugrad\\b'), rx('\\bgks\\b'), rx('fully funded')],
    weak: [rx('magistr'), rx('bakalavr'), rx('\\bphd\\b'), rx('doktorantura'), rx(`to${AP}liq qoplan`), rx('\\bielts\\b'), rx('motivatsion')],
  },
  volunteering: {
    strong: [rx('volontyor'), rx('volunteer'), rx(`ko${AP}ngilli`)],
    weak: [rx('sertifikat'), rx('ijtimoiy faol'), rx('\\bkvota'), rx('\\bamaliyot')],
  },
  conferences: {
    strong: [rx('\\banjuman'), rx('\\bkonferensiya'), rx('\\bconference\\b'), rx('simpozium'), rx('symposium'), rx('\\bscopus'), rx('avtoreferat'), rx('\\btezis'), rx('maqola(lar)?\\s+(qabul|yuboring|topshir)'), rx('ilmiy[\\s-]+(jurnal|maqola|amaliy)'), rx('call for papers'), rx('web of science'), rx('\\boak\\b')],
    weak: [rx('\\bjurnal'), rx('\\bmaqola'), rx('\\bnashr'), rx('\\bdoi\\b'), rx('ilmiy')],
  },
  events: {
    strong: [rx('hackathon|xakaton|hakaton'), rx('\\btadbir'), rx('zakovat'), rx('\\bdebate\\b|\\bdebat'), rx('\\bforum'), rx('\\bseminar'), rx('\\bwebinar|vebinar'), rx('master[-\\s]?klass'), rx('\\btrening'), rx('ochiq eshiklar')],
    weak: [rx('uchrashuv'), rx(`ro${AP}yxatdan o${AP}ting`), rx('\\bmanzil')],
  },
};

// "Yopildi" / "O'tib ketdi" / "Tabriklaymiz" / "G'oliblar" turidagi inkor: bo'lib o'tgan va tabrik postlari QAT'IY rad etiladi!
const NEGATIVE = [
  rx('\\bkonsert'), rx('\\bkontsert'), rx('\\bconcert'), rx('\\bkino\\b'),
  rx('chegirma'), rx('\\baksiya\\b'), rx('sotiladi'), rx('\\bvakansiya'),
  rx(`ish o${AP}rni`), rx('promokod'), rx('#reklama'), rx('kursga yoziling'),
  rx('pullik kurs'), rx('giveaway'), rx('ijaraga'), rx('sotuvda'),
  rx('ob-havo'), rx('havo qisman'), rx('harorat\\s*[+\\-]'),
  rx('minnatdorlik bildirdi'), rx('lavozimiga tanlov'), rx('operatori lavozimiga'),
  rx('stajyor lavozimiga'), rx('rasmiy sahifalari\\s*:')
];
const ACTION = rx(`muddat|deadline|ro${AP}yxatdan|qabul|ariza|topshir|registrat|forms\\.gle|tally\\.so|docs\\.google\\.com/forms`);

// 0. YANGILIKLAR VA SPORT HISOBOTLARI (Kun.uz, Championat.asia, shaxmat/futbol partiyalari) — QAT'IY rad etiladi!
const NEWS_OUTLET_HANDLE_OR_DOMAIN_RE = /(?:^|[^a-z0-9])(kunuz|kun\.uz|daryo|daryouz|gazeta\.uz|gazetauz|qalampir|xabar\.uz|xabaruz|uzauz|uza\.uz|championat\.asia|championatasia|tribuna\.uz|tribunauz|sportuz|sports\.uz|futboltv|upl\.uz|upluz|podrobno|repost\.uz|repostuz|nova24|uznews|darakchi|zamonuz|hudud24|effectuz|sputnikuz|bbcuzbek|ozodlik|rost24|anhor\.uz)(?:[a-z0-9_]*)(?=$|[^a-z0-9])/i;

const SPORTS_OR_NEWS_REPORT_RE = new RegExp(
  [
    "g'?alaba\\s+qozon",
    "ustidan\\s+g'?alaba",
    "mag'?lub\\s+(?:et|qil|bo'?l)",
    "taslim\\s+(?:qil|et)",
    "durang\\s+qayd",
    "hisobda\\s+oldinga",
    "umumiy\\s+hisobni",
    "hisobida\\s+(?:g'?alaba|mag'?lub|durang)",
    "hisobi\\s+bilan\\s+(?:g'?alaba|yut|mag'?lub)",
    "\\bfide\\b",
    "shaxmatchi",
    "grossmeyster",
    "(?:birinchi|ikkinchi|uchinchi|to'?rtinchi|beshinchi|oltinchi|yettinchi|sakkizinchi|navbatdagi)\\s+partiya",
    "partiyasida",
    "\\d+-yurish",
    "taxtada\\s+ustunlik",
    "amaldagi\\s+jahon\\s+chempion",
    "jahon\\s+chempion(?:i|ati(?:ning|da))",
    "futbolchi",
    "bokschi",
    "kurashchi",
    "darvozabon",
    "hujumchi",
    "himoyachi",
    "penalti",
    "qizil\\s+kartochka",
    "sariq\\s+kartochka",
    "\\bofsayd\\b",
    "chempionlar\\s+ligasi",
    "yevropa\\s+ligasi",
    "premyer[-\\s]?liga",
    "\\bla\\s+liga\\b",
    "\\bseriya\\s+a\\b",
    "bundesliga",
    "superliga",
    "\\bufc\\b",
    "\\bfifa\\b",
    "\\buefa\\b",
    "\\bnba\\b",
    "\\batp\\b",
    "\\bwta\\b",
    "nokaut",
    "raqib(?:ini|iga|i\\s+ustidan)",
    "oltin\\s+medal",
    "kumush\\s+medal",
    "bronza\\s+medal",
    "medal(?:ini|ni)?\\s+qo'?lga",
    "(?:\\b\\d{1,2}\\s*:\\s*\\d{1,2}\\b).{0,45}(?:hisob|partiya|taym|set|raund|gol|match|durang|g'?alaba)",
    "(?:hisob|partiya|taym|set|raund|gol|match|durang|g'?alaba).{0,45}(?:\\b\\d{1,2}\\s*:\\s*\\d{1,2}\\b)",
  ].join('|'),
  'i'
);

// 1. TABRIK VA G'OLIBLAR ELONI — qaysi bo'limda bo'lishidan qat'i nazar DOIM rad etiladi (faqat bo'ladigan tadbirlar qoladi!)
const CONGRATS_OR_WINNER_RE = new RegExp(
  [
    'tabrik', 'tabriklay', 'muborak', 'qutlaymiz', 'qutlov', 'faxrlanamiz', 'olqishlaymiz',
    "o'?rinni\\s+egalla", "o'?rinni\\s+qo'?lga\\s+kirit", "o'?ringa\\s+sazovor", "faxrli\\s+o'?rin", "sovrinli\\s+o'?rin",
    "g'?olib\\s+bo'?l(?:di|ishdi|gan)?", "g'?olib\\s+chiqdi", "g'?oliblikni\\s+qo'?lga",
    "g'?oliblar(?:i|imiz)?\\s+(?:e'?lon\\s+qilindi|aniqlandi|ma'?lum|taqdirlandi)",
    "sovrindor(?:i|lari)?\\s+bo'?l(?:di|ishdi)", 'taqdirlandi', 'taqdirlanishdi', 'mukofotlandi',
    'sertifikat(?:lar)?\\s+topshirildi', 'diplom\\s+bilan\\s+taqdir', "yo'?llanma\\s+oldi",
    "natija(?:lar)?\\s+qayd\\s+et", "natijalariga\\s+ko'?ra", "natijalari\\s+e'?lon",
    'zafar\\s+quchdi', 'yutuqlari!?$', 'yutuqqa\\s+erishdi',
    "g'?alaba\\s+qozon", "ustidan\\s+g'?alaba", "taslim\\s+qil", "mag'?lub\\s+et", "hisobda\\s+oldinga", "durang\\s+qayd",
    'congratulations', '\\bcongrats\\b', 'winners\\s+announced', 'won\\s+(?:1st|2nd|3rd|first|second|third)',
    'pozdravlya', 'pobeditel', 'zanyal[a-z\\s]{0,16}mesto', 'nagradili', '\\bitogi\\b'
  ].join('|'),
  'i'
);

// 2. BO'LIB O'TGAN TADBIR / HISOBOT / NATIJALAR — o'tgan zamon postlari
const PAST_RECAP_RE = new RegExp(
  [
    '\\byopildi', 'yakunlandi', '\\btugadi', 'tugallandi',
    "qabul\\s+(?:to'?xtatildi|yopildi|tugadi)", "muddati\\s+(?:tugadi|o'?tdi)",
    "bo'?lib\\s+o'?t(?:di|gan)", "o'?tkazil(?:di|gan)", 'tashkil\\s+(?:etildi|qilindi)',
    "bag'?ishlandi", 'tahlil\\s+qilindi', 'tashrif\\s+buyurd',
    'nihoyasiga\\s+yetdi', 'yakuniga\\s+yetdi', 'sarhisob',
    'fotolavha', 'fotohisobot', 'videolavha', 'videohisobot',
    "taassurotlarga\\s+boy", "ta'?surotlarga\\s+boy", 'keldingizmi\\??',
    'ishtirok\\s+(?:etdi|etishdi)', 'qatnash(?:di|ishdi)', 'bellash(?:di|ishdi)',
    'kuch\\s+sinashdi', 'himoya\\s+qildi', 'taqdimot\\s+qildi',
    'minnatdorchilik', 'registration\\s+(?:is\\s+)?closed', '\\bclosed\\b',
    'took\\s+place', 'was\\s+held', 'wrapped\\s+up',
    'zavershil', 'prosh(?:el|yol|la|li)', 'sostoyal', 'fotoo?tch'
  ].join('|'),
  'i'
);

// 3. ANIQ ISHTIROK VA RO'YXATDAN O'TISH CHAQIRUVI (oddiy "o'tkaziladi" yangiligidan farqlash uchun)
const PARTICIPATION_CTA_RE = new RegExp(
  [
    'qabul\\s+(?:boshlandi|ochiq|qilinmoqda|davom\\s+etmoqda)',
    'ariza(?:lar)?\\s+(?:qabuli|topshir)',
    "ro'?yxatdan\\s+o'?t(?:ing|ish)",
    'hujjat\\s+topshir', 'maqola(?:lar)?\\s+qabuli', 'tezis(?:lar)?\\s+qabuli',
    'ishtirok\\s+eting', 'qatnashing', 'taklif\\s+(?:etamiz|qilamiz)', 'kutib\\s+qolamiz',
    'oxirgi\\s+muddat', '\\bdeadline\\b', 'apply\\s+now', 'registration\\s+(?:is\\s+)?open',
    'register\\s+now', 'call\\s+for\\s+papers', 'forms\\.gle', 'tally\\.so', 'docs\\.google\\.com/forms',
    "mukofot\\s+jamg'?armasi", "sovrin\\s+jamg'?armasi"
  ].join('|'),
  'i'
);

// 4. ANIQ KELGUSI E'LON / QABUL OCHIQ BELGISI
const UPCOMING_CTA_RE = new RegExp(
  [
    "bo'?lib\\s+o'?tadi", "o'?tkaziladi", 'boshlanadi', 'start\\s+oladi', 'start\\s+beriladi',
    'qabul\\s+(?:boshlandi|ochiq|qilinmoqda|davom\\s+etmoqda)',
    'ariza(?:lar)?\\s+qabuli', "ro'?yxatdan\\s+o'?t(?:ing|ish)",
    'ariza\\s+topshir', 'hujjat\\s+topshir', 'maqola(?:lar)?\\s+qabuli', 'tezis(?:lar)?\\s+qabuli',
    'taklif\\s+(?:etamiz|qilamiz)', 'kutib\\s+qolamiz', "e'?lon\\s+qil(?:amiz|adi)",
    'oxirgi\\s+muddat', '\\bdeadline\\b', 'apply\\s+now', 'registration\\s+(?:is\\s+)?open',
    'register\\s+now', 'call\\s+for\\s+papers', 'forms\\.gle', 'tally\\.so', 'docs\\.google\\.com/forms'
  ].join('|'),
  'i'
);

const PRIORITY = ['scholarships', 'volunteering', 'competitions', 'conferences', 'events'];
const BOILERPLATE_FOOTER_RE = /^(?:👉|📢|🔗|📲|\s)*(?:@\w+|https?:\/\/t\.me\/\w+|kanal(?:imiz)?ga obuna|bizning ijtimoiy|rasmiy sahifa|telegram\s*\|\s*instagram)/i;
const GENERIC_HEADER_RE = /^(?:assalomu\s+alaykum(?:\s+hurmatli)?|hurmatli\s+(?:talabalar|do'?stlar|ishtirokchilar|yoshlar|hamkasblar|obunachilar)|barchaga\s+salom|xayrli\s+kun|diqqat|muhim\s+e'?lon|xushxabar|yaxshi\s+xabar|qaynoq\s+yangilik|shoshiling|e['‘’`ʻʼ]?lon|eslatma|e['‘’`ʻʼ]?tirof|etirof|demak|yangilik|qabul\s+boshlandi)[!.,:\s—\-]*$|^[0-9\uFE0F\u20E3\s]+$/iu;

const POST_TOPIC_RULES = [
  ['IT / AI', /\b(it|ai|dasturlash|hackathon|xakaton|hakaton|python|javascript|cyber|kiberxavfsizlik|data\s+science|sun'?iy\s+intellekt|machine\s+learning|backend|frontend|robotics|robototexnika|coding|dev)\b/i],
  ['Biznes', /\b(startap|startup|biznes|tadbirkor|marketing|moliya|investitsiya|iqtisod|management|menejment|pitch|mvp|akselerator|accelerator|fintech)\b/i],
  ['Xorij', /\b(xorij|xalqaro|international|erasmus|fulbright|daad|chevening|hungaricum|mext|gks|exchange|almashinuv|aqsh|usa|yevropa|europe|germaniya|koreya|yaponiya|angliya|turkiya|xitoy)\b/i],
  ['Ilm-fan', /\b(ilmiy|maqola|tezis|avtoreferat|konferensiya|anjuman|oak|scopus|jurnal|journal|research|akademik|doktorantura|phd)\b/i],
  ['Intellektual', /\b(zakovat|breyn|debat|debate|munozara|olimpiada|olympiad|icpc|quiz|kviz|shaxmat)\b/i],
  ['Dizayn', /\b(dizayn|design|ui|ux|grafik|3d|arxitektura|san'?at|ijod|media|foto|video|montaj)\b/i],
  ['Huquq', /\b(huquq|yuridik|yurisprudensiya|law|qonun|diplomatiya|siyosat|model\s+un|bmt)\b/i],
  ['Tibbiyot', /\b(tibbiyot|meditsina|medicine|biologiya|farmatsevtika|sog'?liq|shifokor|klinik|biotexnologiya)\b/i],
];

function detectPostTopics(lowerText, moduleId) {
  const found = [];
  for (const [label, rx] of POST_TOPIC_RULES) {
    if (rx.test(lowerText)) {
      found.push(label);
      if (found.length >= 2) break;
    }
  }
  if (found.length === 0 && moduleId === 'conferences') found.push('Ilm-fan');
  if (found.length === 0 && moduleId === 'scholarships') found.push('Xorij');
  return found;
}

function cleanRawTitleLine(s) {
  return String(s || '')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/#\S+/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^[^\p{L}\p{N}«"“(]+/u, '')
    .replace(/[\s:\-–—,;👇👉📢🔗📲]+$/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateAtWordBoundary(str, maxLen = 96) {
  const clean = String(str || '').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLen * 0.55)) {
    return sliced.slice(0, lastSpace).replace(/[,:\-–—\s]+$/, '') + '…';
  }
  return sliced + '…';
}

function extractCleanPostTitle(meaningfulLines) {
  const cleanedLines = (meaningfulLines || []).map(cleanRawTitleLine).filter(Boolean);
  if (cleanedLines.length === 0) return { title: 'E’lon', titleIdx: 0, cleanedLines };

  const DOMAIN_HINT_RE = /hackathon|xakaton|hakaton|grant|stipendiya|scholarship|fellowship|olimpiada|olympiad|konferensiya|anjuman|zakovat|debat|debate|forum|volontyor|tanlov|musobaqa|startap|startup|kurs|stajirovka|exchange/i;
  let bestIdx = 0;
  let bestScore = -999;
  const scanLimit = Math.min(5, cleanedLines.length);

  for (let i = 0; i < scanLimit; i++) {
    const line = cleanedLines[i];
    const norm = normalizeUzbekTextForClassifier(line);
    if (GENERIC_HEADER_RE.test(norm) || line.length < 10) continue;
    if (/^\d{1,2}[./\-]\d{1,2}(?:[./\-]\d{2,4})?$/.test(line)) continue;

    let score = 20 - i * 4;
    if (DOMAIN_HINT_RE.test(norm)) score += 18;
    if (/[«"“].+[»"”]/.test(line)) score += 8;
    if (line.length >= 18 && line.length <= 105) score += 6;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  // Agar birinchi 5 qator hammasi generic bo'lsa, birinchi nomzodga tushamiz
  if (bestScore === -999) {
    bestIdx = cleanedLines.findIndex((l) => l.length >= 10 && !GENERIC_HEADER_RE.test(normalizeUzbekTextForClassifier(l)));
    if (bestIdx < 0) bestIdx = 0;
  }

  let rawChosen = cleanedLines[bestIdx] || cleanedLines[0] || 'E’lon';
  if (rawChosen.length > 105) {
    const firstSentence = rawChosen.split(/(?<=[.!?])\s+/)[0];
    if (firstSentence && firstSentence.length >= 16) rawChosen = firstSentence;
  }
  return {
    title: truncateAtWordBoundary(rawChosen, 96),
    titleIdx: bestIdx,
    cleanedLines,
  };
}

const CYR_TO_LAT_CLASSIFIER = {
  а:'a', б:'b', в:'v', г:'g', д:'d', е:'e', ё:'yo', ж:'j', з:'z', и:'i',
  й:'y', к:'k', л:'l', м:'m', н:'n', о:'o', п:'p', р:'r', с:'s', т:'t',
  у:'u', ф:'f', х:'x', ц:'ts', ч:'ch', ш:'sh', щ:'sh', ъ:"'", ы:'i', ь:'',
  э:'e', ю:'yu', я:'ya', ў:"o'", қ:'q', ғ:"g'", ҳ:'h'
};

function normalizeUzbekTextForClassifier(raw) {
  let s = String(raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[öɵŏø]/g, "o'")
    .replace(/[şš]/g, 'sh')
    .replace(/[çč]/g, 'ch')
    .replace(/[ğģ]/g, "g'")
    .replace(/[ḩḥ]/g, 'h')
    .replace(/ı/g, 'i')
    .replace(/[‘’`ʻʼ]/g, "'");
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    out += CYR_TO_LAT_CLASSIFIER[ch] !== undefined ? CYR_TO_LAT_CLASSIFIER[ch] : ch;
  }
  return out;
}

const ALL_MONTHS_MAP = {
  yanvar: 0, fevral: 1, mart: 2, aprel: 3, may: 4, iyun: 5,
  iyul: 6, avgust: 7, sentabr: 8, sentyabr: 8, oktabr: 9, oktyabr: 9, noyabr: 10, dekabr: 11,
  yanvarya: 0, fevralya: 1, marta: 2, aprelya: 3, maya: 4, iyunya: 5,
  iyulya: 6, avgusta: 7, sentyabrya: 8, oktyabrya: 9, noyabrya: 10, dekabrya: 11,
  january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3,
  june: 5, jun: 5, july: 6, jul: 6, august: 7, aug: 7,
  september: 8, sept: 8, sep: 8, october: 9, oct: 9, november: 10, nov: 10, december: 11, dec: 11
};
const UZ_MONTHS_CANON = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const MONTH_RE = Object.keys(ALL_MONTHS_MAP).sort((a, b) => b.length - a.length).join('|');
const DATE_IGNORE_LINE_RE = /farmon|qaror|\bqonun\b|konstitutsiya|tug['‘’ʻ]?ilgan|asos\s+solingan|tashkil\s+topgan|\bsonli\b|\bpf-\d|\bpq-\d|\bo['‘’ʻ]?rq-\d|yildan\s+beri|\byilgi\b|buyrug['‘’ʻ]?i|buyruq|rasmiy\s+asos|rejasi|\d+\s*-\s*band|\bbandi\b|\d+\s*-\s*son(?:\s+buyru|\s+qaror)?|sonli\s+buyruq|hujjat\s+raqami/i;
const DEADLINE_CTX_RE = /deadline|oxirgi\s+muddat|so['‘’ʻ]?nggi\s+muddat|so['‘’ʻ]?nggi\s+kun|\bmuddat|gacha\b|qadar\b|qabul.{0,22}(?:tugaydi|yakun)|ariza.{0,22}gacha|(?:maqola|tezis|hujjat|ariza|loyiha|ishlar|nominatsiya)(?:lar)?\s+qabul|qabul(?:i)?\s*[:\-–]|ro['‘’ʻ]?yxatdan\s+o['‘’ʻ]?tish\s*[:\-–]|ro['‘’ʻ]?yxatdan\s+o['‘’ʻ]?t|topshirish\s*[:\-–]|submission\s+deadline|paper\s+deadline|registration\s+deadline|priyom|прием|приём|дедлайн|срок\s+подачи|\buntil\b|\bby\b|\bcloses\b|apply\s+before|\bdo\s+\d/i;
const EVENT_CTX_RE = /\bsana\b|\bvaqt|\bqachon\b|bo['‘’ʻ]?lib\s+o['‘’ʻ]?tadi|o['‘’ʻ]?tkaziladi|boshlanadi|\bkuni\b|konferensiya\s*[:\-–]|anjuman\s*[:\-–]|tadbir\s*[:\-–]|forum\s*[:\-–]|hackathon\s*[:\-–]|xakaton\s*[:\-–]|olimpiada\s*[:\-–]|musobaqa\s*[:\-–]|o['‘’ʻ]?tkazilish\s+sana|o['‘’ʻ]?tadigan\s+kun|event\s+date|conference\s+date|дата\s+проведения|\bdate\b|\bwhen\b|\bstarts?\b/i;

function makeValidDate(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 2020 || y > 2035 || m < 0 || m > 11 || d < 1 || d > 31) return null;
  const dt = new Date(y, m, d);
  if (Number.isNaN(dt.getTime())) return null;
  if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null;
  return dt;
}

function formatIsoDate(dt) {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function formatCanonUzDate(dt, currentYear) {
  const base = `${dt.getDate()}-${UZ_MONTHS_CANON[dt.getMonth()]}`;
  return dt.getFullYear() !== currentYear ? `${base} ${dt.getFullYear()}` : base;
}

function extractBestPostDate(text, moduleId = 'events', postedAtSec = 0) {
  const emptyRes = (expired = false) => ({
    found: expired,
    expired,
    days: null,
    label: '',
    iso: '',
    deadlineLabel: '',
    deadlineIso: '',
    eventLabel: '',
    eventIso: '',
  });
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const postedDt = postedAtSec > 0 ? new Date(postedAtSec * 1000) : null;
  const postedDay = postedDt && !Number.isNaN(postedDt.getTime())
    ? new Date(postedDt.getFullYear(), postedDt.getMonth(), postedDt.getDate())
    : null;

  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsedLines = [];

  // Pass 1: Har bir qatorni normallashtirib, post ichidagi aniq yilli tayanch (anchor) sanani topamiz
  const explicitAnchors = [];
  for (const rawLine of lines) {
    const lineNorm = normalizeUzbekTextForClassifier(rawLine);
    if (!lineNorm || DATE_IGNORE_LINE_RE.test(lineNorm)) continue;
    const isEvLine = EVENT_CTX_RE.test(lineNorm) || /📅|🗓/.test(rawLine);
    parsedLines.push({ rawLine, lineNorm, isEvLine });

    let am;
    const aRe1 = new RegExp(`\\b(20\\d{2})\\s*-?\\s*yil(?:ning|gi|i)?\\s*(?:\\d{1,2}\\s*[-–—]\\s*)?(\\d{1,2})\\s*[-–.]?\\s*(${MONTH_RE})\\b`, 'gi');
    while ((am = aRe1.exec(lineNorm))) {
      const mi = ALL_MONTHS_MAP[am[3].toLowerCase()];
      const dt = makeValidDate(Number(am[1]), mi, Number(am[2]));
      if (dt) explicitAnchors.push({ dt, year: dt.getFullYear(), month: dt.getMonth(), isEvLine });
    }
    const aRe2 = new RegExp(`\\b(\\d{1,2})\\s*[-–.]?\\s*(${MONTH_RE})(?:gacha|qadar|ga|da|dan|ning|i)?\\s*,?\\s*(20\\d{2})(?:\\s*-?\\s*yil)?\\b`, 'gi');
    while ((am = aRe2.exec(lineNorm))) {
      const mi = ALL_MONTHS_MAP[am[2].toLowerCase()];
      const dt = makeValidDate(Number(am[3]), mi, Number(am[1]));
      if (dt) explicitAnchors.push({ dt, year: dt.getFullYear(), month: dt.getMonth(), isEvLine });
    }
    const aRe3 = new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(20\\d{2})\\b`, 'gi');
    while ((am = aRe3.exec(lineNorm))) {
      const mi = ALL_MONTHS_MAP[am[1].toLowerCase()];
      const dt = makeValidDate(Number(am[3]), mi, Number(am[2]));
      if (dt) explicitAnchors.push({ dt, year: dt.getFullYear(), month: dt.getMonth(), isEvLine });
    }
    const aReIso = /\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/g;
    while ((am = aReIso.exec(lineNorm))) {
      const dt = makeValidDate(Number(am[1]), Number(am[2]) - 1, Number(am[3]));
      if (dt) explicitAnchors.push({ dt, year: dt.getFullYear(), month: dt.getMonth(), isEvLine });
    }
    const aReNum = /\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/g;
    while ((am = aReNum.exec(lineNorm))) {
      const dt = makeValidDate(Number(am[3]), Number(am[2]) - 1, Number(am[1]));
      if (dt) explicitAnchors.push({ dt, year: dt.getFullYear(), month: dt.getMonth(), isEvLine });
    }
  }

  let anchor = null;
  if (explicitAnchors.length > 0) {
    const futureEvAnchors = explicitAnchors.filter((a) => a.dt >= today && a.isEvLine).sort((a, b) => a.dt - b.dt);
    const futureAnyAnchors = explicitAnchors.filter((a) => a.dt >= today).sort((a, b) => a.dt - b.dt);
    const recentAnchors = explicitAnchors.filter((a) => a.year >= today.getFullYear() - 1).sort((a, b) => b.dt - a.dt);
    anchor = futureEvAnchors[0] || futureAnyAnchors[0] || recentAnchors[0] || null;
  }

  const resolveInferredYear = (mi, ctxStr, isDeadlineHint = false) => {
    const preYear = ctxStr.match(/\b(20\d{2})\s*-?\s*yil/i);
    if (preYear) return Number(preYear[1]);
    if (anchor) {
      if (isDeadlineHint) {
        return mi <= anchor.month ? anchor.year : anchor.year - 1;
      }
      if (anchor.month <= 2 && mi >= 9) return anchor.year - 1;
      if (anchor.month >= 9 && mi <= 2) return anchor.year + 1;
      return anchor.year;
    }
    if (postedDay) {
      let y = postedDay.getFullYear();
      if (mi < postedDay.getMonth() - 2) y += 1;
      return y;
    }
    let y = today.getFullYear();
    if (today.getMonth() >= 9 && mi <= 3) y += 1;
    return y;
  };

  // Pass 2: Har bir sanani mahalliy kontekst + qator konteksti bo'yicha ajratish
  const candidates = [];
  for (const { rawLine, lineNorm, isEvLine } of parsedLines) {
    const lineIsDeadline = DEADLINE_CTX_RE.test(lineNorm) || /⏳|⏰/.test(rawLine);
    const lineIsEvent = isEvLine;

    const pushCandidate = (dt, matchIndex = 0, matchedText = '') => {
      if (!dt) return;
      const before = lineNorm.slice(Math.max(0, matchIndex - 36), matchIndex);
      const after = lineNorm.slice(matchIndex + matchedText.length, Math.min(lineNorm.length, matchIndex + matchedText.length + 26));
      const localCtx = `${before} ${matchedText} ${after}`;
      const mLower = String(matchedText || '').toLowerCase();

      const localDeadline = /(?:gacha|qadar)\b/.test(mLower) || DEADLINE_CTX_RE.test(localCtx);
      const localEvent = EVENT_CTX_RE.test(localCtx) && !/(?:gacha|qadar)\b/.test(mLower);

      let kind = 'other';
      if (localDeadline && !localEvent) {
        kind = 'deadline';
      } else if (localEvent && !localDeadline) {
        kind = 'event';
      } else if (localDeadline && localEvent) {
        kind = /(?:gacha|qadar)\b/.test(mLower) || DEADLINE_CTX_RE.test(before) ? 'deadline' : 'event';
      } else if (lineIsDeadline && !lineIsEvent) {
        kind = 'deadline';
      } else if (lineIsEvent && !lineIsDeadline) {
        kind = 'event';
      } else if (lineIsDeadline && lineIsEvent) {
        kind = /(?:gacha|qadar)\b/.test(mLower) ? 'deadline' : 'event';
      }

      const baseScore = kind === 'deadline' ? 100 : kind === 'event' ? 55 : 10;
      let ctxDelta = 0;
      if (/(?:gacha|qadar)\b/.test(mLower) || /\b(deadline|oxirgi\s+muddat|so'?nggi\s+muddat|until|apply\s+before)\b/.test(localCtx)) {
        ctxDelta += 35;
      } else if (/(?:dan|boshlab)\b/.test(mLower) && !/(?:gacha|qadar)\b/.test(mLower)) {
        ctxDelta -= 20;
      }

      candidates.push({
        dt,
        kind,
        score: baseScore + ctxDelta,
        iso: formatIsoDate(dt),
        label: formatCanonUzDate(dt, today.getFullYear()),
      });
    };

    const usedSpans = [];
    const spanOverlaps = (start, end) => usedSpans.some(([s, e]) => start < e && end > s);

    // 1. YYYY-yil DD-month (e.g. "2026-yil 25-dekabr", "2025-yilning 20-dekabrigacha")
    const reYearFirst = new RegExp(`\\b(20\\d{2})\\s*-?\\s*yil(?:ning|gi|i)?\\s*(?:\\d{1,2}\\s*[-–—]\\s*)?(\\d{1,2})\\s*[-–.]?\\s*(${MONTH_RE})(?:gacha|qadar|ga|da|dan|ning|i)?\\b`, 'gi');
    let m;
    while ((m = reYearFirst.exec(lineNorm))) {
      usedSpans.push([m.index, m.index + m[0].length]);
      const y = Number(m[1]);
      const day = Number(m[2]);
      const mi = ALL_MONTHS_MAP[m[3].toLowerCase()];
      pushCandidate(makeValidDate(y, mi, day), m.index, m[0]);
    }

    // 2. Day-month / range: "20-25 dekabr 2026", "25-dekabrgacha", "25 December 2026", "25 dekabrya"
    const reDayMonth = new RegExp(`(?:\\b\\d{1,2}\\s*[-–—]\\s*)?\\b(\\d{1,2})\\s*[-–.]?\\s*(${MONTH_RE})(?:gacha|qadar|ga|da|dan|ning|i)?(?:\\s*,?\\s*(20\\d{2})(?:\\s*-?\\s*yil)?)?\\b`, 'gi');
    while ((m = reDayMonth.exec(lineNorm))) {
      if (spanOverlaps(m.index, m.index + m[0].length)) continue;
      usedSpans.push([m.index, m.index + m[0].length]);
      const day = Number(m[1]);
      const mi = ALL_MONTHS_MAP[m[2].toLowerCase()];
      const ctxPrefix = lineNorm.slice(Math.max(0, m.index - 22), m.index);
      const isDlHint = lineIsDeadline || /(?:gacha|qadar)\b/i.test(m[0]);
      const y = m[3] ? Number(m[3]) : resolveInferredYear(mi, ctxPrefix, isDlHint);
      pushCandidate(makeValidDate(y, mi, day), m.index, m[0]);
    }

    // 3. English Month-first: "December 25, 2026", "Dec 20-25", "Jan 15, 2027"
    const reMonthFirst = new RegExp(`\\b(${MONTH_RE})\\s+(?:\\d{1,2}\\s*[-–—]\\s*)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?\\b`, 'gi');
    while ((m = reMonthFirst.exec(lineNorm))) {
      if (spanOverlaps(m.index, m.index + m[0].length)) continue;
      usedSpans.push([m.index, m.index + m[0].length]);
      const mi = ALL_MONTHS_MAP[m[1].toLowerCase()];
      const day = Number(m[2]);
      const y = m[3] ? Number(m[3]) : resolveInferredYear(mi, '', lineIsDeadline);
      pushCandidate(makeValidDate(y, mi, day), m.index, m[0]);
    }

    // 4. ISO YYYY-MM-DD
    const reIso = /\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/g;
    while ((m = reIso.exec(lineNorm))) {
      usedSpans.push([m.index, m.index + m[0].length]);
      pushCandidate(makeValidDate(Number(m[1]), Number(m[2]) - 1, Number(m[3])), m.index, m[0]);
    }

    // 5. Numeric DD.MM.YYYY or DD/MM/YYYY
    const reNum = /\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/g;
    while ((m = reNum.exec(lineNorm))) {
      if (spanOverlaps(m.index, m.index + m[0].length)) continue;
      usedSpans.push([m.index, m.index + m[0].length]);
      pushCandidate(makeValidDate(Number(m[3]), Number(m[2]) - 1, Number(m[1])), m.index, m[0]);
    }

    // 5b. Yilsiz qisqa DD.MM / DD/MM faqat deadline/event qatorida (vaqt HH:MM yoki foizlardan himoyalangan)
    if (lineIsDeadline || lineIsEvent) {
      const reShortNum = /\b(\d{1,2})[./](\d{1,2})(?:gacha|qadar|da)?\b/g;
      while ((m = reShortNum.exec(lineNorm))) {
        if (spanOverlaps(m.index, m.index + m[0].length)) continue;
        const prevCh = lineNorm[m.index - 1] || '';
        const nextCh = lineNorm[m.index + m[0].length] || '';
        if (prevCh === ':' || nextCh === ':' || nextCh === '%') continue;
        const dd = Number(m[1]);
        const mm = Number(m[2]);
        if (mm < 1 || mm > 12 || dd < 1 || dd > 31) continue;
        const ctxPrefix = lineNorm.slice(Math.max(0, m.index - 22), m.index);
        const isDlHint = lineIsDeadline || /(?:gacha|qadar)\b/i.test(m[0]);
        const y = resolveInferredYear(mm - 1, ctxPrefix, isDlHint);
        pushCandidate(makeValidDate(y, mm - 1, dd), m.index, m[0]);
      }
    }

    // 6. Relative dates on explicit deadline/event lines anchored to postedAt
    if ((lineIsDeadline || lineIsEvent) && postedDay) {
      if (/\bbugun\b/.test(lineNorm)) pushCandidate(new Date(postedDay.getTime()), 0, 'bugun');
      if (/\bertaga\b/.test(lineNorm)) pushCandidate(new Date(postedDay.getTime() + 86400000), 0, 'ertaga');
      if (/\bindinga\b/.test(lineNorm)) pushCandidate(new Date(postedDay.getTime() + 2 * 86400000), 0, 'indinga');
      if (/\bkelasi\s+hafta\b/.test(lineNorm)) pushCandidate(new Date(postedDay.getTime() + 7 * 86400000), 0, 'kelasi hafta');
      if (/\boy\s+(?:oxiri|yakuni)(?:gacha)?\b/.test(lineNorm)) {
        const monthEnd = new Date(postedDay.getFullYear(), postedDay.getMonth() + 1, 0);
        pushCandidate(monthEnd, 0, 'oy oxirigacha');
      }
    }
  }

  // Pass 3: Deadline va O'tadigan kunni QAT'IY ajratish
  if (!candidates.length) return emptyRes(false);

  const deadlineAll = candidates.filter((c) => c.kind === 'deadline');
  const eventAll = candidates.filter((c) => c.kind === 'event');
  const otherAll = candidates.filter((c) => c.kind === 'other');
  const byScoreThenDate = (a, b) => (b.score !== a.score ? b.score - a.score : a.dt - b.dt);

  if (deadlineAll.length > 0) {
    const futureDeadlines = deadlineAll.filter((c) => c.dt >= today).sort(byScoreThenDate);
    // Agar postda aniq deadline (qabul/ro'yxat muddati) berilgan bo'lsa va u ALLAQACHON o'tib ketgan bo'lsa —
    // kelajakdagi tadbir kuniga qarab qolib ketmaymiz, post muddati tugagan!
    if (futureDeadlines.length === 0) return emptyRes(true);

    const bestDeadline = futureDeadlines[0];
    const futureEvents = eventAll.filter((c) => c.dt >= today).sort(byScoreThenDate);
    const bestEvent = futureEvents.find((c) => c.dt >= bestDeadline.dt) || futureEvents[0] || null;
    return {
      found: true,
      expired: false,
      days: Math.round((bestDeadline.dt - today) / 86400000),
      label: bestDeadline.label,
      iso: bestDeadline.iso,
      deadlineLabel: bestDeadline.label,
      deadlineIso: bestDeadline.iso,
      eventLabel: bestEvent ? bestEvent.label : '',
      eventIso: bestEvent ? bestEvent.iso : '',
    };
  }

  const futureEvents = eventAll.filter((c) => c.dt >= today).sort(byScoreThenDate);
  if (futureEvents.length > 0) {
    const bestEvent = futureEvents[0];
    return {
      found: true,
      expired: false,
      days: Math.round((bestEvent.dt - today) / 86400000),
      label: bestEvent.label,
      iso: bestEvent.iso,
      deadlineLabel: '',
      deadlineIso: '',
      eventLabel: bestEvent.label,
      eventIso: bestEvent.iso,
    };
  }

  const futureOther = otherAll.filter((c) => c.dt >= today).sort(byScoreThenDate);
  if (futureOther.length > 0) {
    const bestOther = futureOther[0];
    const isEventMod = moduleId === 'events' || moduleId === 'volunteering';
    return {
      found: true,
      expired: false,
      days: Math.round((bestOther.dt - today) / 86400000),
      label: bestOther.label,
      iso: bestOther.iso,
      deadlineLabel: isEventMod ? '' : bestOther.label,
      deadlineIso: isEventMod ? '' : bestOther.iso,
      eventLabel: isEventMod ? bestOther.label : '',
      eventIso: isEventMod ? bestOther.iso : '',
    };
  }

  return emptyRes(true);
}

function classifyPost(text, handle, channelTitle, messageId, enabled, forcedModule, suffix = '', postedAt = 0) {
  const clean = (text || '').trim();
  if (clean.length < (forcedModule ? 25 : 60)) return null;

  const rawLines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
  const meaningfulLines = rawLines.filter((l) => !BOILERPLATE_FOOTER_RE.test(normalizeUzbekTextForClassifier(l)));
  const scoringText = normalizeUzbekTextForClassifier((meaningfulLines.length > 0 ? meaningfulLines : rawLines).join('\n'));
  const lower = scoringText.toLowerCase();

  // Sport match hisobotlari (shaxmat partiyasi, futbol, gollar, FIDE, Kun.uz hisoboti) hech qachon musobaqa e'loni emas!
  if (SPORTS_OR_NEWS_REPORT_RE.test(lower)) return null;

  const hasParticipationCta = PARTICIPATION_CTA_RE.test(lower);
  const metaNorm = normalizeUzbekTextForClassifier(`${handle || ''} ${channelTitle || ''} ${clean}`);
  if (NEWS_OUTLET_HANDLE_OR_DOMAIN_RE.test(metaNorm) && !hasParticipationCta) {
    return null;
  }

  let best = forcedModule || null;
  let bestScore = forcedModule ? 99 : 0;
  if (!forcedModule) {
    for (const mod of PRIORITY) {
      if (!enabled[mod]) continue;
      const sig = SIGNALS[mod];
      const strongHits = sig.strong.filter((x) => x.test(lower)).length;
      if (strongHits < 1) continue; // kuchli belgi bo'lmasa — bu bo'lim emas
      const score = strongHits * 3 + sig.weak.filter((x) => x.test(lower)).length;
      if (score > bestScore) {
        best = mod;
        bestScore = score;
      }
    }
    if (!best) return null;
    if (NEGATIVE.some((n) => n.test(lower)) && bestScore < 6) return null;
    if (/ob-havo|harorat\s*[+\-]|donald tramp|rasmiy sahifalari\s*:|lavozimiga tanlov/i.test(lower)) return null;
  }

  // Tabrik, g'oliblar e'loni va mukofotlash postlarini barcha bo'limlarda QAT'IY rad etamiz!
  if (CONGRATS_OR_WINNER_RE.test(lower)) return null;

  const d = extractBestPostDate(clean, best, postedAt);
  if (d.expired) return null; // postdagi barcha sanalar o'tib ketgan

  const hasUpcomingCta = UPCOMING_CTA_RE.test(lower);
  if (PAST_RECAP_RE.test(lower)) {
    // Bo'lib o'tgan hisobot faqatgina kelgusi aniq sana VA yangi qabul/ro'yxatdan o'tish chaqiruvi bo'lsagina ruxsat etiladi
    if (!(d.found && !d.expired && hasParticipationCta)) return null;
  }
  if (best === 'competitions' && !forcedModule) {
    const explicitCompTerm = /hackathon|xakaton|hakaton|ideathon|datathon|olimpiada|olympiad|\btanlov\b|case[-\s]?championship|coding[-\s]?challenge/i.test(lower);
    if (!explicitCompTerm && !hasParticipationCta) return null;
  }
  if (!d.found) {
    // Kelajak sanasi ko'rsatilmagan bo'lsa, faqat aniq kelgusi e'lon / ochiq qabul chaqiruvi bo'lsagina (va 21 kundan eski bo'lmasa) qoldiramiz
    if (!forcedModule && !hasUpcomingCta) return null;
    if (!forcedModule && postedAt > 0 && Date.now() / 1000 - postedAt > 21 * 86400) return null;
  }

  const lines = meaningfulLines.length > 0 ? meaningfulLines : rawLines;
  const { title, titleIdx, cleanedLines } = extractCleanPostTitle(lines);
  const insightLines = cleanedLines.filter((_, idx) => idx !== titleIdx);
  const insight = insightLines.join(' ').slice(0, 140);
  const url = (clean.match(/https?:\/\/\S+/) || [])[0] || '';
  const pick = (re) => ((scoringText.match(re) || clean.match(re) || [])[1] || '').trim();
  const organizer = pick(/(?:Tashkilotchi|Muassasa|OTM)\s*[:\-–]\s*([^\n]+)/i) || channelTitle;

  const base = {
    id: `${best}-${handle}-${messageId}${suffix}`,
    moduleId: best,
    title,
    insight,
    topics: detectPostTopics(lower, best),
    daysRemaining: d.days,
    deadlineFormatted: d.deadlineLabel || '',
    deadlineIso: d.deadlineIso || '',
    eventDateFormatted: d.eventLabel || '',
    eventDateIso: d.eventIso || '',
    channelHandle: handle,
    channelTitle,
    registrationLink: url,
    sourceUrl: `https://t.me/${String(handle).replace(/^@/, '')}/${messageId}`,
  };

  if (best === 'conferences') {
    const free = /bepul|tekin|to['‘’ʻ]?lovsiz/i.test(lower);
    return {
      ...base,
      organizer,
      journalName: pick(/(?:Jurnal|To['‘’ʻ]?plam)\s*[:\-–]\s*([^\n]+)/i),
      publishDate: pick(/(?:Nashr|Publish)\s*[:\-–]\s*([^\n]+)/i),
      submissionType: /avtoreferat/i.test(lower) ? 'Avtoreferat' : /tezis/i.test(lower) && !/maqola/i.test(lower) ? 'Tezis' : /maqola/i.test(lower) && !/tezis/i.test(lower) ? 'Maqola' : 'Maqola / Tezis',
      scope: /osiyo|asia/i.test(lower) ? 'Mintaqaviy (Osiyo)' : /xalqaro|international/i.test(lower) ? 'Xalqaro' : 'Mahalliy',
      feeType: free ? 'Tekin' : 'Pulli',
      feeAmount: free ? 'Bepul' : pick(/(?:To['‘’ʻ]?lov|Narxi)\s*[:\-–]\s*([^\n]+)/i),
      extractedFromDigest: Boolean(suffix),
    };
  }
  if (best === 'events') {
    return {
      ...base,
      category: /hackathon|xakaton|hakaton|ideathon|datathon/i.test(lower)
        ? 'Hackathon'
        : /zakovat|breyn/i.test(lower)
        ? 'Zakovat'
        : /debat|munozara/i.test(lower)
        ? 'Debate'
        : /seminar|webinar|vebinar|master|trening|workshop|pitch day/i.test(lower)
        ? 'Seminar'
        : 'Tadbir',
      dateFormatted: d.eventLabel || d.label || '',
      location: pick(/(?:Manzil|Joy|Joyi)\s*[:\-–]\s*([^\n]+)/i) || (/online|onlayn|zoom/i.test(lower) ? 'Onlayn' : ''),
      organizer,
    };
  }
  if (best === 'volunteering') {
    return {
      ...base,
      eventDates: d.eventLabel || d.label || '',
      quotaLimit: pick(/(?:Kvota|O['‘’ʻ]?rin(?:lar)?)\s*[:\-–]\s*([^\n]+)/i),
      requirements: pick(/(?:Talablar)\s*[:\-–]\s*([^\n]+)/i),
    };
  }
  if (best === 'scholarships') {
    const pickedCountry = pick(/(?:Davlat|Mamlakat)\s*[:\-–]\s*([^\n]+)/i);
    const inferredCountry = pickedCountry || (
      /\b(aqsh|usa|america|fulbright|hansen|techgirls)\b/i.test(lower) ? 'AQSH' :
      /\b(germaniya|germany|daad)\b/i.test(lower) ? 'Germaniya' :
      /\b(koreya|korea|gks|koica)\b/i.test(lower) ? 'Janubiy Koreya' :
      /\b(yaponiya|japan|mext|jica)\b/i.test(lower) ? 'Yaponiya' :
      /\b(angliya|britaniya|chevening|oxford|cambridge)\b/i.test(lower) ? 'Buyuk Britaniya' :
      /\b(vengriya|hungary|hungaricum)\b/i.test(lower) ? 'Vengriya' :
      /\b(turkiya|turkey|turkiye)\b/i.test(lower) ? 'Turkiya' :
      /\b(xitoy|china|csc)\b/i.test(lower) ? 'Xitoy' :
      /\b(italiya|italy)\b/i.test(lower) ? 'Italiya' :
      /\b(polsha|poland)\b/i.test(lower) ? 'Polsha' :
      /\b(yevropa|evropa|europe|erasmus)\b/i.test(lower) ? 'Yevropa' :
      /\b(qozog'?iston|kazakhstan)\b/i.test(lower) ? 'Qozog‘iston' :
      /\b(baa|dubay|dubai|uae)\b/i.test(lower) ? 'BAA' : ''
    );
    return {
      ...base,
      programType: /exchange|almashinuv/i.test(lower) ? 'Exchange' : /grant|fellowship/i.test(lower) ? 'Grant' : 'Stipendiya',
      country: inferredCountry,
      stipendAmount: pick(/(?:Stipendiya|Grant)\s*[:\-–]\s*([^\n]+)/i) || (/fully funded|to['‘’ʻ]?liq qoplan|to['‘’ʻ]?liq moliyalashtiril/i.test(lower) ? 'To‘liq qoplanadi' : ''),
      requirements: pick(/(?:Talablar)\s*[:\-–]\s*([^\n]+)/i),
    };
  }
  const isHack = /hackathon|xakaton|hakaton|ideathon|datathon/i.test(lower);
  const isOlymp = /olimpiada|olympiad|\bicpc\b/i.test(lower);
  const stage = /respublika|xalqaro|final/i.test(lower)
    ? 'Respublika bosqichi'
    : /universitet|fakultet|otm|institut|kafedra/i.test(lower)
    ? 'Universitet bosqichi'
    : isHack
    ? 'Respublika bosqichi'
    : 'Universitet bosqichi';
  const pickedPrize = pick(/(?:Mukofot|Sovrin|Pul mukofoti)\s*[:\-–]\s*([^\n]+)/i);
  const inferredPrizeMatch = !pickedPrize
    ? clean.match(/(?:mukofot|sovrin|jamg['‘’ʻ]?arma|prize|yutuq)[^\n]{0,28}?(\d[\d\s.,]{0,12}\s*(?:mln|million|ming|mlrd|usd|\$|yevro|eur|so['‘’ʻ]?m))/i) ||
      clean.match(/(\$\s*\d[\d\s.,]{1,10}|\d[\d\s.,]{0,10}\s*(?:mln|million|mlrd)\s*(?:so['‘’ʻ]?m|usd|dollar))/i)
    : null;
  return {
    ...base,
    compType: isHack ? 'Hackathon' : isOlymp ? 'Olimpiada' : 'Tanlov',
    category: isHack ? 'Hackathon' : isOlymp ? 'Olimpiada' : 'Tanlov',
    currentStage: stage,
    prizePool: pickedPrize || (inferredPrizeMatch ? inferredPrizeMatch[1].trim() : ''),
    stageOrder: pick(/(?:Bosqichlar)\s*[:\-–]\s*([^\n]+)/i),
    requiredDocs: pick(/(?:Hujjatlar)\s*[:\-–]\s*([^\n]+)/i),
  };
}

function extractInsights(text, handle, channelTitle, messageId, enabled, postedAt = 0) {
  const clean = (text || '').trim();
  const blocks = clean
    .split(/(?=(?:^|\n)\s*\d+[\.\)]\s+)/g)
    .map((b) => b.trim())
    .filter((b) => /^\d+[\.\)]\s+/.test(b));
  const isDigest = enabled.conferences && blocks.length >= 2 && /anjuman|konferensiya/i.test(clean);
  if (isDigest) {
    return blocks
      .map((b, i) => classifyPost(b.replace(/^\d+[\.\)]\s+/, ''), handle, channelTitle, messageId, enabled, 'conferences', `-d${i}`, postedAt))
      .filter(Boolean);
  }
  const one = classifyPost(clean, handle, channelTitle, messageId, enabled, null, '', postedAt);
  return one ? [one] : [];
}

// ============================================================================
// PAPKALAR: Parallel MTProto GetDialogs (folder=0, folder=1) + GetDialogFilters + Memory Cache
// ============================================================================
async function fetchFolderData(client, forceRefresh = false, userKey = 'default') {
  const cached = userFolderCacheMap.get(userKey);
  if (!forceRefresh && cached?.data && Date.now() - cached.ts < 180000) {
    return cached.data;
  }

  const g = await getGramJs();
  const normId = (v) => String(v ?? '').replace(/^-100/, '').replace(/^-/, '');
  const chatMap = new Map(); // normId -> { id, entity, title, username, isChannel, isGroup }

  const registerEntity = (ent, fallbackTitle = '') => {
    if (!ent) return;
    const cls = ent.className || '';
    if (cls === 'ChannelForbidden' || cls === 'ChatForbidden' || cls === 'ChatEmpty' || cls === 'UserEmpty') {
      return;
    }
    if (ent.left || ent.deactivated) return;
    const isChan = cls === 'Channel' || Boolean(ent.broadcast) || Boolean(ent.megagroup);
    const isGrp = cls === 'Chat' || Boolean(ent.megagroup);
    if (!isChan && !isGrp) return;
    const id = normId(ent.id);
    if (!id || id === '0') return;

    if (ent.accessHash !== undefined && ent.min) {
      ent.min = false;
    }

    const existing = chatMap.get(id);
    const title = ent.title || fallbackTitle || existing?.title || ent.username || `Chat ${id}`;
    chatMap.set(id, {
      id,
      entity: ent,
      title,
      username: ent.username || existing?.username || '',
      isChannel: isChan && !ent.megagroup,
      isGroup: isGrp,
    });
  };

  // 1. Asosiy (folderId=0), Arxiv (folderId=1) va GetDialogFilters uchalasini PARALLEL (<180ms) olamiz!
  const invokeGetDialogs = async (folderId) => {
    if (!g?.Api?.messages?.GetDialogs) return null;
    try {
      return await client.invoke(
        new g.Api.messages.GetDialogs({
          offsetDate: 0,
          offsetId: 0,
          offsetPeer: new g.Api.InputPeerEmpty(),
          limit: 100,
          hash: 0,
          folderId,
        })
      );
    } catch {
      return null;
    }
  };

  const invokeGetFilters = async () => {
    if (!g?.Api?.messages?.GetDialogFilters) return null;
    try {
      return await client.invoke(new g.Api.messages.GetDialogFilters());
    } catch {
      return null;
    }
  };

  const [resMain, resArch, rawFilters] = await Promise.all([
    invokeGetDialogs(0),
    invokeGetDialogs(1),
    invokeGetFilters(),
  ]);

  for (const res of [resMain, resArch]) {
    if (!res) continue;
    const dialogPeerIds = new Set();
    for (const d of res.dialogs || []) {
      const pid = normId(d?.peer?.channelId ?? d?.peer?.chatId ?? '');
      if (pid) dialogPeerIds.add(pid);
    }
    for (const c of res.chats || []) {
      const cid = normId(c?.id);
      if (dialogPeerIds.size === 0 || dialogPeerIds.has(cid)) {
        registerEntity(c);
      }
    }
  }

  // Agar raw GetDialogs bo'sh qaytgan bo'lsa, fallback sifatida client.getDialogs ishlatamiz
  if (chatMap.size === 0) {
    try {
      const dlgs = await client.getDialogs({ limit: 100 });
      for (const d of dlgs || []) {
        if (d?.entity) registerEntity(d.entity, d.title);
      }
    } catch {}
  }

  const rawFilterList = Array.isArray(rawFilters)
    ? rawFilters
    : Array.isArray(rawFilters?.filters)
    ? rawFilters.filters
    : [];

  // Agar papka ichida chatMap'da yo'q kanal bo'lsa, Api.channels.GetChannels orqali bitta paketda tortib olamiz
  const missingChannels = [];
  for (const f of rawFilterList) {
    const peers = [...(f.includePeers || []), ...(f.pinnedPeers || [])];
    for (const p of peers) {
      if (p?.channelId && p?.accessHash && !chatMap.has(normId(p.channelId))) {
        if (g?.Api?.InputChannel) {
          missingChannels.push(
            new g.Api.InputChannel({ channelId: p.channelId, accessHash: p.accessHash })
          );
        }
      }
    }
  }
  if (missingChannels.length > 0 && g?.Api?.channels?.GetChannels) {
    try {
      const chRes = await client.invoke(
        new g.Api.channels.GetChannels({ id: missingChannels.slice(0, 100) })
      );
      for (const c of chRes?.chats || []) {
        registerEntity(c);
      }
    } catch {}
  }

  const allDialogs = Array.from(chatMap.values()).sort(
    (a, b) => Number(b.isChannel) - Number(a.isChannel)
  );
  const onlyChannels = allDialogs.filter((d) => d.isChannel);
  const onlyGroups = allDialogs.filter((d) => d.isGroup);

  const folders = [
    {
      id: 'all',
      title: 'Barcha kanallar va guruhlar',
      chatsCount: allDialogs.length,
      entityIds: allDialogs.map((d) => d.id),
    },
  ];

  for (const f of rawFilterList) {
    const title = typeof f.title === 'string' ? f.title.trim() : (f.title?.text || '').trim();
    if (!title) continue;
    const peerKey = (p) => normId(p?.channelId ?? p?.chatId ?? p?.userId ?? '');
    const include = new Set((f.includePeers || []).map(peerKey).filter(Boolean));
    const pinned = new Set((f.pinnedPeers || []).map(peerKey).filter(Boolean));
    const exclude = new Set((f.excludePeers || []).map(peerKey).filter(Boolean));

    const members = allDialogs.filter((d) => {
      if (exclude.has(d.id)) return false;
      if (include.has(d.id) || pinned.has(d.id)) return true;
      if (f.broadcasts && d.isChannel) return true;
      if (f.groups && d.isGroup) return true;
      return false;
    });

    folders.push({
      id: `folder_${f.id ?? title.replace(/\s+/g, '_')}`,
      title,
      chatsCount: members.length,
      entityIds: members.map((d) => d.id),
    });
  }

  if (onlyChannels.length > 0) {
    folders.push({
      id: 'smart_channels',
      title: 'Faqat Kanallar',
      chatsCount: onlyChannels.length,
      entityIds: onlyChannels.map((d) => d.id),
    });
  }
  if (onlyGroups.length > 0) {
    folders.push({
      id: 'smart_groups',
      title: 'Faqat Guruhlar',
      chatsCount: onlyGroups.length,
      entityIds: onlyGroups.map((d) => d.id),
    });
  }

  console.log(
    `📁 [Papkalar] Jami ${allDialogs.length} ta chat (${onlyChannels.length} kanal, ${onlyGroups.length} guruh) va ${folders.length} ta papka tayyor.`
  );

  const result = {
    dialogs: allDialogs,
    folders,
    chats: allDialogs.map((d) => ({
      id: `chat_${d.id}`,
      title: d.title,
      username: d.username,
      isChannel: d.isChannel,
      chatsCount: 1,
      folders: folders.filter((f) => f.entityIds.includes(d.id)).map((f) => f.id),
    })),
  };
  if (allDialogs.length > 0) {
    userFolderCacheMap.set(userKey, { ts: Date.now(), data: result });
  }
  return result;
}

function publicFolders(fd) {
  return fd.folders.map(({ id, title, chatsCount }) => ({ id, title, chatsCount }));
}

// Avtomatik tadbir eslatmalari: savatdagi bugungi yoki ertangi tadbirlar uchun Telegramga eslatma yuboradi
async function checkAndDispatchDueReminders() {
  if (!BOT_TOKEN) return;
  try {
    const db = loadAllUsersDb();
    const today = todayKey();
    const tomorrowDt = new Date(Date.now() + 86400000);
    const tomorrow = `${tomorrowDt.getFullYear()}-${String(tomorrowDt.getMonth() + 1).padStart(2, '0')}-${String(tomorrowDt.getDate()).padStart(2, '0')}`;
    const tgBase = `https://api.telegram.org/bot${BOT_TOKEN}`;
    const esc = (s) => String(s || '').replace(/[<>&]/g, '');
    const sentChats = new Set();
    let dbDirty = false;

    for (const [uk, rec] of Object.entries(db.users || {})) {
      if (!rec || !Array.isArray(rec.savedReminders) || rec.savedReminders.length === 0) continue;
      const chatId = String(rec.session?.telegramId || (uk.startsWith('tg_') ? uk.slice(3) : '')).trim();
      if (!chatId || !/^\d+$/.test(chatId) || sentChats.has(chatId)) continue;

      const dueItems = rec.savedReminders.filter((r) => {
        if (!r || r.reminderEnabled === false) return false;
        if (r.notifiedOnDateKey === today) return false;
        const dk = String(r.targetDateKey || '');
        return dk === today || dk === tomorrow;
      });

      if (dueItems.length === 0) continue;
      sentChats.add(chatId);

      const lines = dueItems.slice(0, 6).map((it, i) => {
        const when = it.targetDateKey === today ? 'Bugun' : 'Ertaga';
        return `${i + 1}. <b>${esc(it.title)}</b> (${when} • ${esc(it.humanDateLabel || it.targetDateKey)})`;
      });
      const res = await tgApiCall(tgBase, 'sendMessage', {
        chat_id: chatId,
        text: [`<b>acc.asis — Yaqinlashayotgan Tadbir Eslatmasi</b>`, ``, ...lines].join('\n'),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: {
          inline_keyboard: [[{ text: 'Kalendarni Ochish (Mini App)', web_app: { url: PUBLIC_MINI_APP_URL } }]],
        },
      });
      if (res?.ok) {
        const dueIds = new Set(dueItems.map((x) => x.id));
        rec.savedReminders = rec.savedReminders.map((r) =>
          dueIds.has(r.id) ? { ...r, notifiedOnDateKey: today, notifiedAt: Date.now() } : r
        );
        dbDirty = true;
      }
    }
    if (dbDirty) saveAllUsersDb(db);
  } catch {}
}

async function autoRefreshAdminSharedFeed() {
  try {
    const db = loadAllUsersDb();
    const adminKey = `tg_${ADMIN_TELEGRAM_ID}`;
    const adminRec =
      db.users?.[adminKey] ||
      Object.values(db.users || {}).find(
        (u) => u && u.sessionString && !isDemoTokenOrRecord(u.sessionString, u) && String(u.session?.telegramId || '') === ADMIN_TELEGRAM_ID
      );
    if (!adminRec || !adminRec.sessionString) return;

    const client = await getOrRestoreAuthenticatedClient(adminRec.userKey || adminKey, adminRec.clientSecret || '', adminRec.sessionString, adminRec.session);
    if (!client) return;
    const g = await getGramJs();
    const fd = await fetchFolderData(client, false, adminRec.userKey || adminKey);
    const targets = [...(fd.dialogs || [])].sort((a, b) => Number(b.isChannel) - Number(a.isChannel));
    const selected = Array.isArray(adminRec.selectedFolderIds) && adminRec.selectedFolderIds.length > 0 ? adminRec.selectedFolderIds : ['all'];
    const enabled = { events: true, conferences: true, volunteering: true, scholarships: true, competitions: true };
    const all = [];
    const seen = new Set();
    let cursor = 0;
    const CONCURRENCY = Math.min(6, Math.max(1, targets.length));

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= targets.length) break;
        const dlg = targets[idx];
        const ent = dlg.entity;
        const handle = ent?.username || `c/${String(dlg.id ?? '')}`;
        const title = dlg.title || ent?.title || handle;
        try {
          const msgs = g?.Api?.messages?.GetHistory
            ? (await client.invoke(new g.Api.messages.GetHistory({ peer: ent, offsetId: 0, offsetDate: 0, addOffset: 0, limit: dlg.isChannel ? 30 : 18, maxId: 0, minId: 0, hash: 0 })))?.messages || []
            : await client.getMessages(ent, { limit: dlg.isChannel ? 30 : 18 });
          for (const m of msgs) {
            const txt = m?.message;
            if (!txt || txt.length < 30) continue;
            const items = extractInsights(txt, handle, title, m.id, enabled, m.date || 0);
            for (const it of items) {
              if (!seen.has(it.id)) {
                seen.add(it.id);
                all.push(it);
              }
            }
          }
        } catch {}
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    const freshRec = loadUserSession(adminRec.userKey || adminKey, adminRec.clientSecret || '', adminRec.sessionString);
    if (freshRec) {
      saveUserSession(adminRec.userKey || adminKey, {
        ...freshRec,
        folders: fd.dialogs.length > 0 ? publicFolders(fd) : freshRec.folders || [],
        chats: fd.chats.length > 0 ? fd.chats : freshRec.chats || [],
        selectedFolderIds: selected,
        insights: all.length > 0 ? all : freshRec.insights || [],
      });
      console.log(`🔄 [Avto Yangilash] Umumiy baza yangilandi: ${all.length} ta e'lon (${targets.length} chat).`);
    }
  } catch (e) {
    console.log('Auto refresh note:', e?.message || e);
  }
}

const PORT = Number(process.env.PORT || 4000);
const server = http.createServer(handleRequest);

server.listen(PORT, '0.0.0.0', async () => {
  await hydrateUsersDbFromR2();
  ensurePermanentDemoSeedInDb();
  console.log(`\n==================================================================`);
  console.log(`  🖥  acc.asis — SERVER ISHGA TUSHDI (8x Parallel Turbo MTProto)`);
  console.log(`  • Manzil : http://localhost:${PORT}`);
  console.log(`  • Admin  : ID ${ADMIN_TELEGRAM_ID} (Umumiy Ochiq Oqim)`);
  console.log(`==================================================================\n`);
  if (!process.env.DISABLE_BOT_POLLING) {
    pollTelegramBot();
  }
  setInterval(checkAndDispatchDueReminders, 15 * 60 * 1000);
  setInterval(autoRefreshAdminSharedFeed, 30 * 60 * 1000);
});
