// ── ANNONCE AUTOMATIQUE DU DÉBUT DE RONDE ──
//
// Chaque matin (voir round-start-daily.js), le LENDEMAIN de l'ouverture d'une ronde, tous les
// abonnés « annonces officielles » reçoivent une notification : la ronde qui s'ouvre et sa
// date de fin, puis les matchs encore en retard des rondes précédentes. Le premier jour
// d'une ronde est justement le lendemain de l'échéance de la précédente, donc le premier
// jour où ses matchs non joués deviennent « en retard » : un seul message dit tout.
//
// Garde-fous :
//  • case « Annonce de début de ronde » (settings/autoNotifyRoundStart), DÉCOCHÉE par
//    défaut : le message part à tous les joueurs sans relecture ;
//  • une seule fois par ronde (settings/roundAnnounced), même si la fonction tourne deux
//    fois dans la journée ;
//  • rien en mode maintenance, rien hors phase de poules ou de finales.
//
// Les dates viennent de match-dates.js, comme partout ailleurs : le site, l'alerte retard
// et cette annonce ne peuvent pas se contredire.

const webpush = require('web-push');
const { matchDueDate, roundWindowStart, isMatchLate } = require('../../../match-dates.js');
const { fbRead: fbReadAuth, fbWrite: fbWriteAuth } = require('./fb-auth.js');

const DB_URL = process.env.FIREBASE_DB_URL;
const fbRead = (path) => fbReadAuth(DB_URL, path);
const fbWrite = (path, value) => fbWriteAuth(DB_URL, path, value);

const SITE_URL = 'https://airbasechesstour.netlify.app/';
const PRESENTIEL = ['Demis', 'Finale', '3ème place'];

const TOURS = {
  '32èmes':     { fr: '32e de finale',   de: 'Runde der letzten 64', en: 'Round of 64',   it: 'Trentaduesimi' },
  '16èmes':     { fr: '16e de finale',   de: 'Sechzehntelfinale',    en: 'Round of 32',   it: 'Sedicesimi' },
  '8èmes':      { fr: '8e de finale',    de: 'Achtelfinale',         en: 'Round of 16',   it: 'Ottavi' },
  'Quarts':     { fr: 'Quart de finale', de: 'Viertelfinale',        en: 'Quarter-final', it: 'Quarti di finale' }
};

// Court EXPRÈS : sur iPhone, une notification repliée ne montre que ses premières lignes.
// Le titre (nom du tournoi) et la 1re ligne portent l'essentiel ; les retards suivent.
const TXT = {
  fr: { locale: 'fr-CH', ronde: 'Ronde', ouverte: (r, d) => `♟ ${r} ouverte jusqu'au ${d}. Bon match à tous !`,
        nomRonde: n => `Ronde ${n}`, retardsDe: n => `⏰ Certains matchs de la ronde ${n} sont en retard :`,
        retardsPrec: '⏰ Certains matchs des rondes précédentes sont en retard :', fermer: 'Fermer' },
  de: { locale: 'de-CH', ronde: 'Runde', ouverte: (r, d) => `♟ ${r} offen bis ${d}. Viel Erfolg allen!`,
        nomRonde: n => `Runde ${n}`, retardsDe: n => `⏰ Einige Partien der Runde ${n} sind verspätet:`,
        retardsPrec: '⏰ Einige Partien früherer Runden sind verspätet:', fermer: 'Schliessen' },
  en: { locale: 'en-GB', ronde: 'Round', ouverte: (r, d) => `♟ ${r} open until ${d}. Good games, everyone!`,
        nomRonde: n => `Round ${n}`, retardsDe: n => `⏰ Some matches of round ${n} are late:`,
        retardsPrec: '⏰ Some matches of earlier rounds are late:', fermer: 'Close' },
  it: { locale: 'it-CH', ronde: 'Turno', ouverte: (r, d) => `♟ ${r} aperto fino al ${d}. Buona partita a tutti!`,
        nomRonde: n => `Turno ${n}`, retardsDe: n => `⏰ Alcune partite del turno ${n} sono in ritardo:`,
        retardsPrec: '⏰ Alcune partite dei turni precedenti sono in ritardo:', fermer: 'Chiudi' }
};
const L = (lang) => TXT[lang] || TXT.fr;

