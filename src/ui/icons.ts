function svg(path: string, size = 15, extra = ""): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${path}</svg>`;
}

export function foxLogoSvg(size = 22, bgRounded = false): string {
  const backdrop = bgRounded
    ? `<rect x="4" y="4" width="120" height="120" rx="28" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128" fill="none" aria-hidden="true">
    ${backdrop}
    <!-- Deep Dynamic Crimson Ink Splash -->
    <path d="M22 68 C19 60 22 50 31 46 L14 39 L35 39 C36 29 44 23 54 25 L48 10 L62 24 C70 20 80 21 86 28 L108 11 L93 34 C101 36 107 43 105 51 L124 43 L106 59 C108 66 105 73 99 77 L123 87 L98 83 C95 93 88 99 79 101 L107 119 L74 103 C67 109 55 110 47 104 L28 113 L39 97 C31 94 25 87 26 78 L9 81 Z" fill="#880e22"/>
    <path d="M26 67 C24 59 27 51 35 48 L22 42 L39 42 C41 33 48 28 56 30 L52 16 L64 28 C71 25 80 26 85 32 L102 18 L90 37 C98 39 102 45 100 52 L117 46 L101 60 C103 66 100 72 95 75 L114 83 L94 80 C91 89 85 95 77 96 L98 111 L71 98 C64 103 54 103 47 98 L33 106 L42 93 C35 90 30 84 31 76 L17 78 Z" fill="#c81e32"/>
    <!-- Dynamic Paint Splatter Rays & Droplets -->
    <path d="M97 35 L117 24 L100 40 Z" fill="#c81e32"/>
    <path d="M95 85 L118 103 L91 89 Z" fill="#a81327"/>
    <circle cx="115" cy="18" r="3.4" fill="#c81e32"/>
    <circle cx="122" cy="30" r="2.1" fill="#880e22"/>
    <circle cx="120" cy="70" r="2.6" fill="#c81e32"/>
    <circle cx="114" cy="112" r="2.5" fill="#880e22"/>
    <circle cx="19" cy="27" r="2.7" fill="#c81e32"/>
    <circle cx="13" cy="95" r="2.3" fill="#a81327"/>
    <!-- Deep Layered Fox Shadow Behind Silhouette -->
    <path d="M51 46 L36 24 L35 55 L26 67 L43 83 L63 102 L83 83 L100 67 L91 55 L90 24 L75 46 Z" fill="#42050f" fill-opacity="0.52"/>
    <!-- Fierce Deep Geometric Fox Silhouette -->
    <path d="M49 43 L34 21 L33 52 L24 64 L41 80 L60 99 L79 80 L96 64 L87 52 L86 21 L71 43 Z" fill="#0b1120"/>
    <!-- Sharp Crimson Inner Ear Cutouts -->
    <path d="M46 42 L37 28 L36 49 Z" fill="#e11d48"/>
    <path d="M74 42 L83 28 L84 49 Z" fill="#e11d48"/>
    <!-- Sleek White Cheek & Muzzle Blaze (Cleanly Framed Above Jaw) -->
    <path d="M29 64 L47 67 L57 83 L55 89 L42 77 Z" fill="#ffffff"/>
    <path d="M91 64 L73 67 L63 83 L65 89 L78 77 Z" fill="#ffffff"/>
    <!-- Fierce Slanted Fox Eyes -->
    <path d="M40 55 L54 61 L42 62 Z" fill="#ffffff"/>
    <path d="M80 55 L66 61 L78 62 Z" fill="#ffffff"/>
    <!-- Crimson Center Forehead Accent & Dark Nose Tip -->
    <polygon points="60,48 63,56 60,61 57,56" fill="#c81e32"/>
    <polygon points="56,89 64,89 60,97" fill="#0b1120"/>
  </svg>`;
}

export const icons = {
  appLogo: foxLogoSvg(22, false),
  appLogoLarge: foxLogoSvg(38, false),
  save: (size = 15) =>
    svg(
      `<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>`,
      size
    ),
  saveAs: (size = 15) =>
    svg(
      `<path d="M17 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M12 12v6"/><path d="M9 15l3 3 3-3"/>`,
      size
    ),
  open: (size = 15) =>
    svg(
      `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>`,
      size
    ),
  undo: (size = 15) =>
    svg(`<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>`, size),
  redo: (size = 15) =>
    svg(`<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>`, size),
  sidebar: (size = 15) =>
    svg(`<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/>`, size),
  search: (size = 15) =>
    svg(`<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>`, size),
  cursor: (size = 15) =>
    svg(`<path d="M5 3l14 9-7 2-3 7z"/>`, size),
  hand: (size = 15) =>
    svg(
      `<path d="M18 11V6a2 2 0 0 0-4 0v4"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10V5a2 2 0 0 0-4 0v9"/><path d="M6 14l-1.5-1.5a2 2 0 0 0-2.8 2.8l4.8 4.8A4 4 0 0 0 9.3 21H15a5 5 0 0 0 5-5v-5a2 2 0 0 0-2-2z"/>`,
      size
    ),
  editText: (size = 15) =>
    svg(
      `<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/>`,
      size
    ),
  copy: (size = 15) =>
    svg(
      `<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`,
      size
    ),
  paste: (size = 15) =>
    svg(
      `<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>`,
      size
    ),
  alignLeft: (size = 14) =>
    svg(`<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/>`, size),
  alignCenter: (size = 14) =>
    svg(`<line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>`, size),
  alignRight: (size = 14) =>
    svg(`<line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="6" y1="18" x2="21" y2="18"/>`, size),
  titleBox: (size = 15) =>
    svg(`<path d="M4 7V4h16v3"/><line x1="12" y1="4" x2="12" y2="20"/><line x1="8" y1="20" x2="16" y2="20"/>`, size),
  paragraphBox: (size = 15) =>
    svg(`<path d="M13 4v16"/><path d="M17 4v16"/><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13"/>`, size),
  highlight: (size = 15) =>
    svg(`<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>`, size),
  underline: (size = 15) =>
    svg(`<path d="M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" y1="20" x2="20" y2="20"/>`, size),
  strikeout: (size = 15) =>
    svg(`<path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" y1="12" x2="20" y2="12"/>`, size),
  ink: (size = 15) =>
    svg(`<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>`, size),
  note: (size = 14) =>
    svg(`<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>`, size),
  rect: (size = 15) =>
    svg(`<rect x="3" y="5" width="18" height="14" rx="1.5"/>`, size),
  ellipse: (size = 15) =>
    svg(`<ellipse cx="12" cy="12" rx="9" ry="7"/>`, size),
  line: (size = 15) =>
    svg(`<line x1="4" y1="19" x2="20" y2="5"/>`, size),
  arrow: (size = 15) =>
    svg(`<line x1="5" y1="19" x2="19" y2="5"/><polyline points="9 5 19 5 19 15"/>`, size),
  triangle: (size = 15) =>
    svg(`<polygon points="12 4 21 19 3 19"/>`, size),
  diamond: (size = 15) =>
    svg(`<polygon points="12 3 21 12 12 21 3 12"/>`, size),
  star: (size = 15) =>
    svg(`<polygon points="12 2 15.1 8.4 22 9.4 17 14.3 18.2 21 12 17.8 5.8 21 7 14.3 2 9.4 8.9 8.4"/>`, size),
  shapes: (size = 15) =>
    svg(`<rect x="3" y="3" width="9" height="9" rx="1.5"/><circle cx="15.5" cy="15.5" r="5.5"/><polygon points="17 3 21 10 13 10"/>`, size),
  signature: (size = 15) =>
    svg(`<path d="M2 19h20"/><path d="M3 16c2-5 4-8 6-8s1 6 3 6 4-7 6-7 2 5 3 5"/>`, size),
  image: (size = 15) =>
    svg(`<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>`, size),
  rotateLeft: (size = 15) =>
    svg(`<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>`, size),
  rotateRight: (size = 15) =>
    svg(`<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>`, size),
  addPage: (size = 15) =>
    svg(`<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>`, size),
  trash: (size = 15) =>
    svg(`<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>`, size),
  extract: (size = 15) =>
    svg(`<path d="M14 3h7v7"/><path d="M10 14L21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>`, size),
  merge: (size = 15) =>
    svg(`<rect x="3" y="3" width="8" height="10" rx="1.5"/><rect x="13" y="11" width="8" height="10" rx="1.5"/><path d="M11 8h4v3"/>`, size),
  backArrow: (size = 16) =>
    svg(`<circle cx="12" cy="12" r="9"/><polyline points="12 8 8 12 12 16"/><line x1="16" y1="12" x2="8" y2="12"/>`, size),
  closeDoc: (size = 15) =>
    svg(`<path d="M18 6L6 18"/><path d="M6 6l12 12"/>`, size),
  chevronUp: (size = 13) => svg(`<polyline points="18 15 12 9 6 15"/>`, size),
  chevronDown: (size = 13) => svg(`<polyline points="6 9 12 15 18 9"/>`, size),
  closeX: (size = 13) => svg(`<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>`, size),
  home: (size = 15) =>
    svg(`<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>`, size),
  winMinimize: () =>
    svg(`<line x1="5" y1="12" x2="19" y2="12"/>`, 13),
  winMaximize: () =>
    svg(`<rect x="5" y="5" width="14" height="14" rx="1"/>`, 12),
  winClose: () =>
    svg(`<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>`, 13),
};
