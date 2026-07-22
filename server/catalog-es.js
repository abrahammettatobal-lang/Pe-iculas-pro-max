export const ESP_GENRES = [
  { id: 'action', label: 'Acción' },
  { id: 'adventure', label: 'Aventura' },
  { id: 'animation', label: 'Animación' },
  { id: 'comedy', label: 'Comedia' },
  { id: 'crime', label: 'Crimen' },
  { id: 'drama', label: 'Drama' },
  { id: 'family', label: 'Familia' },
  { id: 'fantasy', label: 'Fantasía' },
  { id: 'history', label: 'Historia' },
  { id: 'horror', label: 'Terror' },
  { id: 'music', label: 'Música' },
  { id: 'mystery', label: 'Misterio' },
  { id: 'romance', label: 'Romance' },
  { id: 'sci-fi', label: 'Ciencia ficción' },
  { id: 'sport', label: 'Deportes' },
  { id: 'thriller', label: 'Suspenso' },
  { id: 'war', label: 'Guerra' },
  { id: 'western', label: 'Western' }
];

const FRANCHISES = [
  {
    keys: ['harry potter', 'potter'],
    parts: {
      1: ['Harry Potter Philosopher', 'Harry Potter Sorcerer'],
      2: ['Harry Potter Chamber Secrets'],
      3: ['Harry Potter Prisoner Azkaban'],
      4: ['Harry Potter Goblet Fire'],
      5: ['Harry Potter Order Phoenix'],
      6: ['Harry Potter Half-Blood'],
      7: ['Harry Potter Deathly Hallows Part 1'],
      8: ['Harry Potter Deathly Hallows Part 2']
    }
  },
  {
    keys: ['star wars', 'guerra de las galaxias', 'guerra galaxias'],
    parts: {
      1: ['Star Wars Phantom Menace'],
      2: ['Star Wars Attack Clones'],
      3: ['Star Wars Revenge Sith'],
      4: ['Star Wars New Hope', 'Star Wars 1977'],
      5: ['Star Wars Empire Strikes'],
      6: ['Star Wars Return Jedi'],
      7: ['Star Wars Force Awakens'],
      8: ['Star Wars Last Jedi'],
      9: ['Star Wars Rise Skywalker']
    }
  },
  {
    keys: ['fast and furious', 'fast furious', 'rapidos y furiosos', 'rápidos y furiosos'],
    parts: {
      1: ['The Fast and the Furious 2001'],
      2: ['2 Fast 2 Furious'],
      3: ['Fast and Furious Tokyo Drift'],
      4: ['Fast & Furious 2009'],
      5: ['Fast Five'],
      6: ['Fast & Furious 6'],
      7: ['Furious 7'],
      8: ['Fate of the Furious'],
      9: ['F9'],
      10: ['Fast X']
    }
  },
  {
    keys: ['pirates caribbean', 'piratas del caribe', 'piratas caribe'],
    parts: {
      1: ['Pirates Caribbean Curse Black Pearl'],
      2: ['Pirates Caribbean Dead Man Chest'],
      3: ['Pirates Caribbean Worlds End'],
      4: ['Pirates Caribbean Stranger Tides'],
      5: ['Pirates Caribbean Dead Men Tell']
    }
  },
  {
    keys: ['lord of the rings', 'senor de los anillos', 'señor de los anillos', 'lotr'],
    parts: {
      1: ['Lord of the Rings Fellowship'],
      2: ['Lord of the Rings Two Towers'],
      3: ['Lord of the Rings Return King']
    }
  },
  {
    keys: ['hobbit', 'el hobbit'],
    parts: {
      1: ['Hobbit Unexpected Journey'],
      2: ['Hobbit Desolation Smaug'],
      3: ['Hobbit Battle Five Armies']
    }
  },
  {
    keys: ['spider-man', 'spiderman', 'hombre araña', 'hombre arana'],
    parts: {
      1: ['Spider-Man 2002'],
      2: ['Spider-Man 2 2004'],
      3: ['Spider-Man 3 2007']
    }
  },
  {
    keys: ['jurassic park', 'jurassic world', 'jurassic'],
    parts: {
      1: ['Jurassic Park 1993'],
      2: ['Lost World Jurassic Park'],
      3: ['Jurassic Park III'],
      4: ['Jurassic World 2015'],
      5: ['Jurassic World Fallen Kingdom'],
      6: ['Jurassic World Dominion']
    }
  },
  {
    keys: ['toy story', 'toy story'],
    parts: {
      1: ['Toy Story 1995'],
      2: ['Toy Story 2'],
      3: ['Toy Story 3'],
      4: ['Toy Story 4']
    }
  },
  {
    keys: ['shrek'],
    parts: {
      1: ['Shrek 2001'],
      2: ['Shrek 2'],
      3: ['Shrek Third'],
      4: ['Shrek Forever After']
    }
  }
];