// Date civile en Suisse, AAAA-MM-JJ.
function jourSuisse(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(date);
}
// Les dates de match-dates.js sont des minuits LOCAUX de la machine : on les lit donc
// avec ses getters locaux, sans fuseau.
function civil(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Construit le message (fonction de la langue) pour la ronde dont l'annonce tombe
// `aujourdhui`, ou renvoie null. L'annonce part le JOUR D'OUVERTURE de la ronde, qui est
// le lendemain de l'échéance de la précédente (voir roundWindowStart) : ses retards
// apparaissent ce jour-là, et l'alerte retard admin (vers 7-8h) arrive avant l'envoi
// de 9h. Exporté pour les tests, et reproduit à l'identique par le site.
function jourApres(d) { const x = new Date(d.getTime()); x.setDate(x.getDate() + 1); return x; }
function construireAnnonce(settings, games, finals, aujourdhui) {
  const phaseFinale = settings.status === 'finals';
  if (settings.status !== 'playing' && !phaseFinale) return null;

  const candidats = phaseFinale
    ? finals.filter(f => f.player1 && f.player2 && !PRESENTIEL.includes(f.round))
    : games.filter(g => typeof g.round === 'number');
  const ouvreAujourdhui = candidats.find(m => {
    const debut = roundWindowStart(m, phaseFinale, settings, finals);
    return debut && civil(debut) === aujourdhui;
  });
  if (!ouvreAujourdhui) return null;

  const ronde = ouvreAujourdhui.round;
  const cle = (phaseFinale ? 'finales-' : 'poules-') + ronde;
  const fin = matchDueDate(ouvreAujourdhui, phaseFinale, settings, finals);

  const retardsPoules = games.filter(g => (g.scoreWhite === null || g.scoreWhite === undefined) && !g.annule
    && isMatchLate(g, false, settings, finals))
    .sort((a, b) => (a.round || 0) - (b.round || 0) || String(a.group).localeCompare(String(b.group)));
  const retardsFinales = finals.filter(f => f.score1 == null && f.player1 && f.player2
    && !PRESENTIEL.includes(f.round) && isMatchLate(f, true, settings, finals));
  const rondesEnRetard = [...new Set(retardsPoules.map(g => g.round))];

  const corps = (lang) => {
    const T = L(lang);
    const nomRonde = phaseFinale
      ? ((TOURS[ronde] || {})[lang] || (TOURS[ronde] || {}).fr || String(ronde))
      : T.nomRonde(ronde);
    const date = fin ? fin.toLocaleDateString(T.locale, { day: 'numeric', month: 'long' }) : '';
    let txt = T.ouverte(nomRonde, date);
    const n = retardsPoules.length + retardsFinales.length;
    if (n) {
      // Ligne vide avant les retards : l'annonce et le rappel se lisent comme deux blocs.
      txt += '\n\n' + (rondesEnRetard.length === 1 && !retardsFinales.length
        ? T.retardsDe(rondesEnRetard[0])
        : T.retardsPrec);
      retardsPoules.forEach(g => {
        const detail = rondesEnRetard.length > 1 ? `${g.group} · ${T.ronde} ${g.round}` : g.group;
        txt += `\n• ${g.playerWhite} vs ${g.playerBlack} (${detail})`;
      });
      retardsFinales.forEach(f => {
        const tour = (TOURS[f.round] || {})[lang] || f.round;
        txt += `\n• ${f.player1} vs ${f.player2} (${tour})`;
      });
    }
    return txt;
  };
  return { cle, corps };
}

async function runRoundStart(siteUrl, maintenant = new Date()) {
  const isDev = String(siteUrl || '').includes('dev--');
  const subPath = isDev ? 'subscriptions-dev' : 'subscriptions';
  const cleAnnonce = isDev ? 'roundAnnouncedDev' : 'roundAnnounced';
  const cleBilan = isDev ? 'roundAnnounceInfoDev' : 'roundAnnounceInfo';

  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY || !DB_URL)
    return { sent: false, code: 'no_config' };

  const settings = await fbRead('settings').catch(() => null) || {};
  if (settings.autoNotifyRoundStart !== true) return { sent: false, code: 'auto_off' };
  const maint = await fbRead('maintenance').catch(() => true);
  if (maint === true && !isDev) return { sent: false, code: 'maintenance' };

  const [gamesObj, finalsObj] = await Promise.all([
    fbRead('games').catch(() => ({})), fbRead('finals').catch(() => ({}))
  ]);
  const annonce = construireAnnonce(settings, Object.values(gamesObj || {}), Object.values(finalsObj || {}), jourSuisse(maintenant));
  if (!annonce) return { sent: false, code: 'no_round_today' };
  if (settings[cleAnnonce] === annonce.cle) return { sent: false, code: 'already_sent', cle: annonce.cle };

  // Noté AVANT l'envoi : un deuxième passage le même jour ne renvoie rien, même si
  // l'envoi a été interrompu à mi-chemin. Mieux vaut un message manquant qu'un doublon
  // chez tous les joueurs.
  await fbWrite('settings/' + cleAnnonce, annonce.cle);

  const subs = Object.entries(await fbRead(subPath).catch(() => ({})) || {})
    .filter(([, s]) => s?.endpoint && s?.keys?.p256dh && s?.keys?.auth && s?.prefs?.officiel !== false);
  webpush.setVapidDetails('mailto:airbasechesstour@gmail.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const res = { sent: true, cle: annonce.cle, success: 0, failed: 0, cleaned: 0 };
  for (const [id, sub] of subs) {
    const lang = sub.lang || 'fr';
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
        JSON.stringify({
          title: '🏆 ' + (settings.name || 'Air Base Chess Tour'),
          body: annonce.corps(lang),
          icon: '/icon-192.jpg',
          url: SITE_URL,
          tag: 'abct-ronde-' + annonce.cle,
          actions: [{ action: 'fermer', title: L(lang).fermer }]
        }),
        { TTL: 86400, urgency: 'high' }
      );
      res.success++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        await fbWrite(subPath + '/' + id, null).then(() => res.cleaned++).catch(() => {});
      } else res.failed++;
    }
  }
  // Bilan gardé dans la base : la rubrique « Annonce de début de ronde » l'affiche
  // (« envoyée le … à N appareils »), sans dépendre des journaux Netlify, éphémères.
  await fbWrite('settings/' + cleBilan, {
    cle: annonce.cle, date: new Date().toISOString(), mode: 'auto',
    success: res.success, failed: res.failed, cleaned: res.cleaned
  }).catch(() => {});
  return res;
}

module.exports = { runRoundStart, construireAnnonce };
