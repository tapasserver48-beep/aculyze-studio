/**
 * Lead score, 0 to 100, with the reasons in plain words (owner's weights, 19 Dec 2026):
 *   phone number 35 · owner's name 25 · no website or a weak one 20 · busy and well reviewed 20
 * Rules only, so it is free, instant and the same every time.
 */
function scoreLead(lead, year = new Date().getFullYear()) {
  const f = lead.facts || {};
  const reasons = [];
  let score = 0;

  const phone = lead.phone || (f.phones && f.phones[0] && f.phones[0].value) || (f.whatsapp && f.whatsapp[0] && f.whatsapp[0].value);
  if (phone) { score += 35; reasons.push({ points: 35, text: 'Phone number found' }); }
  else reasons.push({ points: 0, text: 'No phone number yet' });

  if (f.owner && f.owner.name) { score += 25; reasons.push({ points: 25, text: `Owner named: ${f.owner.name}${f.owner.role ? ` (${f.owner.role})` : ''}` }); }

  const q = f.quality;
  if (lead.readStatus === 'no_site') { score += 20; reasons.push({ points: 20, text: 'No website' }); }
  else if (q && q.weak) {
    const why = [!q.https && 'not secure', !q.mobile && 'not made for phones', q.year != null && q.year < year - 2 && `last updated ${q.year}`].filter(Boolean).join(', ');
    score += 20; reasons.push({ points: 20, text: `Weak website${why ? ` (${why})` : ''}` });
  } else if (q) reasons.push({ points: 0, text: 'Has a good website' });
  else if (lead.readStatus === 'blocked' || lead.readStatus === 'unreachable' || lead.readStatus === 'robots') reasons.push({ points: 0, text: "Couldn't read the website" });

  const rating = lead.rating != null ? { value: lead.rating, count: lead.ratingCount || 0 } : f.rating;
  if (rating && rating.value >= 4 && rating.count >= 20) { score += 20; reasons.push({ points: 20, text: `Busy and well reviewed (${rating.value}★, ${rating.count} reviews)` }); }
  else if (rating && (rating.count >= 5 || rating.value >= 3.5)) { score += 10; reasons.push({ points: 10, text: `Some reviews (${rating.value}★, ${rating.count || 0})` }); }

  // Stage 2c: shown in "Why", no points (the weights are the owner's).
  if (lead.registry && lead.registry.cin) reasons.push({ points: 0, text: `Registered company${lead.registry.since ? ` since ${lead.registry.since.slice(0, 4)}` : ''}` });

  return { score: Math.min(100, score), reasons };
}

module.exports = { scoreLead };
