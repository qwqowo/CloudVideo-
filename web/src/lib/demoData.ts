import type { MediaCategory, PersonalStatsSummary, TorrentsResponse, TorrentSummary } from '../types';

interface ArtworkSpec {
  title: string;
  enTitle: string;
  director: string;
  year: string;
  palette: [string, string, string, string]; // deep, mid, highlight, horizon
  composition: 'horizon' | 'monolith' | 'mist' | 'eclipse' | 'corridor' | 'tide' | 'velvet' | 'dusk';
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Photographic-toned minimalist film-still compositions (zero cartoon shapes, zero neon).
 * Wide (16:9) backdrops stay PURE & TEXT-FREE so HTML cinema titles never double-render.
 * Vertical (2:3) posters follow Criterion / Swiss archival poster typography.
 */
function compositionLayers(spec: ArtworkSpec, w: number, h: number, uid: string): string {
  const [c0, c1, c2, c3] = spec.palette;
  switch (spec.composition) {
    case 'horizon': // Dune — sunlit desert horizon & deep warm shadow
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <ellipse cx="${w * 0.68}" cy="${h * 0.44}" rx="${w * 0.34}" ry="${h * 0.28}" fill="url(#r_${uid})" opacity="0.65"/>
        <path d="M0 ${h * 0.68} C${w * 0.25} ${h * 0.59}, ${w * 0.52} ${h * 0.66}, ${w} ${h * 0.58} L${w} ${h} L0 ${h} Z" fill="${c3}" opacity="0.55"/>
        <path d="M0 ${h * 0.78} C${w * 0.38} ${h * 0.72}, ${w * 0.72} ${h * 0.8}, ${w} ${h * 0.74} L${w} ${h} L0 ${h} Z" fill="${c0}" opacity="0.92"/>
      `;
    case 'mist': // Frieren — moonlit twilight ridge & quiet pale light
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <ellipse cx="${w * 0.64}" cy="${h * 0.28}" rx="${w * 0.32}" ry="${h * 0.32}" fill="url(#r_${uid})" opacity="0.55"/>
        <path d="M0 ${h * 0.66} Q${w * 0.36} ${h * 0.54} ${w * 0.68} ${h * 0.64} T${w} ${h * 0.6} L${w} ${h} L0 ${h} Z" fill="${c3}" opacity="0.45"/>
        <path d="M0 ${h * 0.78} Q${w * 0.5} ${h * 0.7} ${w} ${h * 0.76} L${w} ${h} L0 ${h} Z" fill="${c0}" opacity="0.88"/>
      `;
    case 'monolith': // Blade Runner 2049 — amber atmospheric haze & brutalist architectural silhouettes
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <ellipse cx="${w * 0.66}" cy="${h * 0.38}" rx="${w * 0.44}" ry="${h * 0.4}" fill="url(#r_${uid})" opacity="0.58"/>
        <rect x="${w * 0.56}" y="${h * 0.2}" width="${w * 0.14}" height="${h * 0.8}" fill="${c0}" opacity="0.72"/>
        <rect x="${w * 0.74}" y="${h * 0.34}" width="${w * 0.11}" height="${h * 0.66}" fill="${c0}" opacity="0.58"/>
        <rect x="${w * 0.36}" y="${h * 0.48}" width="${w * 0.16}" height="${h * 0.52}" fill="${c0}" opacity="0.48"/>
      `;
    case 'eclipse': // Interstellar — austere monochrome orbital arc
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <ellipse cx="${w * 0.64}" cy="${h * 0.44}" rx="${w * 0.42}" ry="${h * 0.055}" fill="none" stroke="${c2}" stroke-width="${Math.max(1.5, w * 0.004)}" opacity="0.65" transform="rotate(-11 ${w * 0.64} ${h * 0.44})"/>
        <ellipse cx="${w * 0.64}" cy="${h * 0.44}" rx="${w * 0.3}" ry="${h * 0.24}" fill="url(#r_${uid})" opacity="0.48"/>
        <circle cx="${w * 0.64}" cy="${h * 0.44}" r="${Math.min(w, h) * 0.15}" fill="#050507"/>
      `;
    case 'velvet': // In the Mood for Love — crimson shadow & vertical shutter light
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <ellipse cx="${w * 0.62}" cy="${h * 0.42}" rx="${w * 0.35}" ry="${h * 0.36}" fill="url(#r_${uid})" opacity="0.52"/>
        <g opacity="0.24" fill="#060203">
          <rect x="${w * 0.12}" y="0" width="${w * 0.04}" height="${h}"/>
          <rect x="${w * 0.2}" y="0" width="${w * 0.04}" height="${h}"/>
          <rect x="${w * 0.28}" y="0" width="${w * 0.04}" height="${h}"/>
          <rect x="${w * 0.36}" y="0" width="${w * 0.04}" height="${h}"/>
        </g>
        <line x1="0" y1="${h * 0.66}" x2="${w}" y2="${h * 0.66}" stroke="${c2}" stroke-width="1" opacity="0.22"/>
      `;
    case 'corridor': // Andor — architectural slate light beam
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <polygon points="${w * 0.42},0 ${w * 0.88},0 ${w * 0.72},${h} ${w * 0.54},${h}" fill="url(#r_${uid})" opacity="0.34"/>
        <line x1="${w * 0.42}" y1="0" x2="${w * 0.54}" y2="${h}" stroke="${c2}" stroke-width="1" opacity="0.22"/>
        <rect x="0" y="${h * 0.72}" width="${w}" height="${h * 0.28}" fill="${c0}" opacity="0.72"/>
      `;
    case 'tide': // Arcane — moody painted oil twilight
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <ellipse cx="${w * 0.66}" cy="${h * 0.36}" rx="${w * 0.36}" ry="${h * 0.32}" fill="url(#r_${uid})" opacity="0.52"/>
        <path d="M0 ${h * 0.62} L${w * 0.44} ${h * 0.5} L${w * 0.68} ${h * 0.64} L${w} ${h * 0.46} L${w} ${h} L0 ${h} Z" fill="${c0}" opacity="0.76"/>
      `;
    case 'dusk': // Dandadan / Modern Anime — crisp graphic vermilion sunset split
      return `
        <rect width="${w}" height="${h}" fill="url(#g_${uid})"/>
        <circle cx="${w * 0.66}" cy="${h * 0.38}" r="${Math.min(w, h) * 0.22}" fill="${c2}" opacity="0.55"/>
        <path d="M0 ${h * 0.64} L${w} ${h * 0.54} L${w} ${h} L0 ${h} Z" fill="${c0}" opacity="0.88"/>
      `;
  }
}

function makeArtworkUri(spec: ArtworkSpec, aspect: 'wide' | 'poster', index: number): string {
  const w = aspect === 'wide' ? 960 : 500;
  const h = aspect === 'wide' ? 540 : 750;
  const uid = `${aspect[0]}${index}`;
  const [c0, c1, c2] = spec.palette;

  const posterTypography = aspect === 'poster' ? `
    <rect x="26" y="26" width="${w - 52}" height="${h - 52}" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="1"/>
    <text x="44" y="64" fill="#ffffff" fill-opacity="0.64" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="12" letter-spacing="2.4">${escapeXml(spec.director.toUpperCase())}</text>
    <text x="${w - 44}" y="64" text-anchor="end" fill="#ffffff" fill-opacity="0.64" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="12" letter-spacing="2">${escapeXml(spec.year)}</text>
    <text x="44" y="${h - 92}" fill="#f5f5f3" font-family="'Georgia','Noto Serif SC','Source Han Serif SC','Songti SC',serif" font-weight="600" font-size="40" letter-spacing="1">${escapeXml(spec.title)}</text>
    <text x="44" y="${h - 56}" fill="#d4d4d0" fill-opacity="0.72" font-family="-apple-system,Inter,sans-serif" font-size="13" letter-spacing="3">${escapeXml(spec.enTitle.toUpperCase())}</text>
  ` : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="g_${uid}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c0}"/>
      <stop offset="100%" stop-color="${c1}"/>
    </linearGradient>
    <radialGradient id="r_${uid}" cx="50%" cy="50%" r="55%">
      <stop offset="0%" stop-color="${c2}" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="${c0}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="s_${uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000" stop-opacity="0.12"/>
      <stop offset="55%" stop-color="#000" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#000" stop-opacity="${aspect === 'poster' ? '0.84' : '0.68'}"/>
    </linearGradient>
    <radialGradient id="v_${uid}" cx="50%" cy="46%" r="72%">
      <stop offset="52%" stop-color="#000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000" stop-opacity="0.42"/>
    </radialGradient>
    <filter id="f_${uid}" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="1" stitchTiles="stitch"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
  </defs>
  ${compositionLayers(spec, w, h, uid)}
  <rect width="${w}" height="${h}" fill="url(#s_${uid})"/>
  <rect width="${w}" height="${h}" fill="url(#v_${uid})"/>
  <rect width="${w}" height="${h}" filter="url(#f_${uid})" opacity="0.045"/>
  ${posterTypography}
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const ART_DUNE: ArtworkSpec = {
  title: '沙丘 2', enTitle: 'Dune: Part Two', director: 'Denis Villeneuve', year: '2024',
  palette: ['#130d09', '#382315', '#c8874b', '#52321d'], composition: 'horizon',
};
const ART_FRIEREN: ArtworkSpec = {
  title: '葬送的芙莉莲', enTitle: 'Sousou no Frieren', director: 'Keiichiro Saito', year: '2023',
  palette: ['#0c1219', '#1e2c3b', '#9cb8ce', '#2b3e52'], composition: 'mist',
};
const ART_BLADE: ArtworkSpec = {
  title: '银翼杀手 2049', enTitle: 'Blade Runner 2049', director: 'Denis Villeneuve', year: '2017',
  palette: ['#120e0b', '#3b2416', '#d67e3b', '#261811'], composition: 'monolith',
};
const ART_WONG: ArtworkSpec = {
  title: '花样年华', enTitle: 'In the Mood for Love', director: 'Wong Kar-wai', year: '2000',
  palette: ['#14080a', '#3a1319', '#b5383f', '#240b0e'], composition: 'velvet',
};
const ART_INTERSTELLAR: ArtworkSpec = {
  title: '星际穿越', enTitle: 'Interstellar', director: 'Christopher Nolan', year: '2014',
  palette: ['#090a0d', '#1c2029', '#d4cdc0', '#12151c'], composition: 'eclipse',
};
const ART_ANDOR: ArtworkSpec = {
  title: '安多 第二季', enTitle: 'Andor', director: 'Tony Gilroy', year: '2025',
  palette: ['#0d1014', '#232830', '#a89a84', '#161a20'], composition: 'corridor',
};
const ART_ARCANE: ArtworkSpec = {
  title: '双城之战 S2', enTitle: 'Arcane', director: 'Fortiche Studio', year: '2024',
  palette: ['#0e1118', '#232438', '#8d88b8', '#171926'], composition: 'tide',
};
const ART_DANDADAN: ArtworkSpec = {
  title: '胆大党', enTitle: 'DAN DA DAN', director: 'Fuga Yamashiro', year: '2024',
  palette: ['#110d0f', '#2a181c', '#d94832', '#1d1215'], composition: 'dusk',
};

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

interface DemoEntry {
  hash: string;
  name: string;
  spec: ArtworkSpec;
  category: MediaCategory;
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  overview: string;
  rating: number;
  sizeGb: number;
  progress: number;
  baseDlMb: number;
  baseUpMb: number;
  state: string;
  videoCount: number;
  watchedCount: number;
  pinnedCount: number;
  watchProgress: number;
  bingeMode: boolean;
  sequential: boolean;
  deleteHours?: number;
  addedHoursAgo: number;
}

const DEMO_ENTRIES: DemoEntry[] = [
  {
    hash: 'demo-dune-part-two',
    name: 'Dune.Part.Two.2024.2160p.UHD.BluRay.HDR10+.TrueHD.Atmos.x265-DEMO',
    spec: ART_DUNE,
    category: 'movie',
    tmdbId: 693134,
    mediaType: 'movie',
    overview: '保罗·厄崔迪与契妮及弗雷曼人联手，在无垠的厄拉科斯沙漠中直面复仇与宿命。',
    rating: 9.1,
    sizeGb: 24.6,
    progress: 1,
    baseDlMb: 0,
    baseUpMb: 0,
    state: 'pausedUP',
    videoCount: 1,
    watchedCount: 0,
    pinnedCount: 1,
    watchProgress: 0.42,
    bingeMode: false,
    sequential: true,
    addedHoursAgo: 3,
  },
  {
    hash: 'demo-frieren-s1',
    name: '[LoliHouse] Sousou no Frieren / 葬送的芙莉莲 [01-28 合集][WebRip 1080p HEVC-10bit][简繁内封]',
    spec: ART_FRIEREN,
    category: 'anime',
    tmdbId: 209867,
    mediaType: 'tv',
    overview: '打倒魔王后的千年精灵魔法使芙莉莲，为了理解人类情感而踏上重访故友记忆的静谧旅程。',
    rating: 9.4,
    sizeGb: 16.8,
    progress: 1,
    baseDlMb: 0,
    baseUpMb: 0,
    state: 'pausedUP',
    videoCount: 28,
    watchedCount: 19,
    pinnedCount: 1,
    watchProgress: 0.68,
    bingeMode: true,
    sequential: true,
    addedHoursAgo: 6,
  },
  {
    hash: 'demo-blade-runner-2049',
    name: 'Blade.Runner.2049.2017.2160p.DV.HDR.BluRay.HEVC.Atmos-DEMO',
    spec: ART_BLADE,
    category: 'movie',
    tmdbId: 335984,
    mediaType: 'movie',
    overview: '2049 年的迷雾洛杉矶，新世代银翼杀手 K 揭开尘封三十年的秘密，踏上追寻真实与记忆之路。',
    rating: 8.8,
    sizeGb: 19.4,
    progress: 0.642,
    baseDlMb: 38.4,
    baseUpMb: 1.8,
    state: 'downloading',
    videoCount: 1,
    watchedCount: 0,
    pinnedCount: 0,
    watchProgress: 0.14,
    bingeMode: false,
    sequential: true,
    addedHoursAgo: 1,
  },
  {
    hash: 'demo-wong-in-the-mood',
    name: 'In.the.Mood.for.Love.2000.2160p.Criterion.4K.Remaster.FLAC-DEMO',
    spec: ART_WONG,
    category: 'movie',
    tmdbId: 843,
    mediaType: 'movie',
    overview: '1962 年香港，报馆编辑周慕云与苏丽珍在逼仄楼道与细雨夜色中，悄然滋生一段克制而绵长的情愫。',
    rating: 9.2,
    sizeGb: 14.2,
    progress: 1,
    baseDlMb: 0,
    baseUpMb: 0,
    state: 'pausedUP',
    videoCount: 1,
    watchedCount: 0,
    pinnedCount: 1,
    watchProgress: 0,
    bingeMode: false,
    sequential: true,
    addedHoursAgo: 28,
  },
  {
    hash: 'demo-interstellar',
    name: 'Interstellar.2014.2160p.IMAX.UHD.BluRay.REMUX.HDR.DTS-HD.MA-DEMO',
    spec: ART_INTERSTELLAR,
    category: 'movie',
    tmdbId: 157336,
    mediaType: 'movie',
    overview: '穿越土星轨道旁的虫洞，库珀与宇航队在时间膨胀与引力潮汐之间为人类寻找新的家园。',
    rating: 9.3,
    sizeGb: 28.4,
    progress: 1,
    baseDlMb: 0,
    baseUpMb: 0,
    state: 'pausedUP',
    videoCount: 1,
    watchedCount: 1,
    pinnedCount: 1,
    watchProgress: 0,
    bingeMode: false,
    sequential: true,
    deleteHours: 19,
    addedHoursAgo: 18,
  },
  {
    hash: 'demo-andor-s2',
    name: 'Andor.S02.2025.2160p.DSNP.WEB-DL.DDP5.1.Atmos.HDR.H.265-DEMO',
    spec: ART_ANDOR,
    category: 'tv',
    tmdbId: 83867,
    mediaType: 'tv',
    overview: '卡西安·安多穿梭于银河帝国暗涌之中，见证义军同盟由分散星火凝聚成燎原之势。',
    rating: 8.9,
    sizeGb: 15.6,
    progress: 0.815,
    baseDlMb: 21.6,
    baseUpMb: 0.9,
    state: 'downloading',
    videoCount: 12,
    watchedCount: 4,
    pinnedCount: 0,
    watchProgress: 0.35,
    bingeMode: true,
    sequential: true,
    addedHoursAgo: 4,
  },
  {
    hash: 'demo-arcane-s2',
    name: 'Arcane.S02.2024.2160p.NF.WEB-DL.DDP5.1.Atmos.HDR.H.265-DEMO',
    spec: ART_ARCANE,
    category: 'anime',
    tmdbId: 94605,
    mediaType: 'tv',
    overview: '皮尔特沃夫与祖安的裂痕走向终局，金克丝与蔚在海克斯科技的阴影下直面宿命抉择。',
    rating: 9.0,
    sizeGb: 13.5,
    progress: 1,
    baseDlMb: 0,
    baseUpMb: 0,
    state: 'pausedUP',
    videoCount: 9,
    watchedCount: 6,
    pinnedCount: 1,
    watchProgress: 0.72,
    bingeMode: true,
    sequential: true,
    addedHoursAgo: 10,
  },
  {
    hash: 'demo-dandadan',
    name: '[ANi] DAN DA DAN / 胆大党 [01-12][1080P][Baha][WEB-DL][AAC AVC][CHT]-DEMO',
    spec: ART_DANDADAN,
    category: 'anime',
    tmdbId: 240411,
    mediaType: 'tv',
    overview: '相信幽灵的绫濑桃与相信外星人的高仓健互相打赌，由此卷入荒诞而热血的超自然日常。',
    rating: 8.7,
    sizeGb: 7.4,
    progress: 1,
    baseDlMb: 0,
    baseUpMb: 0,
    state: 'pausedUP',
    videoCount: 12,
    watchedCount: 7,
    pinnedCount: 0,
    watchProgress: 0.54,
    bingeMode: true,
    sequential: true,
    addedHoursAgo: 22,
  },
];

const ART_CACHE = new Map<string, { wide: string; poster: string }>();
function getArtwork(entry: DemoEntry, index: number): { wide: string; poster: string } {
  const hit = ART_CACHE.get(entry.hash);
  if (hit) return hit;
  const built = {
    wide: makeArtworkUri(entry.spec, 'wide', index),
    poster: makeArtworkUri(entry.spec, 'poster', index),
  };
  ART_CACHE.set(entry.hash, built);
  return built;
}

export const DEMO_FAVORITE_HASHES = ['demo-dune-part-two', 'demo-frieren-s1', 'demo-wong-in-the-mood'];

export const DEMO_STATS: PersonalStatsSummary = {
  totalWatchedCount: 38,
  completedCount: 29,
  totalWatchSec: Math.round(74.6 * 3600),
  totalFreedBytes: Math.round(312.4 * GB),
  activeSubscriptions: 9,
  activeRssCount: 3,
  favoritesCount: 3,
};

export function isDemoHash(hash: string | null | undefined): boolean {
  return Boolean(hash && hash.startsWith('demo-'));
}

export function buildDemoTorrentsResponse(tick = 0): TorrentsResponse {
  const now = Date.now();
  const waveA = 1 + 0.14 * Math.sin(tick * 0.8);
  const waveB = 1 + 0.16 * Math.cos(tick * 0.65);

  let totalDl = 0;
  let totalUp = 0;
  let usedBytes = 0;

  const torrents: TorrentSummary[] = DEMO_ENTRIES.map((e, idx) => {
    const art = getArtwork(e, idx);
    const size = Math.round(e.sizeGb * GB);
    const progress = e.progress < 1 ? Math.min(0.985, e.progress + tick * 0.002) : 1;
    const downloaded = Math.round(size * progress);
    const dlSpeed = e.baseDlMb > 0 ? Math.round(e.baseDlMb * MB * (idx % 2 === 0 ? waveA : waveB)) : 0;
    const upSpeed = e.baseUpMb > 0 ? Math.round(e.baseUpMb * MB * waveB) : 0;
    totalDl += dlSpeed;
    totalUp += upSpeed;
    usedBytes += downloaded;

    return {
      hash: e.hash,
      name: e.name,
      size,
      totalSize: size,
      downloaded,
      progress,
      dlSpeed,
      upSpeed,
      state: e.state,
      eta: dlSpeed > 0 ? Math.max(45, Math.round((size - downloaded) / dlSpeed)) : 8640000,
      addedOn: Math.floor((now - e.addedHoursAgo * 3600_000) / 1000),
      sequential: e.sequential,
      firstLastPiecePrio: true,
      numSeeds: e.progress < 1 ? 64 + idx * 12 : 18,
      numLeechs: e.progress < 1 ? 9 : 2,
      nextDeleteAt: e.deleteHours ? now + e.deleteHours * 3600_000 : null,
      watchedCount: e.watchedCount,
      pinnedCount: e.pinnedCount,
      videoCount: e.videoCount,
      playableCount: e.videoCount,
      primaryVideo: {
        index: 0,
        name: `${e.spec.enTitle}.mkv`,
        size: Math.round(size / Math.max(1, e.videoCount)),
        progress,
        existsOnDisk: true,
      },
      watchProgress: e.watchProgress,
      bingeMode: e.bingeMode,
      bingeWindow: 2,
      mediaCategory: e.category,
      tmdb: {
        tmdbId: e.tmdbId,
        mediaType: e.mediaType,
        title: e.spec.title,
        originalTitle: e.spec.enTitle,
        englishTitle: e.spec.enTitle,
        year: e.spec.year,
        overview: e.overview,
        rating: e.rating,
        posterUrl: art.poster,
        backdropUrl: art.wide,
        isAnime: e.category === 'anime',
        source: 'tmdb',
      },
    };
  });

  const limitBytes = 200 * GB;
  const diskTotalBytes = 500 * GB;
  return {
    qbitConnected: true,
    qbitVersion: '5.0.3',
    transfer: { dlSpeed: totalDl, upSpeed: totalUp },
    storage: {
      usedBytes,
      limitBytes,
      usagePercent: (usedBytes / limitBytes) * 100,
      diskFreeBytes: Math.max(0, diskTotalBytes - usedBytes),
      diskTotalBytes,
      pendingDeleteCount: 1,
    },
    torrents,
  };
}
