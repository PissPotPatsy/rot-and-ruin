/* Recorded sounds. Every clip is CC0 (public domain); sources are listed in
   src/sfx/CREDITS.md. Vite inlines each file into the single-file build, so
   the game still loads offline. AudioBus decodes them after the first tap and
   keeps its synthesized sounds as the fallback while they load, or if a
   browser cannot decode MP3. */

import cloth from './sfx/cloth.mp3';
import dogBark1 from './sfx/dogBark1.mp3';
import dogBark2 from './sfx/dogBark2.mp3';
import dogBark3 from './sfx/dogBark3.mp3';
import dogGrowl from './sfx/dogGrowl.mp3';
import dogGrowl2 from './sfx/dogGrowl2.mp3';
import dogGrumble from './sfx/dogGrumble.mp3';
import dogSnarl from './sfx/dogSnarl.mp3';
import doorClose from './sfx/doorClose.mp3';
import glass from './sfx/glass.mp3';
import pistol1 from './sfx/pistol1.mp3';
import pistol2 from './sfx/pistol2.mp3';
import pistol3 from './sfx/pistol3.mp3';
import pump from './sfx/pump.mp3';
import reloadPistol from './sfx/reloadPistol.mp3';
import reloadRifle from './sfx/reloadRifle.mp3';
import rifle1 from './sfx/rifle1.mp3';
import rifle2 from './sfx/rifle2.mp3';
import rifle3 from './sfx/rifle3.mp3';
import shotgun1 from './sfx/shotgun1.mp3';
import shotgun2 from './sfx/shotgun2.mp3';
import smg1 from './sfx/smg1.mp3';
import smg2 from './sfx/smg2.mp3';
import smg3 from './sfx/smg3.mp3';
import step1 from './sfx/step1.mp3';
import step2 from './sfx/step2.mp3';
import step3 from './sfx/step3.mp3';
import step4 from './sfx/step4.mp3';
import toss from './sfx/toss.mp3';
import zombie1 from './sfx/zombie1.mp3';
import zombie2 from './sfx/zombie2.mp3';
import zombie3 from './sfx/zombie3.mp3';
import zombie4 from './sfx/zombie4.mp3';
import zombie5 from './sfx/zombie5.mp3';
import zombie6 from './sfx/zombie6.mp3';

export type ClipName =
  'pistol' | 'smg' | 'shotgun' | 'rifle' | 'reloadPistol' | 'reloadRifle' | 'pump' | 'zombie' | 'dogGrowl' | 'dogSnarl' | 'dogBark' | 'step' | 'cloth' | 'throw' | 'glass' | 'door';

/** Each name has one or more takes; a cue picks one at random. */
export const CLIP_URLS: Record<ClipName, readonly string[]> = {
  pistol: [pistol1, pistol2, pistol3],
  smg: [smg1, smg2, smg3],
  shotgun: [shotgun1, shotgun2],
  rifle: [rifle1, rifle2, rifle3],
  reloadPistol: [reloadPistol],
  reloadRifle: [reloadRifle],
  pump: [pump],
  zombie: [zombie1, zombie2, zombie3, zombie4, zombie5, zombie6],
  dogGrowl: [dogGrowl, dogGrowl2, dogGrumble],
  dogSnarl: [dogSnarl],
  dogBark: [dogBark1, dogBark2, dogBark3],
  step: [step1, step2, step3, step4],
  cloth: [cloth],
  throw: [toss],
  glass: [glass],
  door: [doorClose]
};
