// Elite Trainer Box catalogue: which sets had an ETB, and which promo card(s) came in each.
// An ETB holds booster packs of its own set plus a promo (Sword & Shield onwards), so:
//   card from a set with an ETB      → that set's ETB
//   card that is a known ETB promo   → the ETB it came in
// Researched 2026-12-08 from Bulbapedia's Elite Trainer Box table; every promo id and name checked on TCGdex.
// Pokémon Center ETBs (SV onwards) hold the same promo number with a Pokémon Center stamp.
//
// ETB = { set: '<TCGdex set id>', promos?: ['<TCGdex card id>', …], also?: [subset ids whose cards come in
//         the same packs, e.g. Trainer Gallery, Shiny Vault, Classic Collection] }
export const ETBS = [
  // ---- XY: no promo in the box
  { set: 'xy1' }, { set: 'xy2' }, { set: 'xy3' }, { set: 'xy4' }, { set: 'xy5' }, { set: 'xy6' }, { set: 'xy7' },
  { set: 'xy8' }, { set: 'xy9' }, { set: 'xy10' }, { set: 'xy11' }, { set: 'xy12' },
  { set: 'g1', promos: ['xyp-XY148'] },                              // Generations: Shaymin-EX
  // ---- Sun & Moon: promo only in the special-set boxes
  { set: 'sm1' }, { set: 'sm2' }, { set: 'sm3' }, { set: 'sm4' }, { set: 'sm5' }, { set: 'sm6' }, { set: 'sm7' },
  { set: 'sm8' }, { set: 'sm9' }, { set: 'sm10' }, { set: 'sm11' }, { set: 'sm12' },
  { set: 'sm3.5', promos: ['smp-SM70'] },                            // Shining Legends: Shining Ho-Oh
  { set: 'sm7.5', promos: ['smp-SM125'] },                           // Dragon Majesty: Naganadel-GX
  { set: 'sm115', promos: ['smp-SM210'], also: ['sma'] },            // Hidden Fates: Moltres & Zapdos & Articuno-GX
  // ---- Sword & Shield
  { set: 'swsh1', promos: ['swshp-SWSH076', 'swshp-SWSH077'] },      // ETB Plus: Zacian V / Zamazenta V (plain ETB: none)
  { set: 'swsh2' }, { set: 'swsh3' }, { set: 'swsh4' }, { set: 'swsh5' }, { set: 'swsh6' }, { set: 'swsh7' },
  { set: 'swsh3.5', promos: ['swshp-SWSH050'] },                     // Champion's Path: Charizard V
  { set: 'swsh4.5', promos: ['swshp-SWSH087'], also: ['swsh4.5sv'] }, // Shining Fates: Eevee VMAX
  { set: 'cel25', promos: ['swshp-SWSH144'], also: ['cel25cc'] },    // Celebrations: Greninja ☆
  { set: 'swsh8' },
  { set: 'swsh9', also: ['swsh9tg'] }, { set: 'swsh10', also: ['swsh10tg'] },
  { set: 'swsh10.5', promos: ['swshp-SWSH229'] },                    // Pokémon GO: Mewtwo V
  { set: 'swsh11', also: ['swsh11tg'] }, { set: 'swsh12', also: ['swsh12tg'] },
  { set: 'swsh12.5', promos: ['swshp-SWSH291'], also: ['swsh12.5gg'] }, // Crown Zenith: Lucario VSTAR
  // ---- Scarlet & Violet: every box has a promo (Pokémon Center boxes add a stamped copy of the same number)
  { set: 'sv01', promos: ['svp-014', 'svp-013'] },                   // Koraidon box / Miraidon box
  { set: 'sv02', promos: ['svp-027'] },                              // Pikachu
  { set: 'sv03', promos: ['svp-044'] },                              // Charmander
  { set: 'sv03.5', promos: ['svp-051'] },                            // 151: Snorlax
  { set: 'sv04', promos: ['svp-065', 'svp-066'] },                   // Roaring Moon box: Scream Tail / Iron Valiant box: Iron Bundle
  { set: 'sv04.5', promos: ['svp-075'] },                            // Paldean Fates: Mimikyu
  { set: 'sv05', promos: ['svp-097', 'svp-098'] },                   // Walking Wake box: Flutter Mane / Iron Leaves box: Iron Thorns
  { set: 'sv06', promos: ['svp-123'] },                              // Teal Mask Ogerpon
  { set: 'sv06.5', promos: ['svp-129'] },                            // Shrouded Fable: Pecharunt
  { set: 'sv07', promos: ['svp-141'] },                              // Stellar Crown: Noctowl
  { set: 'sv08', promos: ['svp-159'] },                              // Surging Sparks: Magneton
  { set: 'sv08.5', promos: ['svp-173'] },                            // Prismatic Evolutions: Eevee
  { set: 'sv09', promos: ['svp-189'] },                              // Journey Together: N's Zorua
  { set: 'sv10', promos: ['svp-203'] },                              // Destined Rivals: Team Rocket's Wobbuffet
  { set: 'sv10.5b', promos: ['svp-209'] },                           // Black Bolt: Thundurus
  { set: 'sv10.5w', promos: ['svp-210'] },                           // White Flare: Tornadus
  // ---- Mega Evolution
  { set: 'me01', promos: ['mep-009', 'mep-010'] },                   // Mega Gardevoir box: Alakazam / Mega Lucario box: Riolu
  { set: 'me02', promos: ['mep-022'] },                              // Phantasmal Flames: Charcadet
  { set: 'me02.5', promos: ['mep-031'] },                            // Ascended Heroes: N's Zekrom
  { set: 'me03', promos: ['mep-070'] },                              // Perfect Order: Tyrunt
  { set: 'me04', promos: ['mep-080'] },                              // Chaos Rising: Fennekin
  { set: 'me05', promos: ['mep-088'] },                              // Pitch Black: Zarude
  { set: '30th', promos: ['mep-101'], also: ['30th-c'] },            // 30th Celebration: Nidorina
  { set: 'me06', promos: ['mep-117'] },                              // Delta Reign: Kyogre
  // Flowing Fists (Riolu, MEP 127) isn't on TCGdex yet: add { set: '<id>', promos: ['mep-127'] } when it is.
];

const bySet = new Map();
for (const e of ETBS) for (const id of [e.set, ...(e.also || [])]) bySet.set(id, e);
const byPromo = new Map();
for (const e of ETBS) for (const id of e.promos || []) (byPromo.get(id) || byPromo.set(id, []).get(id)).push(e.set);

/** True if this set had an Elite Trainer Box. */
export const hasEtb = (setId) => bySet.has(setId);

/** The ETB (main set id) a set's cards come in: its own, or its parent's for a subset like a Trainer Gallery. */
export const etbSetOf = (setId) => bySet.get(setId)?.set || null;

/** The ETB set(s) a promo card came in ([] if it isn't a known ETB promo). */
export const etbsForPromo = (cardId) => byPromo.get(cardId) || [];

/**
 * Which ETB (set id) a scanned card most likely came from, or null.
 *  opening = the set the user is opening right now (picked, or learned from earlier scans).
 *  isPromo = the card is from a promo set.
 */
export function etbForCard(card, set, opening, isPromo) {
  if (isPromo) {
    const known = etbsForPromo(card.id);
    if (known.length) return known.includes(opening) ? opening : known[0];
    // An unknown promo scanned while opening a box is almost certainly that box's promo.
    return opening || null;
  }
  const e = bySet.get(set.id);
  return e ? e.set : null;
}