const SPANISH_TO_SEARCH = [
  ['el padrino', 'Godfather'],
  ['caza implacable', 'Hunt Red October'],
  ['matrix', 'Matrix'],
  ['el resplandor', 'Shining'],
  ['tiburon', 'Jaws'],
  ['tiburón', 'Jaws'],
  ['cadena perpetua', 'Shawshank Redemption'],
  ['forrest gump', 'Forrest Gump'],
  ['pulp fiction', 'Pulp Fiction'],
  ['el silencio de los corderos', 'Silence Lambs'],
  ['instinto basico', 'Basic Instinct'],
  ['instinto básico', 'Basic Instinct'],
  ['avatar', 'Avatar'],
  ['titanic', 'Titanic'],
  ['inception', 'Inception'],
  ['origen', 'Inception'],
  ['interstellar', 'Interstellar'],
  ['interestelar', 'Interstellar'],
  ['gladiator', 'Gladiator'],
  ['gladiador', 'Gladiator'],
  ['coco', 'Coco 2017'],
  ['lilo y stitch', 'Lilo & Stitch'],
  ['lilo & stitch', 'Lilo & Stitch'],
  ['buscando a nemo', 'Finding Nemo'],
  ['buscando a dory', 'Finding Dory'],
  ['cars', 'Cars 2006'],
  ['frozen', 'Frozen 2013'],
  ['frozen 2', 'Frozen II'],
  ['intensamente', 'Inside Out'],
  ['up', 'Up 2009'],
  ['wall-e', 'WALL-E'],
  ['walle', 'WALL-E'],
  ['ratatouille', 'Ratatouille'],
  ['los increibles', 'Incredibles'],
  ['los increíbles', 'Incredibles'],
  ['el rey leon', 'Lion King'],
  ['el rey león', 'Lion King'],
  ['aladdin', 'Aladdin 2019'],
  ['aladin', 'Aladdin 2019'],
  ['belleza bestia', 'Beauty and the Beast'],
  ['la bella y la bestia', 'Beauty and the Beast'],
  ['caperucita', 'Red Riding Hood'],
  ['mision imposible', 'Mission Impossible'],
  ['misión imposible', 'Mission Impossible'],
  ['james bond', 'James Bond'],
  ['007', 'James Bond'],
  ['batman', 'Batman'],
  ['superman', 'Superman'],
  ['avengers', 'Avengers'],
  ['vengadores', 'Avengers'],
  ['iron man', 'Iron Man'],
  ['hombre de hierro', 'Iron Man'],
  ['capitan america', 'Captain America'],
  ['capitán america', 'Captain America'],
  ['thor', 'Thor'],
  ['guardianes de la galaxia', 'Guardians Galaxy'],
  ['deadpool', 'Deadpool'],
  ['wolverine', 'Wolverine'],
  ['x-men', 'X-Men'],
  ['dune', 'Dune 2021'],
  ['duna', 'Dune 2021'],
  ['oppenheimer', 'Oppenheimer'],
  ['barbie', 'Barbie 2023'],
  ['john wick', 'John Wick'],
  ['transformers', 'Transformers'],
  ['minions', 'Minions'],
  ['mi villano favorito', 'Despicable Me'],
  ['despicable me', 'Despicable Me'],
  ['el conjuro', 'Conjuring'],
  ['it', 'It 2017'],
  ['eso', 'It 2017'],
  ['annabelle', 'Annabelle'],
  ['saw', 'Saw 2004'],
  ['el juego del miedo', 'Saw 2004'],
  ['scream', 'Scream 1996'],
  ['pesadilla elm street', 'Nightmare Elm Street'],
  ['rocky', 'Rocky'],
  ['rambo', 'Rambo'],
  ['terminator', 'Terminator'],
  ['exterminador del futuro', 'Terminator'],
  ['alien', 'Alien'],
  ['aliens', 'Aliens'],
  ['predator', 'Predator'],
  ['depredador', 'Predator'],
  ['indiana jones', 'Indiana Jones'],
  ['regreso al futuro', 'Back to the Future'],
  ['back to the future', 'Back to the Future'],
  ['cazafantasmas', 'Ghostbusters'],
  ['ghostbusters', 'Ghostbusters'],
  ['et', 'E.T.'],
  ['e.t.', 'E.T.'],
  ['parque jurásico', 'Jurassic Park'],
  ['parque jurassico', 'Jurassic Park'],
  ['harry potter', 'Harry Potter'],
  ['potter', 'Harry Potter'],
  ['piedra filosofal', 'Harry Potter Philosopher Stone'],
  ['camara secreta', 'Harry Potter Chamber Secrets'],
  ['cámara secreta', 'Harry Potter Chamber Secrets'],
  ['prisionero de azkaban', 'Harry Potter Prisoner Azkaban'],
  ['caliz de fuego', 'Harry Potter Goblet Fire'],
  ['cáliz de fuego', 'Harry Potter Goblet Fire'],
  ['orden del fenix', 'Harry Potter Order Phoenix'],
  ['orden del fénix', 'Harry Potter Order Phoenix'],
  ['misterio del principe', 'Harry Potter Half-Blood'],
  ['misterio del príncipe', 'Harry Potter Half-Blood'],
  ['reliquias de la muerte', 'Harry Potter Deathly Hallows'],
  ['senor de los anillos', 'Lord of the Rings'],
  ['señor de los anillos', 'Lord of the Rings'],
  ['piratas del caribe', 'Pirates Caribbean'],
  ['rapidos y furiosos', 'Fast and Furious'],
  ['rápidos y furiosos', 'Fast and Furious'],
  ['guerra de las galaxias', 'Star Wars'],
  ['spiderman', 'Spider-Man'],
  ['hombre araña', 'Spider-Man'],
  ['hombre arana', 'Spider-Man']
];

