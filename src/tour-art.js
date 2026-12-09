// Small looping illustrations for the tour cards: inline SVG, animated by CSS (see "tour art" in style.css).
// Visible words come from t(). Classes: p/d/f/t/rs = appear (pop, drop, fade, type, rise), r = tap ripple, u = pulse; the digit is
// the slot in the 3.6 s loop (0 = start, 1 = 10%, ...). Without animation (reduced motion) the SVG is simply its final picture.
// The picture is 372 wide but its content stays within x 0..320: the right strip is kept free for the close button.

const NS = '<svg viewBox="0 0 372 110" aria-hidden="true" focusable="false">';
const bg = () => '<path class="rd" d="M-5 40H380M-5 86H380M70-5V115M170-5V115M262-5V115M330-5V115"/><rect class="pk" x="180" y="48" width="74" height="34" rx="10"/>';
const patch = (x, y, w, h) => `<rect class="mp" x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/><path class="rd thin5" d="M${x} ${y + h * .4}H${x + w}M${x} ${y + h * .8}H${x + w}M${x + w * .35} ${y}V${y + h}M${x + w * .75} ${y}V${y + h}"/>`;
const pin = (x, y, c, f = 'cb', k = 1.5) => `<g transform="translate(${x} ${y}) scale(${k})"><g class="a ${c}"><path class="${f}" d="M0 0C-8-8-9-19 0-19S9-8 0 0z"/><circle cy="-12" r="3" class="w"/></g></g>`;
const circ = (x, y, r, col, c = '', n = '') => `<g transform="translate(${x} ${y})"><g class="a ${c}"><circle r="${r + 7}" class="${col}" opacity=".25"/><circle r="${r}" class="${col} cc"/>${n ? `<text class="tx wt" y="4">${n}</text>` : ''}</g></g>`;
const rp = (x, y, r, c) => `<g transform="translate(${x} ${y})"><circle class="cb a rp ${c}" r="${r}"/></g>`;
const bar = (x, y, w, c, cls = '') => `<rect class="${c} ${cls}" x="${x}" y="${y}" width="${w}" height="6" rx="3"/>`;
const typed = (x, y, w, cls) => `<rect class="mt a ol ${cls}" x="${x}" y="${y}" width="${w}" height="6" rx="3"/>`;
const box = (x, h, c) => `<g transform="translate(${x} 92)"><g class="a ob ${c}"><rect class="w bd" x="-20" y="${-h}" width="40" height="${h}"/><path class="ln bd" d="M20 ${-h}l10-8V-8L20 0z"/><path class="cs bd" d="M-20 ${-h}l10-8h40l-10 8z"/></g></g>`;
const mouth = ['M-6 6q6-6 12 0', 'M-6 5h12', 'M-6 3q6 7 12 0'];
const face = (x, y, i, c) => `<g transform="translate(${x} ${y})"><g class="a ${c}"><circle r="17" class="w bd"/><circle cx="-6" cy="-4" r="2" class="k"/><circle cx="6" cy="-4" r="2" class="k"/><path class="st thin" d="${mouth[i]}"/></g></g>`;

