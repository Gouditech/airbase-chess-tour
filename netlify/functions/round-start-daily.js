const { schedule } = require('@netlify/functions');
const { runRoundStart } = require('./_shared/round-start-core.js');

// Annonce du début de ronde, à 9h heure SUISSE. Les horaires Netlify sont en UTC et la
// Suisse change d'heure : 9h y vaut 7h UTC en été, 8h UTC en hiver. La fonction tourne
// donc aux deux et n'agit que lorsqu'il est réellement 9h à Zurich. Le second passage
// tombe à 10h ou 8h suisses et ne fait rien.
exports.handler = schedule('2 7,8 * * *', async () => {
  try {
    const heure = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', hour12: false }).format(new Date()));
    if (heure !== 9) { console.log('Annonce de ronde : pas 9h en Suisse (' + heure + 'h), rien à faire'); return { statusCode: 200 }; }
    const siteUrl = process.env.URL || process.env.DEPLOY_PRIME_URL || '';
    console.log(JSON.stringify(await runRoundStart(siteUrl)));
  } catch (e) {
    console.log('Erreur annonce de ronde (non bloquant) :', e.message);
  }
  return { statusCode: 200 };
});