export const TITLE_ES = {
  'Harry Potter and the Philosopher\'s Stone': 'Harry Potter y la piedra filosofal',
  'Harry Potter and the Sorcerer\'s Stone': 'Harry Potter y la piedra filosofal',
  'Harry Potter and the Chamber of Secrets': 'Harry Potter y la cámara secreta',
  'Harry Potter and the Prisoner of Azkaban': 'Harry Potter y el prisionero de Azkaban',
  'Harry Potter and the Goblet of Fire': 'Harry Potter y el cáliz de fuego',
  'Harry Potter and the Order of the Phoenix': 'Harry Potter y la orden del Fénix',
  'Harry Potter and the Half-Blood Prince': 'Harry Potter y el misterio del príncipe',
  'Harry Potter and the Deathly Hallows: Part 1': 'Harry Potter y las reliquias de la muerte: Parte 1',
  'Harry Potter and the Deathly Hallows: Part 2': 'Harry Potter y las reliquias de la muerte: Parte 2',
  'Harry Potter and the Deathly Hallows, Part 2': 'Harry Potter y las reliquias de la muerte: Parte 2',
  'The Lord of the Rings: The Fellowship of the Ring': 'El señor de los anillos: La comunidad del anillo',
  'The Lord of the Rings: The Two Towers': 'El señor de los anillos: Las dos torres',
  'The Lord of the Rings: The Return of the King': 'El señor de los anillos: El retorno del rey',
  'The Matrix': 'Matrix',
  'The Shawshank Redemption': 'Cadena perpetua',
  'The Lion King': 'El rey león',
  'Finding Nemo': 'Buscando a Nemo',
  'Inside Out': 'Intensamente',
  'Coco': 'Coco',
  'Frozen': 'Frozen',
  'Toy Story': 'Toy Story',
  'Lilo & Stitch': 'Lilo y Stitch'
};