export const ART = {
  welcome: () => NS + bg() + circ(70, 62, 22, 'r', 'p0', '8') + circ(150, 34, 17, 'y', 'p1', '5') + circ(236, 62, 20, 'g', 'p2', '6') + pin(190, 100, 'd3', 'cb', 1.7) + pin(112, 100, 'd4', 'k', 1.7) + '</svg>',

  report: () => NS + bg() +
    '<g class="a p0"><rect x="14" y="62" width="130" height="38" rx="19" class="k"/><path class="stw" d="M45 81h18M54 72v18"/><rect class="wt" x="76" y="77" width="50" height="8" rx="4" opacity=".7"/></g>' +
    rp(62, 90, 30, 'r1') + '<g transform="translate(62 90)"><circle class="cb a f0" r="6"/></g>' + pin(172, 84, 'd3', 'cb', 1.9) + face(214, 28, 0, 'p5') + face(250, 28, 1, 'p5') + face(286, 28, 2, 'p5') + '<g transform="translate(286 28)"><circle class="ring a p6" r="22"/></g></svg>',

  search: (t) => NS +
    '<rect class="w bd" x="14" y="6" width="298" height="32" rx="16"/><circle class="st thin" cx="34" cy="21" r="6"/><path class="st thin" d="M39 26l5 5"/>' +
    `<text class="tx l" x="54" y="26">${t('tour.search.q')}</text><rect class="w a cv" x="52" y="10" width="200" height="24"/>` +
    '<rect class="w bd" x="14" y="44" width="298" height="30" rx="12"/><rect class="cs a hl" x="14" y="44" width="298" height="30" rx="12"/>' +
    `<circle cx="34" cy="59" r="4" class="cb"/><text class="tx l" x="48" y="63.500">${t('tour.search.q')}</text>` +
    pin(36, 108, 'd3', 'cb', 1.4) + `<g class="a p4"><rect class="cb" x="56" y="80" width="124" height="26" rx="13"/><text class="tx wt s12" x="118" y="97.500">${t('search.report')}</text></g></svg>`,

  topic: (t) => {
    const set = (cls, cols) => `<g class="a ${cls}">` + cols.map((c, i) => circ(80 + i * 80, 78, 15, c)).join('') + '</g>';
    return NS + '<rect class="w bd" x="14" y="8" width="298" height="34" rx="17"/><rect class="cs a slide3" x="18" y="12" width="94" height="26" rx="13"/>' +
      ['safety', 'crowd', 'obstacle'].map((k, i) => `<text class="tx" x="${65 + i * 99}" y="29">${t('topic.' + k)}</text>`).join('') +
      set('ph1', ['r', 'y', 'g']) + set('ph2', ['g', 'r', 'y']) +
      '<g class="a ph3">' + [80, 160, 240].map((x) => pin(x, 96, '', 'k', 1.7)).join('') + '</g></svg>';
  },

  legend: (t) => NS +
    '<rect class="w bd" x="12" y="30" width="204" height="44" rx="14"/><circle cx="36" cy="52" r="8" class="r a u1"/><circle cx="64" cy="52" r="8" class="y a u4"/><circle cx="92" cy="52" r="8" class="g a u7"/>' +
    [3, 9, 19].map((n, i) => `<text class="tc a n${i}" x="116" y="57">${t('count.areas.many', { n })}</text>`).join('') +
    patch(228, 6, 92, 98) + circ(256, 32, 13, 'r', 'u1') + circ(298, 56, 12, 'y', 'u4') + circ(262, 84, 11, 'g', 'u7') + '</svg>',

  tm: (t) => NS + '<g transform="translate(48 55)"><g class="a p0"><circle r="27" class="w bd"/><circle r="12" class="st"/><path class="st" d="M0-6V0l5 3"/></g></g>' + rp(48, 55, 32, 'r1') +
    '<g class="a p2"><rect class="w bd" x="90" y="22" width="222" height="66" rx="16"/><rect class="w bd" x="100" y="34" width="72" height="42" rx="12"/><rect class="ln" x="112" y="50" width="48" height="8" rx="4"/>' +
    `<text class="tx l" x="184" y="42">${t('tm.allday')}</text><rect class="ln" x="184" y="56" width="110" height="6" rx="3"/><rect class="k" x="214" y="56" width="50" height="6" rx="3"/></g></svg>`,

  circles: () => NS + bg() + circ(30, 28, 9, 'g') + circ(140, 92, 9, 'r') +
    '<g class="a p0"><rect x="42" y="14" width="84" height="84" rx="10" class="sq"/></g>' + circ(84, 56, 22, 'y', 'p1') +
    ['3', '7', '12'].map((n, i) => `<text class="tx wt big a n${i}" x="84" y="61">${n}</text>`).join('') +
    '<text class="tx dim a f1" x="84" y="106.500">50 m</text>' + rp(84, 56, 30, 'r4') +
    '<g class="a ol p6"><rect class="w bd" x="168" y="14" width="146" height="84" rx="12"/>' + bar(184, 28, 70, 'k') + '<circle cx="190" cy="56" r="5" class="y"/>' + bar(202, 53, 92, 'ln') + bar(184, 70, 110, 'ln') + bar(184, 82, 76, 'ln') + '</g></svg>',

  '3d': () => NS + '<path class="w bd" d="M4 94L160 66l156 28-156 15z"/>' + box(70, 50, 'rs0') + box(122, 76, 'rs1') + box(174, 58, 'rs2') + box(226, 40, 'rs3') +
    '<g transform="translate(286 94)"><g class="a ob p5"><rect x="-3" y="-20" width="6" height="20" class="mt"/><circle cy="-34" r="17" class="g"/></g></g>' +
    '<g transform="translate(26 94)"><g class="a ob p6"><rect x="-2" y="-52" width="4" height="52" class="mt"/><circle cy="-56" r="8" class="y"/></g></g></svg>',

  ctrl: () => NS +
    '<g transform="translate(70 55)"><g class="a rot"><rect class="mp" x="-40" y="-40" width="80" height="80" rx="10"/><path class="rd thin5" d="M-40-10H40M-40 16H40M-12-40V40M18-40V40"/><path class="cb" d="M0-36l6 11h-12z"/><circle cx="18" cy="16" r="6" class="r"/></g></g>' +
    '<g transform="translate(176 55)"><circle r="30" class="w bd"/><g class="a needle"><path class="r" d="M0-23L7 0h-14z"/><path class="ln" d="M0 23L7 0h-14z"/></g></g>' + rp(176, 55, 32, 'r5') +
    '<g transform="translate(262 55)"><rect class="w bd" x="-26" y="-44" width="52" height="88" rx="14"/><path class="bdl" d="M-26 0H26"/><g class="a u5"><path class="st" d="M-8-22H8M0-30V-14"/></g><g class="a u7"><path class="st" d="M-8 22H8"/></g></g></svg>',

  lang: () => NS +
    '<g transform="translate(160 30)"><rect class="w bd" x="-62" y="-20" width="124" height="40" rx="20"/><rect class="cs a slide2" x="-58" y="-16" width="58" height="32" rx="16"/><text class="tx big" x="-29" y="5">FR</text><text class="tx big" x="31" y="5">EN</text></g>' +
    rp(191, 30, 26, 'r3') + '<rect class="w bd" x="70" y="62" width="180" height="40" rx="16"/><text class="tx big a h1" x="160" y="88">Bonjour</text><text class="tx big a h2" x="160" y="88">Hello</text></svg>',

  chat: () => NS +
    '<g class="a ol p0"><rect class="k" x="40" y="6" width="170" height="30" rx="15"/></g><rect class="wt a ol t1" x="58" y="18" width="110" height="7" rx="3.500"/>' +
    '<g class="a dots"><rect class="w bd" x="14" y="46" width="64" height="32" rx="16"/><circle cx="34" cy="62" r="4" class="mt"/><circle cx="46" cy="62" r="4" class="mt"/><circle cx="58" cy="62" r="4" class="mt"/></g>' +
    '<g class="a ol p5"><rect class="w bd" x="14" y="46" width="196" height="58" rx="16"/>' + bar(30, 58, 120, 'k') + bar(30, 72, 156, 'ln') + bar(30, 86, 100, 'ln') + '</g>' +
    patch(222, 6, 90, 98) + circ(246, 32, 11, 'y') + circ(276, 62, 13, 'r') + circ(250, 86, 10, 'g') + '<g transform="translate(276 62)"><circle r="24" class="a p7 ring"/></g></svg>',

  layers: () => NS +
    '<g transform="translate(48 55)"><g class="a p0"><circle r="27" class="w bd"/><path class="st" d="M0-13l13 6.500L0 0-13-6.500zM-13 3.500 0 10l13-6.500M-13 11 0 17.500 13 11"/></g></g>' + rp(48, 55, 32, 'r1') +
    '<g class="a p1"><rect class="w bd" x="100" y="8" width="212" height="94" rx="14"/></g>' +
    [0, 1, 2].map((i) => `<g class="a f${i + 2}"><rect class="k" x="116" y="${22 + i * 27}" width="16" height="16" rx="5"/><path class="stw thin" d="M119.500 ${30 + i * 27}l3 3 5-6"/>` + bar(142, 27 + i * 27, 120 - i * 18, 'ln') + '</g>').join('') +
    '<g class="a f6"><rect class="w" x="116" y="76" width="16" height="16" rx="5"/></g></svg>',

  settings: () => NS +
    '<g class="a p0"><rect class="w bd" x="14" y="8" width="298" height="38" rx="19"/><rect class="cb" x="28" y="18" width="38" height="18" rx="9"/><circle cx="57" cy="27" r="6.500" class="wt"/>' + bar(78, 24, 130, 'ln') + '</g>' +
    '<g class="a p2"><rect class="w bd" x="14" y="54" width="298" height="46" rx="14"/><path class="st thin" d="m30 72 6 6 6-6"/>' + bar(54, 74, 96, 'k') +
    '</g>' + typed(170, 66, 120, 't3') + typed(170, 78, 96, 't4') + typed(170, 90, 110, 't5') + '</svg>',

  info: () => NS +
    '<g transform="translate(90 55)"><g class="a p0"><path class="cb" d="M0-46L36-33V0C36 26 17 40 0 49-17 40-36 26-36 0V-33z"/></g><g class="a p1"><rect x="-11" y="-4" width="22" height="18" rx="4" class="wt"/><path class="stw" d="M-6-4v-6a6 6 0 0 1 12 0v6"/></g></g>' +
    '<rect class="w bd" x="166" y="10" width="132" height="90" rx="12"/>' + bar(182, 24, 60, 'k') + typed(182, 42, 100, 't1') + typed(182, 56, 86, 't2') + typed(182, 70, 98, 't3') + typed(182, 84, 64, 't4') + '</svg>',

  help: () => NS +
    '<g transform="translate(100 55)"><g class="a p0"><rect class="w bd" x="-34" y="-34" width="68" height="68" rx="22"/><circle class="st" r="13"/><path class="st thin" d="M-4.500-4a4.500 4.500 0 0 1 9 1.200c0 3-4.500 3.500-4.500 7M0 9.500h.01"/></g></g>' + rp(100, 55, 38, 'r2') +
    '<g transform="translate(230 55)"><g class="a p3"><g class="a spin"><g transform="translate(-36 -36) scale(3)"><path class="st thin" d="M20 12a8 8 0 1 1-2.600-5.900M20.500 3.500v4.600h-4.600" style="stroke-width:1.800"/></g></g></g></g></svg>'
};