/** Patrones para identificar títulos en releases latino (nombre del torrent). */
export const LATINO_TITLE_PATTERNS = [
  { re: /philosopher|sorcerer|piedra.?filosofal|stone/i, es: 'Harry Potter y la piedra filosofal', key: 'hp1' },
  { re: /chamber.?of.?secrets|camara.?secreta|cámara.?secreta/i, es: 'Harry Potter y la cámara secreta', key: 'hp2' },
  { re: /prisoner.?of.?azkaban|prisionero.?de.?azkaban/i, es: 'Harry Potter y el prisionero de Azkaban', key: 'hp3' },
  { re: /goblet.?of.?fire|caliz.?de.?fuego|cáliz.?de.?fuego/i, es: 'Harry Potter y el cáliz de fuego', key: 'hp4' },
  { re: /order.?of.?the.?phoenix|orden.?del.?fenix|orden.?del.?fénix/i, es: 'Harry Potter y la orden del Fénix', key: 'hp5' },
  { re: /half.?blood.?prince|misterio.?del.?principe|misterio.?del.?príncipe/i, es: 'Harry Potter y el misterio del príncipe', key: 'hp6' },
  { re: /deathly.?hallows.?part.?2|reliquias.?parte.?2|reliquias.?2/i, es: 'Harry Potter y las reliquias de la muerte: Parte 2', key: 'hp8' },
  { re: /deathly.?hallows|reliquias.?de.?la.?muerte/i, es: 'Harry Potter y las reliquias de la muerte: Parte 1', key: 'hp7' },
  { re: /fellowship.?of.?the.?ring|comunidad.?del.?anillo/i, es: 'El señor de los anillos: La comunidad del anillo', key: 'lotr1' },
  { re: /two.?towers|dos.?torres/i, es: 'El señor de los anillos: Las dos torres', key: 'lotr2' },
  { re: /return.?of.?the.?king|retorno.?del.?rey/i, es: 'El señor de los anillos: El retorno del rey', key: 'lotr3' },
  { re: /avengers.?endgame|vengadores.?endgame/i, es: 'Vengadores: Endgame', key: 'av-end' },
  { re: /avengers.?infinity|vengadores.?infinity/i, es: 'Vengadores: Infinity War', key: 'av-inf' },
  { re: /avengers/i, es: 'Los Vengadores', key: 'av1' },
  { re: /spider.?man.?no.?way.?home|spiderman.?no.?way/i, es: 'Spider-Man: No Way Home', key: 'sm-nwh' },
  { re: /spider.?man/i, es: 'Spider-Man', key: 'sm' },
  { re: /fast.?x|fast.?and.?furious.?10/i, es: 'Fast X', key: 'ff10' },
  { re: /jurassic.?world/i, es: 'Jurassic World', key: 'jw' },
  { re: /jurassic.?park/i, es: 'Jurassic Park', key: 'jp' },
  { re: /star.?wars/i, es: 'Star Wars', key: 'sw' },
  { re: /matrix/i, es: 'Matrix', key: 'mx' },
  { re: /titanic/i, es: 'Titanic', key: 'ti' },
  { re: /avatar/i, es: 'Avatar', key: 'av' },
  { re: /frozen.?2|frozen.?ii/i, es: 'Frozen 2', key: 'fr2' },
  { re: /frozen/i, es: 'Frozen', key: 'fr' },
  { re: /coco/i, es: 'Coco', key: 'co' },
  { re: /inside.?out|intensamente/i, es: 'Intensamente', key: 'io' },
  { re: /finding.?nemo|buscando.?a.?nemo/i, es: 'Buscando a Nemo', key: 'fn' },
  { re: /lion.?king|rey.?leon|rey.?león/i, es: 'El rey león', key: 'lk' },
  { re: /oppenheimer/i, es: 'Oppenheimer', key: 'op' },
  { re: /barbie/i, es: 'Barbie', key: 'bb' },
  { re: /john.?wick/i, es: 'John Wick', key: 'jw2' },
  { re: /dune|duna/i, es: 'Dune', key: 'du' },
  { re: /inception|origen/i, es: 'Origen', key: 'in' },
  { re: /interstellar|interestelar/i, es: 'Interestelar', key: 'is' },
  { re: /gladiator|gladiador/i, es: 'Gladiador', key: 'gl' },
  { re: /pirates.?caribbean|piratas.?del.?caribe/i, es: 'Piratas del Caribe', key: 'pc' },
  { re: /transformers/i, es: 'Transformers', key: 'tf' },
  { re: /minions/i, es: 'Minions', key: 'mn' },
  { re: /despicable.?me|mi.?villano.?favorito/i, es: 'Mi villano favorito', key: 'dm' },
  { re: /conjuring|el.?conjuro/i, es: 'El conjuro', key: 'cj' },
  { re: /terminator|exterminador/i, es: 'Terminator', key: 'tm' },
  { re: /indiana.?jones/i, es: 'Indiana Jones', key: 'ij' },
  { re: /back.?to.?the.?future|regreso.?al.?futuro/i, es: 'Regreso al futuro', key: 'btf' }
];

export const LATINO_CURATED_BROWSE = [
  'harry potter latino 1080p',
  'harry potter castellano',
  'marvel latino 1080p',
  'avengers latino',
  'spider-man latino',
  'disney latino 1080p',
  'pixar latino',
  'star wars latino',
  'senor de los anillos latino',
  'señor de los anillos castellano',
  'fast and furious latino',
  'jurassic park latino',
  'matrix latino',
  'avatar latino',
  'titanic latino',
  'frozen latino',
  'coco latino',
  'intensamente latino',
  'oppenheimer latino',
  'barbie latino',
  'john wick latino',
  'dune latino',
  'transformers latino',
  'piratas del caribe latino',
  'x-men latino',
  'batman latino',
  'superman latino',
  'deadpool latino',
  'guardians galaxy latino',
  'shrek latino',
  'toy story latino',
  'minions latino',
  'mi villano favorito latino',
  'el conjuro latino',
  'it latino 2017',
  'terminator latino',
  'indiana jones latino',
  'regreso al futuro latino',
  'pelicula latino 1080p',
  'pelicula castellano 1080p',
  'dual audio 1080p',
  'español 1080p',
  'latino 720p',
  'castellano web-dl'
];

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };

function stripSpanishNoise(text) {
  return text
    .replace(/^\[\d{1,2}:\d{2}:\d{2}\s*[ap]\.?m\.?\]\s*/i, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(español|espanol|spanish|castellano|latino|latina|dual audio|subbed|subtitulado|doblado|voseado|audio latino|version latina|versión latina)\b/gi, ' ')
    .replace(/\s+y\s+/gi, ' & ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePartNumber(text) {
  const digit = text.match(/\b(\d{1,2})\b/);
  if (digit) return Number.parseInt(digit[1], 10);

  const roman = text.match(/\b(i{1,3}|iv|vi{0,3}|ix|x)\b/i);
  if (roman) return ROMAN[roman[1].toLowerCase()] ?? null;

  const partWord = text.match(/\b(parte|part|capitulo|capítulo|episodio)\s*(\d{1,2})\b/i);
  if (partWord) return Number.parseInt(partWord[2], 10);

  return null;
}

function expandFranchise(query) {
  const lower = query.toLowerCase();
  const part = parsePartNumber(lower);
  const variants = [];

  for (const franchise of FRANCHISES) {
    const matchedKey = franchise.keys.find((k) => lower.includes(k));
    if (!matchedKey) continue;

    if (part && franchise.parts[part]) {
      variants.push(...franchise.parts[part]);
    } else if (!part) {
      variants.push(matchedKey);
      if (franchise.parts[1]) variants.push(...franchise.parts[1]);
    }
  }

  return variants;
}

function expandSpanishAliases(query) {
  const lower = query.toLowerCase();
  const variants = [];

  for (const [spanish, english] of SPANISH_TO_SEARCH) {
    if (lower.includes(spanish)) variants.push(english);
  }

  return variants;
}

export function normalizeSearchQuery(query) {
  return stripSpanishNoise(query);
}

export function searchVariants(query) {
  const seen = new Set();
  const variants = [];

  const add = (value) => {
    const v = value?.trim();
    if (!v || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    variants.push(v);
  };

  add(query);
  add(normalizeSearchQuery(query));

  for (const v of expandSpanishAliases(query)) add(v);
  for (const v of expandFranchise(query)) add(v);

  const normalized = normalizeSearchQuery(query);
  if (normalized) {
    for (const v of expandSpanishAliases(normalized)) add(v);
    for (const v of expandFranchise(normalized)) add(v);

    const noArticles = normalized
      .replace(/\b(the|a|an|el|la|los|las|un|una|de|del|en|al)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    add(noArticles);
  }

  return variants;
}

export function getSpanishTitle(title) {
  return TITLE_ES[title] ?? title;
}

export function resolveLatinoTitle(rawName) {
  const decoded = rawName
    .replace(/&amp;/g, '&')
    .replace(/[._-]+/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ');

  for (const pattern of LATINO_TITLE_PATTERNS) {
    if (pattern.re.test(decoded)) {
      return { title_es: pattern.es, group_key: pattern.key };
    }
  }

  const cleaned = decoded
    .replace(/\b(1080p|720p|2160p|480p|4k|web-?dl|bluray|bdrip|hdrip|dvdrip|x264|h264|h265|hevc|aac|ac3|dd5\.?1|dts|eng|latino|castellano|español|espanol|dual|audio|microhd|proper|repack|extended|unrated|remux|hdr|10bit|8bit|yify|yts|amzn|nf|hmax|btm|bt)\b/gi, ' ')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length >= 4) {
    const title = cleaned.length > 72 ? `${cleaned.slice(0, 69)}…` : cleaned;
    return { title_es: title, group_key: title.toLowerCase().slice(0, 48) };
  }

  return { title_es: rawName.slice(0, 80), group_key: rawName.toLowerCase().slice(0, 48) };
}

export function latinoApibayQueries(query) {
  const seen = new Set();
  const queries = [];

  const add = (value) => {
    const q = value?.trim();
    if (!q || seen.has(q.toLowerCase())) return;
    seen.add(q.toLowerCase());
    queries.push(q);
  };

  const normalized = normalizeSearchQuery(query) || query;

  for (const base of expandFranchise(query)) {
    add(base);
    add(`${base} 1080p`);
    add(`${base} latino`);
    add(`${base} castellano`);
    add(`${base} english`);
  }

  for (const base of searchVariants(query).slice(0, 5)) {
    add(base);
    add(`${base} 1080p`);
    add(`${base} latino`);
    add(`${base} castellano`);
  }

  add(normalized);
  add(`${normalized} 1080p`);
  add(`${normalized} latino`);

  return queries.slice(0, 16);
}

export function latinoRelevanceScore(movie, query) {
  const haystack = `${movie.title} ${movie.title_es} ${movie.group_key ?? ''}`.toLowerCase();
  let score = 0;

  for (const variant of searchVariants(query)) {
    for (const token of variant.toLowerCase().split(/\s+/).filter((t) => t.length > 2)) {
      if (haystack.includes(token)) score += 1;
    }
  }

  const part = parsePartNumber(query);
  if (part) {
    for (const fp of expandFranchise(query)) {
      for (const token of fp.toLowerCase().split(/\s+/).filter((t) => t.length > 3)) {
        if (haystack.includes(token)) score += 4;
      }
    }
  }

  return score;
}

export function franchisePartGroupKey(query) {
  const part = parsePartNumber(query);
  if (!part) return null;
  const lower = query.toLowerCase();

  if (/\b(harry potter|potter)\b/.test(lower)) return `hp${part}`;
  if (/\b(lord of the rings|lotr|senor de los anillos|señor de los anillos|anillos)\b/.test(lower)) return `lotr${part}`;
  if (/\b(star wars|guerra de las galaxias|guerra galaxias)\b/.test(lower)) return `sw${part}`;
  if (/\b(fast and furious|fast furious|rapidos|furiosos)\b/.test(lower)) return `ff${part}`;
  if (/\b(pirates|piratas)\b/.test(lower)) return `pc${part}`;
  if (/\b(hobbit)\b/.test(lower)) return `hb${part}`;
  if (/\b(spider-man|spiderman|hombre araña|hombre arana)\b/.test(lower)) return `sm${part}`;
  if (/\b(jurassic)\b/.test(lower)) return part <= 3 ? `jp${part}` : `jw${part - 3}`;
  if (/\b(toy story)\b/.test(lower)) return `ts${part}`;
  if (/\b(shrek)\b/.test(lower)) return `sh${part}`;

  return null;
}
