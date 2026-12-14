// ═══════════════════════════════════════════════════
// TERRA VICTOIRE BOOKING ENGINE
// ═══════════════════════════════════════════════════

const CONTACT_PHONE = '+33 6 12 34 56 78';
const CONTACT_PHONE_HREF = 'tel:+33612345678';
const MAKE_WEBHOOK = 'https://hook.eu1.make.com/6xafqkht62wspddnucimsihmjo2pb261';

// flatpickr base config — French locale when available
function getFpBase(extra) {
  const locale = (typeof flatpickr !== 'undefined' && flatpickr.l10ns && flatpickr.l10ns.fr) ? flatpickr.l10ns.fr : undefined;
  return { dateFormat: 'd/m/Y', disableMobile: true, locale, ...extra };
}

// ─── Webhook helper ───────────────────────────────────────────
function buildPayload(eventType, extraData = {}) {
  const total = getCartTotal();
  const deposit = Math.round(total * 0.3);
  const paid = STATE.paymentMode === 'deposit' ? deposit : total;
  const remaining = STATE.paymentMode === 'deposit' ? (total - deposit) : 0;

  // Always-filled product label for Stripe (Make: map to line_items[0][price_data][product_data][name])
  let productName = '';
  if (STATE.journey === 'trial') productName = 'Terra Victoire - 2-day trial';
  else if (STATE.journey === 'camps' && STATE.campId) productName = 'Terra Victoire - ' + (CAMPS[STATE.campId]?.en?.name || 'Camp');
  else if (STATE.journey === 'annual' && STATE.annualId) productName = 'Terra Victoire - ' + (ANNUAL[STATE.annualId]?.en?.name || 'Annual program');
  else productName = 'Terra Victoire booking';
  // Fixed-date camps: send a readable label instead of the internal session id
  let campFixedDates = null;
  if (STATE.journey === 'camps' && STATE.campId === 'humanfab' && STATE.campSession) {
    const sess = (CAMPS.humanfab.sessions || []).find(x => x.id === STATE.campSession);
    if (sess) campFixedDates = sess.en;
  } else if (STATE.journey === 'camps' && STATE.campId === 'summer-tour') {
    campFixedDates = 'June 28 - July 18 2027';
  }
  const productDescription = [STATE.playerName, STATE.campStartDate || STATE.startMonth].filter(Boolean).join(' - ');

  // success_url_params is passed to Make so it can append them to the Stripe success_url.
  // After Stripe redirects back, the page detects ?booking=success and reads these params.
  const successParams = new URLSearchParams({
    booking: 'success',
    journey: STATE.journey || '',
    ...(STATE.campId ? { camp_id: STATE.campId } : {}),
    ...(paid ? { paid: String(paid) } : {}),
    ...(remaining ? { remaining: String(remaining) } : {}),
    ...(STATE.playerName ? { player: STATE.playerName } : {}),
    ...(STATE.campStartDate ? { start: STATE.campStartDate } : {}),
    payment_mode: STATE.paymentMode || 'full',
  }).toString();

  return {
    event: eventType,
    currency: 'eur',
    product_name: productName,
    product_description: productDescription,
    timestamp: new Date().toISOString(),
    language: STATE.lang,
    journey: STATE.journey,
    // Player / contact
    player_name: STATE.playerName,
    player_dob: STATE.playerDob,
    guardian_name: STATE.guardianName || null,
    contact_email: STATE.contactEmail,
    contact_phone: STATE.contactPhone,
    // Camps
    camp_id: STATE.campId || null,
    camp_name: STATE.campId ? CAMPS[STATE.campId]?.en?.name : null,
    camp_weeks: STATE.campWeeks || null,
    camp_start_date: STATE.campStartDate || campFixedDates || null,
    trial_dates: STATE.journey === 'trial' ? (STATE.campStartDate || null) : null,
    camp_session: STATE.campSession || null,
    accommodation: STATE.accomm !== 'none' ? STATE.accomm : null,
    accommodation_name: STATE.accomm !== 'none' ? ACCOMMODATION[STATE.accomm]?.en : null,
    // Annual
    annual_id: STATE.annualId || null,
    annual_name: STATE.annualId ? ANNUAL[STATE.annualId]?.en?.name : null,
    start_month: STATE.startMonth || null,
    duration: STATE.duration || null,
    school_level: STATE.schoolLevel || null,
    tournaments: STATE.tournaments || null,
    // Shared
    transfer: STATE.transfer,
    // Payment
    payment_mode: STATE.paymentMode || null,
    total_eur: total || null,
    deposit_eur: deposit || null,
    amount_charged_eur: paid || null,
    // Stripe-ready amounts in cents (multiply EUR × 100, rounded to integer)
    total_cents: Math.round((total || 0) * 100),
    deposit_cents: Math.round((deposit || 0) * 100),
    amount_charged_cents: Math.round((paid || 0) * 100),
    // For Make: append success_params to Stripe success_url
    // In Make: set Stripe success_url = "https://amirali03.github.io/terra-victoire-booking/?" + success_url_params
    success_url_params: successParams,
    ...extraData
  };
}

// POST to Make — Make returns { "checkout_url": "..." } in body — then redirect
async function sendWebhookAndCheckout(eventType, extraData = {}, btnEl) {
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = tx('Redirection…', 'Redirecting…'); }
  try {
    const payload = buildPayload(eventType, extraData);
    const res = await fetch(MAKE_WEBHOOK, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    // 302: Make sends Location header with Stripe URL
    if (res.type === 'opaqueredirect' || res.status === 302 || res.status === 301) {
      const loc = res.headers.get('Location');
      const url = loc || null;
      if (url) {
        window.parent.postMessage({ type: 'tv-redirect', url }, '*');
        setTimeout(() => { window.location.href = url; }, 100);
        return;
      }
    }
    // Fallback: try JSON body with checkout_url
    const raw = await res.text().then(t => t.trim());
    let url = null;
    try { const d = JSON.parse(raw); url = d.checkout_url || d.url || null; } catch (_) {}
    if (!url && /^https?:\/\//i.test(raw)) url = raw;
    if (url) {
      window.parent.postMessage({ type: 'tv-redirect', url }, '*');
      setTimeout(() => { window.location.href = url; }, 100);
    } else {
      console.error('Webhook raw response:', raw, 'status:', res.status);
      throw new Error('RAW: ' + raw);
    }
  } catch (e) {
    console.error('Checkout error:', e);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = tx('Réessayer', 'Try again'); }
    const errBox = document.getElementById('checkout-error');
    if (errBox) { errBox.textContent = e.message; errBox.style.display = 'block'; }
  }
}

// Annual application — POST only, no redirect
async function sendWebhookApplication() {
  try {
    const payload = buildPayload('application_submitted', { payment_step: 'none', requires_payment: false });
    await fetch(MAKE_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    console.warn('Application webhook failed:', e);
  }
}

// Products
const CAMPS = {
  'elite-20': {
    id: 'elite-20',
    fr: { name: 'Élite Performance', eyebrow: '20h / semaine', desc: 'Un programme d\'entraînement structuré combinant développement technique, tactique et physique pour aider les joueurs à renforcer leurs bases, gagner en régularité et franchir un cap.', tags: ['Âges 10–15'],
      detail: `<p>Le stage Élite Performance 20h est conçu pour les jeunes joueurs (10–15 ans) souhaitant progresser rapidement dans un environnement structuré et exigeant.</p>
      <ul><li><strong>20 heures</strong> d'entraînement par semaine</li><li>Travail technique, physique et mental quotidien</li><li>Suivi individuel par nos entraîneurs certifiés</li><li>Groupes de 4 à 6 joueurs de niveau homogène</li><li>Repas du midi inclus</li></ul>
      <p>Durée flexible : 1, 2 ou 3 semaines. Les lundis uniquement.</p>`
    },
    en: { name: 'Élite Performance', eyebrow: '20h / week', desc: 'A structured tennis training program combining technical, tactical and physical development to help players strengthen their foundations, build consistency and take their game further.', tags: ['Ages 10–15'],
      detail: `<p>The Élite Performance 20h camp is designed for young players (10–15) who want to progress rapidly in a structured, demanding environment.</p>
      <ul><li><strong>20 hours</strong> of training per week</li><li>Daily technical, physical and mental work</li><li>Individual follow-up by certified coaches</li><li>Groups of 4 to 6 players of homogeneous level</li><li>Lunch included</li></ul>
      <p>Flexible duration: 1, 2 or 3 weeks. Mondays only.</p>`
    },
    pricePerWeek: 850, minAge: 10, maxAge: 15, multiWeek: true,
  },
  'elite-30': {
    id: 'elite-30',
    fr: { name: 'Élite Performance Intensif', eyebrow: '30h / semaine', desc: 'Un programme immersif et à haut volume pour les joueurs compétitifs qui veulent repousser leurs limites grâce à un tennis intensif, une préparation physique spécialisée et un coaching individuel.', tags: ['Âges 15+'],
      detail: `<p>Le stage Élite Performance 30h est notre offre la plus intensive, destinée aux joueurs de 15 ans et plus visant le circuit professionnel ou les classements nationaux.</p>
      <ul><li><strong>30 heures</strong> d'entraînement par semaine</li><li>Entraînement le soir inclus (préparation physique avancée)</li><li>Vidéo-analyse de match</li><li>Préparation mentale avec un spécialiste</li><li>Repas du midi et dîner inclus</li></ul>
      <p>Durée flexible : 1, 2 ou 3 semaines. Les lundis uniquement.</p>`
    },
    en: { name: 'Élite Performance Intensive', eyebrow: '30h / week', desc: 'An immersive, high-volume training program for competitive players looking to push their limits through intensive tennis practice, specialised physical conditioning and individual coaching.', tags: ['Ages 15+'],
      detail: `<p>The Élite Performance 30h camp is our most intensive offering, aimed at players 15+ targeting the professional circuit or top national rankings.</p>
      <ul><li><strong>30 hours</strong> of training per week</li><li>Evening training sessions included (advanced physical preparation)</li><li>Match video analysis</li><li>Mental preparation with a specialist</li><li>Lunch and dinner included</li></ul>
      <p>Flexible duration: 1, 2 or 3 weeks. Mondays only.</p>`
    },
    pricePerWeek: 1250, minAge: 15, maxAge: 99, multiWeek: true,
  },
  'humanfab': {
    id: 'humanfab',
    fr: { name: 'HumanFab Performance Camp', eyebrow: '5 jours', desc: 'Une expérience unique de 5 jours combinant entraînement tennis de haut niveau avec un bilan de performance complet chez HumanFab.', tags: ['5 jours'],
      detail: `<p>Une expérience unique de 5 jours qui combine le meilleur du tennis de haut niveau et de la science du sport moderne.</p>
      <ul><li>Bilan de performance complet chez <strong>HumanFab</strong> (biomécanique, puissance, mobilité)</li><li>Entraînement tennis intensif adapté à votre profil biomécanique</li><li>Rapport de performance détaillé remis à l'issue du stage</li><li>Accès aux équipements HumanFab (salle de force, récupération)</li></ul>
      <p>Places très limitées par session (4 à 6 joueurs maximum).</p>`
    },
    en: { name: 'HumanFab Performance Camp', eyebrow: '5 days', desc: 'A unique 5-day experience combining high-level tennis training with a comprehensive performance assessment at HumanFab.', tags: ['5 days'],
      detail: `<p>A unique 5-day experience combining the best of high-level tennis and modern sports science.</p>
      <ul><li>Full performance assessment at <strong>HumanFab</strong> (biomechanics, power, mobility)</li><li>Intensive tennis training adapted to your biomechanical profile</li><li>Detailed performance report issued at the end of the camp</li><li>Access to HumanFab equipment (strength room, recovery)</li></ul>
      <p>Very limited places per session (4 to 6 players maximum).</p>`
    },
    price: 2700, minAge: null, maxAge: null, multiWeek: false, sessions: [
      { id: 's1', fr: '12–16 juillet 2027', en: 'July 12–16 2027', available: 4 },
      { id: 's2', fr: '19–23 juillet 2027', en: 'July 19–23 2027', available: 2 },
      { id: 's3', fr: '26–30 juillet 2027', en: 'July 26–30 2027', available: 6 },
    ]
  },
  'summer-tour': {
    id: 'summer-tour',
    fr: { name: 'Summer Tour', eyebrow: '30h / semaine', desc: 'Un stage pour progresser et repousser vos limites en compétition.', tags: ['28 juin – 18 juillet', 'UTR 7.0+'],
      detail: `<p>Le Summer Tour est un stage compétitif unique en son genre : 3 semaines de formation intense combinant entraînement quotidien et participation à des tournois officiels.</p>
      <ul><li>30 heures d'entraînement par semaine</li><li>Participation à plusieurs tournois UTR (niveau 7.0+ requis)</li><li>Encadrement tactique et analyse de matchs</li><li>Hébergement et pension complète inclus</li><li>Transport inter-tournois assuré</li></ul>
      <p><strong>Dates :</strong> 28 juin – 18 juillet 2027. Places très limitées.</p>`
    },
    en: { name: 'Summer Tour', eyebrow: '30h / week', desc: 'A camp to progress and push your limits in competition.', tags: ['28 Jun – 18 Jul', 'UTR 7.0+'],
      detail: `<p>The Summer Tour is a unique competitive camp: 3 weeks of intensive training combined with participation in official tournaments.</p>
      <ul><li>30 hours of training per week</li><li>Participation in multiple UTR tournaments (7.0+ rating required)</li><li>Tactical coaching and match analysis</li><li>Accommodation and full board included</li><li>Inter-tournament transport provided</li></ul>
      <p><strong>Dates:</strong> 28 June – 18 July 2027. Very limited places.</p>`
    },
    price: 3590, minAge: null, maxAge: null, multiWeek: false, fixedDates: true,
    placesLeft: 5
  }
};

const ANNUAL = {
  'high-level': {
    id: 'high-level',
    fr: { name: 'Programme Haut Niveau', eyebrow: '22h / semaine', desc: 'Un entraînement de tennis de haute performance à temps plein pour les joueurs visant le circuit professionnel et la compétition nationale de haut niveau.', tags: [] },
    en: { name: 'High-Level Program', eyebrow: '22h / week', desc: 'Full-time, high-performance tennis training for players aiming for the professional circuit and top-level national competition.', tags: [] },
    priceFrom: 1650
  },
  'tennis-studies': {
    id: 'tennis-studies',
    fr: { name: 'Tennis & Études', eyebrow: '13h / semaine', desc: 'Un programme équilibré alliant entraînement de tennis de haute performance, préparation physique et soutien scolaire personnalisé et structuré.', tags: ['Acadomia inclus'] },
    en: { name: 'Tennis & Studies', eyebrow: '13h / week', desc: 'A balanced program combining high-performance tennis training, physical preparation and structured, personalized academic support.', tags: ['Acadomia included'] },
    priceFrom: 1380
  }
};

const ACCOMMODATION = {
  none: { fr: 'Sans hébergement', en: 'No accommodation', price: 0 },
  'garden-city': { fr: 'Garden & City', en: 'Garden & City', price: 400, perWeek: true },
  'set-hotel-spa': { fr: 'Set Hotel & Spa', en: 'Set Hotel & Spa', price: null, tbc: true },
};

// ─── State ───────────────────────────────────────────────────
let STATE = {
  lang: 'fr',
  journey: null,       // 'camps' | 'annual' | 'trial'
  step: 0,
  // camps
  campId: null,
  campWeeks: 1,
  campStartDate: null,
  campSession: null,
  accomm: 'none',
  transfer: false,
  transferPickup: '',
  // annual
  annualId: null,
  startMonth: null,
  duration: null,     // months or 'full'
  schoolLevel: null,
  tournaments: 0,
  annualAccomm: 'none',
  // player
  playerName: '',
  playerDob: '',
  guardianName: '',
  contactEmail: '',
  contactPhone: '',
  // payment
  paymentMode: 'full', // 'full' | 'deposit'
};

// ─── Lang ─────────────────────────────────────────────────────
function setLang(l) {
  STATE.lang = l;
  document.documentElement.lang = l;
  document.querySelectorAll('.lang-btn').forEach(b => b.classList.toggle('active', b.textContent.toLowerCase() === l));
  // Re-render the current step so all tx() strings update
  if (STATE.renderFn) {
    STATE.renderFn();
  } else {
    applyLang();
  }
}

function t(elOrStr, fr, en) {
  if (typeof fr === 'string') return STATE.lang === 'fr' ? fr : en;
  // element with data-fr/data-en
  document.querySelectorAll('[data-fr]').forEach(el => {
    el.textContent = el.getAttribute('data-' + STATE.lang) || el.getAttribute('data-fr');
  });
}

function applyLang() {
  document.querySelectorAll('[data-fr]').forEach(el => {
    el.textContent = el.getAttribute('data-' + STATE.lang) || el.getAttribute('data-fr');
  });
  updateCartPanel();
}

function tx(fr, en) { return STATE.lang === 'fr' ? fr : en; }

// ─── Root renderer ────────────────────────────────────────────
const root = document.getElementById('booking-root');

function scrollToTop() {
  // scroll the iframe's own window to top; also postMessage parent in case iframe doesn't scroll
  window.scrollTo({ top: 0, behavior: 'instant' });
  try { window.parent.postMessage({ type: 'tv-scroll-top' }, '*'); } catch(e) {}
}

function render(html, isEntry) {
  root.innerHTML = `<div class="tv-screen">${html}</div>`;
  scrollToTop();
  applyLang();
  attachInputListeners();
}

function renderTemplate(id) {
  const tpl = document.getElementById(id);
  if (!tpl) return;
  root.innerHTML = `<div class="tv-screen tv-entry-anim">${tpl.innerHTML}</div>`;
  scrollToTop();
  applyLang();
  attachInputListeners();
}

// ─── Entry ────────────────────────────────────────────────────
function showEntry() {
  STATE = { ...STATE, journey: null, step: 0, renderFn: null, campId: null, campWeeks: 1, campStartDate: null, campSession: null, accomm: 'none', transfer: false, annualId: null, startMonth: null, duration: null, schoolLevel: null, tournaments: 0, annualAccomm: 'none', paymentMode: 'full' };
  renderTemplate('tpl-entry'); // renderTemplate always uses entry anim
}

function startJourney(type) {
  STATE.journey = type;
  if (type === 'camps') showCampStep1();
  else if (type === 'annual') showAnnualStep1();
  else if (type === 'trial') showTrialStep();
}

// ─── Helpers ──────────────────────────────────────────────────
function progressBar(steps, current) {
  return `<div class="progress-bar">` +
    steps.map((s, i) => {
      const cls = i < current ? 'done' : i === current ? 'active' : '';
      return `<div class="progress-step ${cls}">
        <div class="progress-circle">${i < current ? '✓' : i + 1}</div>
        <div class="progress-label">${s}</div>
        ${i < steps.length - 1 ? '<div class="progress-line"></div>' : ''}
      </div>`;
    }).join('') +
  `</div>`;
}

function backBtn(fn) {
  return `<button class="back-btn" onclick="${fn}">
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
    ${tx('Retour', 'Back')}
  </button>`;
}

function cartPanelContent() {
  const items = getCartItems();
  const total = getCartTotal();
  const deposit = Math.round(total * 0.3);
  const isAnnual = STATE.journey === 'annual';

  let content = '';
  if (items.length === 0) {
    content = `<div class="cart-empty">${tx('Votre sélection apparaîtra ici.', 'Your selection will appear here.')}</div>`;
  } else {
    content = `<div class="cart-items">` +
      items.map(it => `<div class="cart-item"><span class="cart-item-label">${it.label}</span><span class="cart-item-value">${it.value}</span></div>`).join('') +
    `</div>`;
    if (!isAnnual) {
      content += `<div class="cart-divider"></div>
      <div class="cart-total-row"><span>${tx('Total', 'Total')}</span><span>€${total.toLocaleString()}</span></div>`;
      if (STATE.journey === 'camps' && total > 0) {
        content += `<div class="cart-deposit-info">${tx('Acompte 30 %', '30% deposit')}: <strong>€${deposit.toLocaleString()}</strong><br>${tx('Solde', 'Balance')}: <strong>€${(total - deposit).toLocaleString()}</strong></div>`;
      }
    }
  }
  const tomBox = `<div class="cart-tom">
    <div class="cart-tom-label">${tx('Une question ?', 'Have a question?')}</div>
    <a href="${CONTACT_PHONE_HREF}" class="cart-tom-link">
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 9.81 19.79 19.79 0 01.5 1.18 2 2 0 012.49 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.91 7.09a16 16 0 006 6l.86-.86a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/></svg>
      ${tx('Contactez-nous', 'Contact us')} — ${CONTACT_PHONE}
    </a>
  </div>`;
  return `<div class="cart-title">${tx('Ma sélection', 'My selection')}</div>${content}${tomBox}`;
}

function cartPanel() {
  return `<div class="cart-panel" id="cart-panel">${cartPanelContent()}</div>`;
}

function getCartItems() {
  const items = [];
  if (STATE.journey === 'camps') {
    if (STATE.campId) {
      const c = CAMPS[STATE.campId];
      items.push({ label: tx('Stage', 'Camp'), value: c[STATE.lang].name });
      if (STATE.campId === 'summer-tour') {
        items.push({ label: tx('Dates', 'Dates'), value: '28 juin – 18 juil.' });
      } else if (STATE.campId === 'humanfab') {
        if (STATE.campSession) {
          const s = c.sessions.find(x => x.id === STATE.campSession);
          if (s) items.push({ label: tx('Session', 'Session'), value: s[STATE.lang] });
        }
      } else {
        if (STATE.campWeeks) items.push({ label: tx('Durée', 'Duration'), value: `${STATE.campWeeks} ${tx('semaine(s)', 'week(s)')}` });
        if (STATE.campStartDate) items.push({ label: tx('Début', 'Start'), value: STATE.campStartDate });
      }
      const basePrice = STATE.campId === 'summer-tour' ? 3590 : STATE.campId === 'humanfab' ? 2700 : (CAMPS[STATE.campId].pricePerWeek * STATE.campWeeks);
      if (basePrice) items.push({ label: tx('Stage', 'Camp'), value: `€${basePrice.toLocaleString()}` });
    }
    if (STATE.accomm && STATE.accomm !== 'none') {
      const a = ACCOMMODATION[STATE.accomm];
      const aPrice = a.perWeek ? a.price * (STATE.campWeeks || 1) : a.price;
      items.push({ label: a[STATE.lang], value: a.tbc ? tx('TBC', 'TBC') : `€${(aPrice||0).toLocaleString()}` });
    }
    if (STATE.transfer) items.push({ label: tx('Transport', 'Transfer'), value: '€50' });
  } else if (STATE.journey === 'annual') {
    if (STATE.annualId) {
      const p = ANNUAL[STATE.annualId];
      items.push({ label: tx('Programme', 'Program'), value: p[STATE.lang].name });
      if (STATE.startMonth) items.push({ label: tx('Début souhaité', 'Preferred start'), value: STATE.startMonth });
      if (STATE.duration) items.push({ label: tx('Durée', 'Duration'), value: STATE.duration === 'full' ? tx('Saison complète', 'Full season') : `${STATE.duration} ${tx('mois', 'months')}` });
      if (STATE.annualId === 'tennis-studies' && STATE.tournaments > 0) {
        items.push({ label: tx('Tournois', 'Tournaments'), value: `${STATE.tournaments} × €75 = €${STATE.tournaments * 75}` });
      }
    }
    if (STATE.transfer) items.push({ label: tx('Transport', 'Transfer'), value: '€50' });
  } else if (STATE.journey === 'trial') {
    items.push({ label: tx('Essai 2 jours', '2-day trial'), value: '€150' });
    if (STATE.campStartDate) items.push({ label: tx('Dates', 'Dates'), value: STATE.campStartDate });
    if (STATE.transfer) items.push({ label: tx('Transport', 'Transfer'), value: '€50' });
  }
  return items;
}

function getCartTotal() {
  if (STATE.journey === 'trial') return 150 + (STATE.transfer ? 50 : 0);
  if (STATE.journey === 'annual') return 0;
  if (!STATE.campId) return 0;
  let base = 0;
  if (STATE.campId === 'summer-tour') base = 3590;
  else if (STATE.campId === 'humanfab') base = 2700;
  else base = CAMPS[STATE.campId].pricePerWeek * (STATE.campWeeks || 1);
  if (STATE.accomm === 'garden-city') base += 400 * (STATE.campId === 'humanfab' ? 1 : (STATE.campWeeks || 1));
  if (STATE.transfer) base += 50;
  return base;
}

function updateCartPanel() {
  const el = document.getElementById('cart-panel');
  if (el) el.innerHTML = cartPanelContent();
}

function attachInputListeners() {
  // date fields
  document.querySelectorAll('[data-date]').forEach(inp => {
    flatpickr(inp, getFpBase({ allowInput: true,
      onChange([d]) { const key = inp.getAttribute('data-date'); STATE[key] = inp.value; updateCartPanel(); }
    }));
  });
  // flatpickr for camp start (only Mondays)
  const startInp = document.getElementById('camp-start');
  if (startInp) {
    flatpickr(startInp, getFpBase({
      allowInput: false,
      disable: [d => d.getDay() !== 1],
      onChange([d]) { STATE.campStartDate = startInp.value; updateCartPanel(); }
    }));
  }
  // trial date picker
  const trialInp = document.getElementById('trial-start');
  if (trialInp) {
    flatpickr(trialInp, getFpBase({
      allowInput: false,
      minDate: 'today',
      onChange([d]) {
        const d2 = new Date(d); d2.setDate(d2.getDate() + 1);
        const fmt = dt => dt.toLocaleDateString(STATE.lang === 'fr' ? 'fr-FR' : 'en-GB', {day:'2-digit',month:'long',year:'numeric'});
        STATE.campStartDate = fmt(d) + ' – ' + fmt(d2);
        updateCartPanel();
      }
    }));
  }
  // phone
  document.querySelectorAll('[data-phone]').forEach(inp => {
    inp.addEventListener('input', () => { inp.value = inp.value.replace(/[^\d\s+\-()]/g,''); });
  });
  // transfer
  const tfChk = document.getElementById('chk-transfer');
  if (tfChk) {
    tfChk.addEventListener('change', () => {
      STATE.transfer = tfChk.checked;
      const extra = document.getElementById('transfer-extra');
      if (extra) extra.classList.toggle('visible', tfChk.checked);
      updateCartPanel();
    });
  }
}

// ════════════════════════════════════
// JOURNEY A — CAMPS
// ════════════════════════════════════

function showCampStep1() {
  STATE.renderFn = showCampStep1;
  STATE.step = 0;
  const steps = [tx('Stage', 'Camp'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  const cards = Object.values(CAMPS).map(c => {
    const info = c[STATE.lang];
    const tags = info.tags.map(t => `<span class="tag">${t}</span>`).join('');
    // HumanFab: show total available places
    let placesBadge = '';
    if (c.id === 'summer-tour') {
      placesBadge = `<div class="places-badge"><span class="places-dot"></span>${c.placesLeft} ${tx('places restantes', 'places left')}</div>`;
    } else if (c.id === 'humanfab' && c.sessions) {
      const totalAvail = c.sessions.reduce((s, x) => s + x.available, 0);
      placesBadge = `<div class="places-badge"><span class="places-dot"></span>${totalAvail} ${tx('places restantes (toutes sessions)', 'places left (all sessions)')}</div>`;
    }
    const priceLabel = c.pricePerWeek ? `€${c.pricePerWeek.toLocaleString()} <span style="font-size:0.9rem;font-weight:300;color:var(--muted)">/${tx('sem.','wk')}</span>` : c.price ? `€${c.price.toLocaleString()}` : '';
    return `<div class="program-item${STATE.campId === c.id ? ' selected' : ''}" id="camp-card-${c.id}" onclick="selectCamp('${c.id}')">
      <div class="program-item-top">
        <div class="program-item-info">
          <div class="program-item-eyebrow">${info.eyebrow}</div>
          <div class="program-item-name">${info.name}</div>
          ${placesBadge}
          <div class="program-item-desc">${info.desc}</div>
          <div class="program-item-tags">${tags}</div>
          <div class="program-item-actions">
            <button class="btn-detail" onclick="event.stopPropagation();toggleCampDetail('${c.id}')">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              <span id="detail-btn-label-${c.id}">${tx('En savoir plus', 'Learn more')}</span>
            </button>
          </div>
        </div>
        <div class="program-item-right">
          <div class="program-item-price-big">${priceLabel}</div>
          <div class="program-item-radio"></div>
        </div>
      </div>
      <div class="camp-detail-panel" id="camp-detail-${c.id}">
        <div class="camp-detail-inner">${info.detail || info.desc}</div>
      </div>
    </div>`;
  }).join('');

  render(`
    ${progressBar(steps, 0)}
    ${backBtn('showEntry()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 1 sur 5', 'Step 1 of 5')}</div>
        <h2 class="step-heading">${tx('Choisissez votre stage.', 'Choose your camp.')}</h2>
        <p class="step-sub">${tx('Sélectionnez le stage auquel vous souhaitez participer.', 'Select the camp you want to attend.')}</p>
        <div class="program-items">${cards}</div>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToCampStep2()" ${STATE.campId ? '' : 'disabled'} id="camp1-next">${tx('Continuer', 'Continue')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function selectCamp(id) {
  STATE.campId = id; STATE.campWeeks = 1; STATE.campSession = null; STATE.campStartDate = null;
  document.querySelectorAll('.program-item').forEach(c => c.classList.remove('selected'));
  const card = document.getElementById('camp-card-' + id);
  if (card) card.classList.add('selected');
  document.getElementById('camp1-next').removeAttribute('disabled');
  updateCartPanel();
}

function goToCampStep2() {
  if (!STATE.campId) return;
  STATE.renderFn = goToCampStep2;
  STATE.step = 1;
  const steps = [tx('Stage', 'Camp'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  const c = CAMPS[STATE.campId];
  const info = c[STATE.lang];
  let dateSection = '';

  if (STATE.campId === 'summer-tour') {
    dateSection = `
      <div class="section-title">${tx('Dates du stage', 'Camp dates')}</div>
      <div class="info-block">
        <div class="info-row"><span class="info-label">${tx('Dates', 'Dates')}</span><span class="info-val">28 ${tx('juin', 'June')} – 18 ${tx('juillet', 'July')} 2027</span></div>
        <div class="info-row" style="margin-top:.4rem"><span class="info-label">${tx('Durée', 'Duration')}</span><span class="info-val">3 ${tx('semaines', 'weeks')}</span></div>
        <div class="info-row" style="margin-top:.4rem"><span class="info-label">${tx('Niveau', 'Level')}</span><span class="info-val">UTR 7.0+ (15/5)</span></div>
      </div>
      <div class="places-badge" style="margin-top:.5rem"><span class="places-dot"></span>${c.placesLeft} ${tx('places restantes', 'places left')}</div>`;
  } else if (STATE.campId === 'humanfab') {
    const sess = c.sessions.map(s => `
      <div class="session-item${STATE.campSession === s.id ? ' selected' : ''}" onclick="selectSession('${s.id}')">
        <span class="session-dates">${s[STATE.lang]}</span>
        <span class="session-avail${s.available <= 2 ? ' low' : ''}">${s.available} ${tx('places', 'places')}</span>
      </div>`).join('');
    dateSection = `
      <div class="section-title">${tx('Choisissez une session', 'Choose a session')}</div>
      <div class="session-list">${sess}</div>`;
  } else {
    // multi-week elite
    const wks = [1,2,3].map(w => `<button class="week-btn${STATE.campWeeks===w?' active':''}" onclick="setWeeks(${w})">${w} ${tx(w===1?'semaine':'semaines', w===1?'week':'weeks')}</button>`).join('');
    const price = c.pricePerWeek * (STATE.campWeeks||1);
    dateSection = `
      <div class="section-title">${tx('Durée du stage', 'Camp duration')}</div>
      <div class="week-selector">${wks}</div>
      <p style="margin-top:.5rem;font-size:.85rem;color:var(--color-light);">${tx('Total stage', 'Camp total')}: <strong>€${price.toLocaleString()}</strong></p>
      <div class="section-title" style="margin-top:1.25rem">${tx('Date de début (lundi)', 'Start date (Monday)')}</div>
      <div class="date-field-wrap">
        <input id="camp-start" class="field-input" type="text" placeholder="${tx('Choisir un lundi', 'Pick a Monday')}" value="${STATE.campStartDate||''}">
      </div>`;
  }

  render(`
    ${progressBar(steps, 1)}
    ${backBtn('showCampStep1()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 2 sur 5', 'Step 2 of 5')}</div>
        <h2 class="step-heading">${tx('Dates et durée.', 'Dates and duration.')}</h2>
        <p class="step-sub">${info.name}</p>
        ${dateSection}
        <div class="btn-row">
          <button class="btn-primary" onclick="goToCampStep3()">${tx('Continuer', 'Continue')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function selectSession(sid) {
  STATE.campSession = sid;
  document.querySelectorAll('.session-item').forEach(el => el.classList.remove('selected'));
  const sel = document.querySelector(`.session-item[onclick*="${sid}"]`);
  if (sel) sel.classList.add('selected');
  updateCartPanel();
}

function setWeeks(n) {
  STATE.campWeeks = n;
  document.querySelectorAll('.week-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.week-btn').forEach(b => { if (b.textContent.trim().startsWith(n)) b.classList.add('active'); });
  // easier approach: re-render
  goToCampStep2();
}

function goToCampStep3() {
  STATE.renderFn = goToCampStep3;
  STATE.step = 2;
  const steps = [tx('Stage', 'Camp'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  const isSummer = STATE.campId === 'summer-tour';

  let accommSection = '';
  if (isSummer) {
    accommSection = `
      <div class="section-title">${tx('Hébergement', 'Accommodation')}</div>
      <div class="info-block"><p>${tx('Hébergement et pension complète inclus.', 'Accommodation and full board included.')}</p></div>`;
  } else {
    const opts = Object.entries(ACCOMMODATION).map(([k, a]) => {
      const price = a.perWeek ? a.price * (STATE.campWeeks||1) : (a.price||0);
      const priceStr = a.tbc ? tx('Prix à confirmer', 'Price TBC') : (k === 'none' ? tx('Inclus dans le stage', 'Included') : `€${price.toLocaleString()}`);
      return `<div class="accomm-card${STATE.accomm===k?' selected':''}" onclick="setAccomm('${k}')">
        <div class="accomm-card-radio"></div>
        <div class="accomm-card-info">
          <div class="accomm-card-name">${a[STATE.lang]}</div>
          <div class="accomm-card-price">${priceStr}</div>
        </div>
      </div>`;
    }).join('');
    accommSection = `
      <div class="section-title">${tx('Hébergement', 'Accommodation')}</div>
      <div class="accomm-cards">${opts}</div>`;
  }

  render(`
    ${progressBar(steps, 2)}
    ${backBtn('goToCampStep2()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 3 sur 5', 'Step 3 of 5')}</div>
        <h2 class="step-heading">${tx('Hébergement et options.', 'Accommodation and options.')}</h2>
        ${accommSection}
        <div class="section-title" style="margin-top:1.5rem">${tx('Transport aéroport / gare', 'Airport / station transfer')}</div>
        <label class="checkbox-item">
          <input type="checkbox" id="chk-transfer" ${STATE.transfer?'checked':''}>
          <div class="checkbox-box"></div>
          <span class="checkbox-label">${tx('Transfert aller-retour', 'Return transfer')} — €50<small>${tx('Optionnel. Navette aéroport ou gare.', 'Optional. Airport or train station shuttle.')}</small></span>
        </label>
        <div class="transfer-extra${STATE.transfer?' visible':''}" id="transfer-extra">
          <div class="form-grid">
            <div class="field">
              <label class="field-label">${tx('Point de prise en charge', 'Pickup point')}</label>
              <select class="field-input" onchange="STATE.transferPickup=this.value">
                <option value="">${tx('Choisir…', 'Choose…')}</option>
                <option value="airport">${tx('Aéroport', 'Airport')}</option>
                <option value="station">${tx('Gare', 'Train station')}</option>
              </select>
            </div>
          </div>
        </div>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToCampStep4()">${tx('Continuer', 'Continue')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function setAccomm(k) {
  STATE.accomm = k;
  document.querySelectorAll('.accomm-card').forEach(el => el.classList.remove('selected'));
  const sel = document.querySelector(`.accomm-card[onclick*="'${k}'"]`);
  if (sel) sel.classList.add('selected');
  updateCartPanel();
}

function goToCampStep4() {
  STATE.renderFn = goToCampStep4;
  STATE.step = 3;
  const steps = [tx('Stage', 'Camp'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  const c = CAMPS[STATE.campId];
  const dob = STATE.playerDob;

  render(`
    ${progressBar(steps, 3)}
    ${backBtn('goToCampStep3()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 4 sur 5', 'Step 4 of 5')}</div>
        <h2 class="step-heading">${tx('Coordonnées du joueur.', 'Player details.')}</h2>
        <div class="form-grid">
          <div class="field">
            <label class="field-label">${tx('Prénom et nom', 'Full name')} <span>*</span></label>
            <input class="field-input" type="text" id="inp-player-name" value="${STATE.playerName}" placeholder="${tx('Nom complet du joueur', "Player's full name")}" oninput="STATE.playerName=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Date de naissance', 'Date of birth')} <span>*</span></label>
            <div class="date-field-wrap">
              <input class="field-input" type="text" id="inp-dob" data-date="playerDob" value="${STATE.playerDob}" placeholder="dd/mm/yyyy">
            </div>
          </div>
          <div class="field" id="guardian-field" style="${isUnder18(STATE.playerDob)?'':'display:none'}">
            <label class="field-label">${tx('Nom du responsable', 'Guardian name')} <span>*</span></label>
            <input class="field-input" type="text" id="inp-guardian" value="${STATE.guardianName}" placeholder="${tx('Nom complet', 'Full name')}" oninput="STATE.guardianName=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Email', 'Email')} <span>*</span></label>
            <input class="field-input" type="email" id="inp-email" value="${STATE.contactEmail}" placeholder="email@example.com" oninput="STATE.contactEmail=this.value">
            <div class="field-hint">${tx('Joueur si 18+ · Responsable si mineur', 'Player if 18+ · Guardian if under 18')}</div>
          </div>
          <div class="field">
            <label class="field-label">${tx('Téléphone', 'Phone')} <span>*</span></label>
            <input class="field-input" type="tel" id="inp-phone" data-phone value="${STATE.contactPhone}" placeholder="+33 6 00 00 00 00" oninput="STATE.contactPhone=this.value">
          </div>
        </div>
        <div class="divider"></div>
        <div class="terms-wrap">
          <div class="terms-box">
            <p>${tx('Annulations plus de 30 jours avant le début : remboursement intégral. Annulations dans les 30 jours : non remboursable. Paiement complet dû le premier jour si acompte choisi.', 'Cancellations more than 30 days before start: full refund. Cancellations within 30 days: non-refundable. Full amount due on the first day if deposit chosen.')}</p>
            <label class="checkbox-item">
              <input type="checkbox" id="chk-terms1" required>
              <div class="checkbox-box"></div>
              <span class="checkbox-label">${tx("J'accepte les conditions d'annulation et de dépôt ci-dessus.", 'I accept the cancellation and deposit terms above.')} *</span>
            </label>
            <label class="checkbox-item" style="margin-top:.5rem">
              <input type="checkbox" id="chk-gdpr" required>
              <div class="checkbox-box"></div>
              <span class="checkbox-label">${tx('Je consens au traitement de mes données personnelles par Terra Victoire pour gérer mon inscription.', 'I consent to Terra Victoire processing my personal data to manage my enrolment.')} *</span>
            </label>
            <label class="checkbox-item" style="margin-top:.5rem">
              <input type="checkbox" id="chk-photo">
              <div class="checkbox-box"></div>
              <span class="checkbox-label">${tx("Je consens à l'utilisation de mon image dans les supports de communication de Terra Victoire (optionnel).", 'I consent to Terra Victoire using my image in marketing materials (optional).')}</span>
            </label>
          </div>
        </div>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToCampStep5()">${tx('Continuer vers le paiement', 'Continue to payment')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);

  // DOB changes show/hide guardian
  const dobInp = document.getElementById('inp-dob');
  if (dobInp) {
    flatpickr(dobInp, getFpBase({ allowInput: true, maxDate: 'today',
      onChange([d]) {
        STATE.playerDob = dobInp.value;
        const gf = document.getElementById('guardian-field');
        if (gf) gf.style.display = isUnder18(dobInp.value) ? '' : 'none';
      }
    }));
  }
}

function isUnder18(dobStr) {
  if (!dobStr) return false;
  const parts = dobStr.split('/');
  if (parts.length !== 3) return false;
  const dob = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
  if (isNaN(dob)) return false;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
  return age < 18;
}

function getAgeFromDob(dobStr) {
  if (!dobStr) return null;
  const parts = dobStr.split('/');
  if (parts.length !== 3) return null;
  const dob = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
  if (isNaN(dob)) return null;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
  return age;
}

// Age eligibility for the selected camp (minAge / maxAge from CAMPS)
function checkCampEligibility() {
  const c = CAMPS[STATE.campId];
  const dobInp = document.getElementById('inp-dob');
  const age = getAgeFromDob(dobInp ? dobInp.value : STATE.playerDob);
  if (!c || age === null) return true;
  const tooYoung = c.minAge && age < c.minAge;
  const tooOld = c.maxAge && c.maxAge < 99 && age > c.maxAge;
  if (tooYoung || tooOld) {
    const name = c[STATE.lang].name;
    alert(tx(
      `Ce stage (${name}) n'est pas ouvert à ce joueur (âge requis : ${c.minAge || 0} à ${c.maxAge && c.maxAge < 99 ? c.maxAge : '+'} ans). Veuillez choisir un autre stage ou nous contacter.`,
      `This camp (${name}) is not available for this player (required age: ${c.minAge || 0} to ${c.maxAge && c.maxAge < 99 ? c.maxAge : 'any'}). Please choose another camp or contact us.`
    ));
    return false;
  }
  return true;
}

function validateCampStep4() {
  if (!checkCampEligibility()) return false;
  const name = document.getElementById('inp-player-name');
  const email = document.getElementById('inp-email');
  const terms1 = document.getElementById('chk-terms1');
  const gdpr = document.getElementById('chk-gdpr');
  if (!name.value.trim() || !email.value.trim() || !terms1.checked || !gdpr.checked) {
    alert(tx('Veuillez remplir tous les champs obligatoires.', 'Please fill in all required fields.'));
    return false;
  }
  return true;
}

function goToCampStep5(skipValidation) {
  if (!skipValidation && !validateCampStep4()) return;
  STATE.renderFn = () => goToCampStep5(true);
  STATE.step = 4;
  const total = getCartTotal();
  const deposit = Math.round(total * 0.3);
  const steps = [tx('Stage', 'Camp'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  const c = CAMPS[STATE.campId];
  const info = c[STATE.lang];
  const accommName = STATE.accomm !== 'none' ? ACCOMMODATION[STATE.accomm][STATE.lang] : tx('Aucun', 'None');
  const accommPrice = STATE.accomm === 'garden-city' ? (400 * (STATE.campWeeks||1)) : 0;

  render(`
    ${progressBar(steps, 4)}
    ${backBtn('goToCampStep4()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 5 sur 5', 'Step 5 of 5')}</div>
        <h2 class="step-heading">${tx('Paiement.', 'Payment.')}</h2>
        <div class="review-box">
          <div class="review-title">${tx('RÉCAPITULATIF', 'SUMMARY')}</div>
          <div class="review-items">
            <div class="review-item"><span class="review-item-label">${tx('Stage', 'Camp')}</span><span class="review-item-value">${info.name}</span></div>
            ${STATE.campId === 'summer-tour' ? `<div class="review-item"><span class="review-item-label">${tx('Dates', 'Dates')}</span><span class="review-item-value">28 juin – 18 juil. 2027</span></div>` : ''}
            ${STATE.campId !== 'summer-tour' && STATE.campId !== 'humanfab' ? `<div class="review-item"><span class="review-item-label">${tx('Durée', 'Duration')}</span><span class="review-item-value">${STATE.campWeeks} ${tx('sem.','wk')}</span></div>` : ''}
            ${STATE.campStartDate ? `<div class="review-item"><span class="review-item-label">${tx('Début', 'Start')}</span><span class="review-item-value">${STATE.campStartDate}</span></div>` : ''}
            <div class="review-item"><span class="review-item-label">${tx('Hébergement', 'Accommodation')}</span><span class="review-item-value">${accommName}</span></div>
            ${STATE.transfer ? `<div class="review-item"><span class="review-item-label">${tx('Transport', 'Transfer')}</span><span class="review-item-value">€50</span></div>` : ''}
            <div class="review-divider"></div>
          </div>
          <div class="review-total"><span>${tx('Total', 'Total')}</span><span>€${total.toLocaleString()}</span></div>
          <div class="review-deposit">${tx('Acompte 30 %', '30% deposit')}: €${deposit.toLocaleString()} · ${tx('Solde', 'Balance')}: €${(total-deposit).toLocaleString()}</div>
        </div>

        <div class="section-title">${tx('Choisissez votre mode de paiement', 'Choose your payment mode')}</div>
        <div class="payment-options">
          <div class="payment-opt${STATE.paymentMode==='full'?' selected':''}" onclick="setPayment('full')">
            <div class="payment-opt-top">
              <div class="payment-opt-radio"></div>
              <div class="payment-opt-info">
                <div class="payment-opt-label">${tx('Paiement intégral', 'Pay in full')}</div>
                <div class="payment-opt-desc">${tx('Aucun solde restant.', 'No remaining balance.')}</div>
              </div>
              <div class="payment-opt-amount">€${total.toLocaleString()}</div>
            </div>
          </div>
          <div class="payment-opt${STATE.paymentMode==='deposit'?' selected':''}" onclick="setPayment('deposit')">
            <div class="payment-opt-top">
              <div class="payment-opt-radio"></div>
              <div class="payment-opt-info">
                <div class="payment-opt-label">${tx('Acompte 30 %', '30% deposit')}</div>
                <div class="payment-opt-desc">${tx('Solde de', 'Balance of')} €${(total-deposit).toLocaleString()} ${tx('payable le premier jour.', 'payable on the first day.')}</div>
              </div>
              <div class="payment-opt-amount">€${deposit.toLocaleString()}</div>
            </div>
          </div>
        </div>

        <div class="btn-row" style="margin-top:1.5rem">
          <button id="camp-pay-btn" class="btn-primary" onclick="proceedToCheckout(this)">${tx('Payer avec Stripe', 'Pay with Stripe')}</button>
          <button class="select-btn" onclick="goToCampStep2()">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            ${tx('Modifier ma sélection', 'Edit my selection')}
          </button>
        </div>
        <div id="checkout-error" style="display:none;margin-top:.75rem;padding:.75rem 1rem;background:#fef2f2;border:1px solid #fca5a5;border-radius:8px;color:#991b1b;font-size:.85rem;"></div>
        <p style="font-size:.75rem;color:var(--color-light);margin-top:.75rem;">${tx('Paiement sécurisé via Stripe. Vous serez redirigé vers la page de paiement.', 'Secure payment via Stripe. You will be redirected to the payment page.')}</p>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function setPayment(mode) {
  STATE.paymentMode = mode;
  document.querySelectorAll('.payment-opt').forEach(el => el.classList.remove('selected'));
  document.querySelectorAll('.payment-opt').forEach(el => { if (el.getAttribute('onclick').includes(`'${mode}'`)) el.classList.add('selected'); });
}

function proceedToCheckout(btnEl) {
  sendWebhookAndCheckout('stripe_checkout', { payment_step: 'redirect_to_stripe' }, btnEl);
}

function showCampSuccess() {
  // Success screen shown after Stripe redirect back (no second webhook — Make handles confirmation)
  const total = getCartTotal();
  const deposit = Math.round(total * 0.3);
  const paid = STATE.paymentMode === 'deposit' ? deposit : total;
  const remaining = STATE.paymentMode === 'deposit' ? (total - deposit) : 0;
  const c = CAMPS[STATE.campId];
  render(`
    <div class="success-wrap">
      <div class="success-icon">
        <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
      </div>
      <div data-wf--title-tag--variant="base">
        <div style="display:flex;align-items:center;gap:8px;justify-content:center;margin-bottom:.75rem;">
          <div style="width:40px;height:1px;background:var(--color-blue)"></div>
          <span style="font-size:.7rem;text-transform:uppercase;letter-spacing:.12em;color:var(--color-blue);font-weight:600;">${tx('RÉSERVATION CONFIRMÉE', 'BOOKING CONFIRMED')}</span>
          <div style="width:40px;height:1px;background:var(--color-blue)"></div>
        </div>
      </div>
      <h2>${tx('Bienvenue à Terra Victoire.', 'Welcome to Terra Victoire.')}</h2>
      <p>${tx('Votre réservation a été reçue et le paiement confirmé. Vous recevrez un email de confirmation dans les prochaines minutes.', 'Your booking has been received and payment confirmed. You will receive a confirmation email shortly.')}</p>
      <div class="success-detail">
        <div class="success-detail-row">
          <span class="success-detail-label">${tx('Stage', 'Camp')}</span>
          <span class="success-detail-value">${c[STATE.lang].name}</span>
        </div>
        ${STATE.campStartDate ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Date', 'Date')}</span><span class="success-detail-value">${STATE.campStartDate}</span></div>` : ''}
        <div class="success-detail-row">
          <span class="success-detail-label">${tx('Montant payé', 'Amount paid')}</span>
          <span class="success-detail-value">€${paid.toLocaleString()}</span>
        </div>
        ${remaining > 0 ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Solde restant', 'Remaining balance')}</span><span class="success-detail-value">€${remaining.toLocaleString()} ${tx('(dû le premier jour)', '(due on first day)')}</span></div>` : ''}
      </div>
      <p style="font-size:.8rem;color:var(--color-light);margin-bottom:.5rem;">${tx('Un questionnaire post-inscription vous sera envoyé par email pour finaliser votre profil.', 'A post-booking questionnaire will be sent by email to finalise your profile.')}</p>
      <div>
        <a href="${CONTACT_PHONE_HREF}" class="success-tom">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 9.81 19.79 19.79 0 01.5 1.18 2 2 0 012.49 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.91 7.09a16 16 0 006 6l.86-.86a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/></svg>
          ${tx('Contactez-nous', 'Contact us')}: ${CONTACT_PHONE}
        </a>
      </div>
    </div>
  `);
}

// ── Camp detail inline expand ──────────────────────────────────
function toggleCampDetail(campId) {
  const panel = document.getElementById('camp-detail-' + campId);
  const label = document.getElementById('detail-btn-label-' + campId);
  if (!panel) return;
  const isOpen = panel.classList.contains('open');
  // Close all others first
  document.querySelectorAll('.camp-detail-panel.open').forEach(p => {
    p.classList.remove('open');
    const id = p.id.replace('camp-detail-', '');
    const lbl = document.getElementById('detail-btn-label-' + id);
    if (lbl) lbl.textContent = tx('En savoir plus', 'Learn more');
  });
  if (!isOpen) {
    panel.classList.add('open');
    if (label) label.textContent = tx('Masquer', 'Hide');
  }
}

// ════════════════════════════════════
// JOURNEY B — ANNUAL PROGRAMMES
// ════════════════════════════════════

function showAnnualStep1() {
  STATE.renderFn = showAnnualStep1;
  STATE.step = 0;
  const steps = [tx('Programme', 'Program'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Candidature', 'Application')];

  const cards = Object.values(ANNUAL).map(p => {
    const info = p[STATE.lang];
    const tags = info.tags.map(t => `<span class="tag">${t}</span>`).join('');
    return `<div class="program-item${STATE.annualId === p.id ? ' selected' : ''}" id="annual-card-${p.id}" onclick="selectAnnual('${p.id}')">
      <div class="program-item-top">
        <div class="program-item-info">
          <div class="program-item-eyebrow">${info.eyebrow}</div>
          <div class="program-item-name">${info.name}</div>
          <div class="program-item-desc">${info.desc}</div>
          <div class="program-item-tags">${tags}</div>
        </div>
        <div class="program-item-right">
          <div class="program-item-price-big">${tx('À partir de','From')} <br>€${p.priceFrom.toLocaleString()} <span style="font-size:0.9rem;font-weight:300;color:var(--muted)">/mois</span></div>
          <div class="program-item-radio"></div>
        </div>
      </div>
    </div>`;
  }).join('');

  render(`
    ${progressBar(steps, 0)}
    ${backBtn('showEntry()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 1 sur 4', 'Step 1 of 4')}</div>
        <h2 class="step-heading">${tx('Choisissez votre programme.', 'Choose your program.')}</h2>
        <p class="step-sub">${tx('Programmes annuels pour joueurs à temps plein.', 'Annual programs for full-time players.')}</p>
        <div class="program-items">${cards}</div>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToAnnualStep2()" ${STATE.annualId ? '' : 'disabled'} id="annual1-next">${tx('Continuer', 'Continue')}</button>
        </div>
        <div class="trial-alt-link">
          ${tx('Pas sûr(e) de votre choix ?', 'Not sure yet?')} <a onclick="startJourney('trial')">${tx('Découvrir avec un essai 2 jours (€150)', 'Try a 2-day trial (€150)')}</a>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function selectAnnual(id) {
  STATE.annualId = id;
  document.querySelectorAll('.program-item').forEach(c => c.classList.remove('selected'));
  const card = document.getElementById('annual-card-' + id);
  if (card) card.classList.add('selected');
  document.getElementById('annual1-next').removeAttribute('disabled');
  updateCartPanel();
}

function goToAnnualStep2() {
  if (!STATE.annualId) return;
  STATE.renderFn = goToAnnualStep2;
  STATE.step = 1;
  const steps = [tx('Programme', 'Program'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Candidature', 'Application')];
  const p = ANNUAL[STATE.annualId];

  const months = [
    tx('Sep', 'Sep'), tx('Oct', 'Oct'), tx('Nov', 'Nov'), tx('Déc', 'Dec'),
    tx('Jan', 'Jan'), tx('Fév', 'Feb'), tx('Mar', 'Mar'), tx('Avr', 'Apr'),
    tx('Mai', 'May'), tx('Juin', 'Jun'), tx('Juil', 'Jul'), tx('Août', 'Aug')
  ];
  const monthBtns = months.map((m, i) => {
    const val = m;
    return `<button class="month-btn${STATE.startMonth === val ? ' active' : ''}" onclick="setMonth('${val}')">${m}</button>`;
  }).join('');

  const durationBtns = [1,2,3,4,5,6,7,8,9,10].map(n =>
    `<button class="week-btn${STATE.duration===n?' active':''}" onclick="setDuration(${n})">${n} ${tx(n===1?'mois':'mois', n===1?'month':'months')}</button>`
  ).join('') + `<button class="week-btn${STATE.duration==='full'?' active':''}" onclick="setDuration('full')">${tx('Saison complète', 'Full season')}</button>`;

  render(`
    ${progressBar(steps, 1)}
    ${backBtn('showAnnualStep1()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 2 sur 4', 'Step 2 of 4')}</div>
        <h2 class="step-heading">${tx('Date de début et durée.', 'Start date and duration.')}</h2>
        <p class="step-sub">${p[STATE.lang].name}</p>
        <div class="section-title">${tx('Mois de début souhaité', 'Preferred starting month')}</div>
        <p style="font-size:.8rem;color:var(--color-light);margin-bottom:.5rem;">${tx('La saison court du 1er septembre au 31 août.', 'The season runs from 1 September to 31 August.')}</p>
        <div class="month-picker">${monthBtns}</div>
        <div class="section-title" style="margin-top:1.5rem">${tx('Durée souhaitée', 'Desired duration')}</div>
        <div class="week-selector">${durationBtns}</div>
        ${STATE.duration && STATE.annualId ? `<p style="margin-top:.5rem;font-size:.85rem;color:var(--color-light);">${tx('Estimation', 'Estimate')}: <strong>${getDurationPrice()}</strong></p>` : ''}
        <div class="btn-row">
          <button class="btn-primary" onclick="goToAnnualStep3()">${tx('Continuer', 'Continue')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function setMonth(m) {
  STATE.startMonth = m;
  document.querySelectorAll('.month-btn').forEach(b => b.classList.toggle('active', b.textContent === m));
  updateCartPanel();
}

function setDuration(d) {
  STATE.duration = d;
  goToAnnualStep2(); // re-render to update price
}

function getDurationPrice() {
  if (!STATE.annualId || !STATE.duration) return '';
  const base = ANNUAL[STATE.annualId].priceFrom;
  if (STATE.duration === 'full') return `€${(base * 10).toLocaleString()}`;
  return `€${(base * STATE.duration).toLocaleString()}`;
}

function goToAnnualStep3() {
  STATE.renderFn = goToAnnualStep3;
  STATE.step = 2;
  const steps = [tx('Programme', 'Program'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Candidature', 'Application')];
  const isTE = STATE.annualId === 'tennis-studies';

  let schoolSection = '';
  if (isTE) {
    const college = ['6e','5e','4e','3e'].map(l => `<button class="week-btn${STATE.schoolLevel===l?' active':''}" onclick="setSchoolLevel('${l}')">${l}</button>`).join('');
    const lycee = ['Seconde','Première','Terminale'].map(l => `<button class="week-btn${STATE.schoolLevel===l?' active':''}" onclick="setSchoolLevel('${l}')">${l}</button>`).join('');
    schoolSection = `
      <div class="section-title">${tx('Niveau scolaire', 'School level')}</div>
      <div class="school-cols">
        <div>
          <div class="school-group-title">Collège</div>
          <div class="week-selector">${college}</div>
        </div>
        <div>
          <div class="school-group-title">Lycée</div>
          <div class="week-selector">${lycee}</div>
        </div>
      </div>`;
  }

  let tournamentSection = '';
  if (isTE) {
    tournamentSection = `
      <div class="section-title">${tx('Soutien tournois (optionnel)', 'Tournament support (optional)')}</div>
      <p style="font-size:.8rem;color:var(--color-light);margin-bottom:.4rem;">€75 ${tx('par tournoi', 'per tournament')} · 0–16 tournois</p>
      <div class="counter-wrap">
        <button class="counter-btn" onclick="setTournaments(Math.max(0,STATE.tournaments-1))">−</button>
        <span class="counter-value" id="tournament-count">${STATE.tournaments}</span>
        <button class="counter-btn" onclick="setTournaments(Math.min(16,STATE.tournaments+1))">+</button>
        <span class="counter-cost" id="tournament-cost">${STATE.tournaments > 0 ? '= €'+(STATE.tournaments*75) : ''}</span>
      </div>`;
  }

  const accommOpts = Object.entries(ACCOMMODATION).filter(([k]) => k !== 'none').concat([['none', ACCOMMODATION.none]]).map(([k,a]) => {
    return `<div class="accomm-card${STATE.annualAccomm===k?' selected':''}" onclick="setAnnualAccomm('${k}')">
      <div class="accomm-card-radio"></div>
      <div class="accomm-card-info">
        <div class="accomm-card-name">${a[STATE.lang]}</div>
        <div class="accomm-card-price">${a.tbc ? tx('À confirmer', 'TBC') : (k === 'none' ? tx('Sans hébergement', 'No accommodation') : `€${a.price}/${tx('semaine', 'week')}`)}</div>
      </div>
    </div>`;
  }).join('');

  render(`
    ${progressBar(steps, 2)}
    ${backBtn('goToAnnualStep2()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 3 sur 4', 'Step 3 of 4')}</div>
        <h2 class="step-heading">${tx('Options du programme.', 'Program options.')}</h2>
        ${schoolSection}
        ${tournamentSection}
        <div class="section-title" style="margin-top:1.5rem">${tx('Hébergement', 'Accommodation')}</div>
        <div class="accomm-cards">${accommOpts}</div>
        <div class="section-title" style="margin-top:1.5rem">${tx('Transport aéroport / gare', 'Airport / station transfer')}</div>
        <label class="checkbox-item">
          <input type="checkbox" id="chk-transfer" ${STATE.transfer?'checked':''}>
          <div class="checkbox-box"></div>
          <span class="checkbox-label">${tx('Transfert aller-retour', 'Return transfer')} — €50<small>${tx('Optionnel. Navette aéroport ou gare.', 'Optional. Airport or train station shuttle.')}</small></span>
        </label>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToAnnualStep4()">${tx('Continuer vers la candidature', 'Continue to application')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function setSchoolLevel(l) {
  STATE.schoolLevel = l;
  document.querySelectorAll('.week-btn').forEach(b => { if (b.getAttribute('onclick') && b.getAttribute('onclick').includes(`'${l}'`)) b.classList.add('active'); else if (b.closest('.school-cols')) b.classList.remove('active'); });
}

function setTournaments(n) {
  STATE.tournaments = n;
  const cnt = document.getElementById('tournament-count');
  const cost = document.getElementById('tournament-cost');
  if (cnt) cnt.textContent = n;
  if (cost) cost.textContent = n > 0 ? '= €' + (n * 75) : '';
  updateCartPanel();
}

function setAnnualAccomm(k) {
  STATE.annualAccomm = k;
  document.querySelectorAll('.accomm-card').forEach(el => el.classList.remove('selected'));
  const sel = document.querySelector(`.accomm-card[onclick*="'${k}'"]`);
  if (sel) sel.classList.add('selected');
  updateCartPanel();
}

function goToAnnualStep4() {
  STATE.renderFn = goToAnnualStep4;
  STATE.step = 3;
  const steps = [tx('Programme', 'Program'), tx('Dates', 'Dates'), tx('Options', 'Options'), tx('Candidature', 'Application')];
  const p = ANNUAL[STATE.annualId];

  render(`
    ${progressBar(steps, 3)}
    ${backBtn('goToAnnualStep3()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 4 sur 4', 'Step 4 of 4')}</div>
        <h2 class="step-heading">${tx('Votre candidature.', 'Your application.')}</h2>
        <p class="step-sub" style="margin-bottom:1.5rem;">${tx('Aucun paiement en ligne requis. Votre dossier sera étudié par notre équipe.', 'No online payment required. Your application will be reviewed by our team.')}</p>
        <div class="form-grid">
          <div class="field">
            <label class="field-label">${tx('Prénom et nom du joueur', "Player's full name")} <span>*</span></label>
            <input class="field-input" type="text" id="inp-player-name" value="${STATE.playerName}" placeholder="${tx('Nom complet', 'Full name')}" oninput="STATE.playerName=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Date de naissance', 'Date of birth')} <span>*</span></label>
            <div class="date-field-wrap">
              <input class="field-input" type="text" id="inp-dob" data-date="playerDob" value="${STATE.playerDob}" placeholder="dd/mm/yyyy">
            </div>
          </div>
          <div class="field" id="guardian-field" style="${isUnder18(STATE.playerDob)?'':'display:none'}">
            <label class="field-label">${tx('Responsable légal', 'Guardian name')} <span>*</span></label>
            <input class="field-input" type="text" value="${STATE.guardianName}" placeholder="${tx('Nom complet', 'Full name')}" oninput="STATE.guardianName=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Email', 'Email')} <span>*</span></label>
            <input class="field-input" type="email" value="${STATE.contactEmail}" placeholder="email@example.com" oninput="STATE.contactEmail=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Téléphone', 'Phone')} <span>*</span></label>
            <input class="field-input" type="tel" data-phone value="${STATE.contactPhone}" placeholder="+33 6 00 00 00 00" oninput="STATE.contactPhone=this.value">
          </div>
        </div>
        <div class="divider"></div>
        <label class="checkbox-item">
          <input type="checkbox" id="chk-gdpr" required>
          <div class="checkbox-box"></div>
          <span class="checkbox-label">${tx('Je consens au traitement de mes données personnelles par Terra Victoire.', 'I consent to Terra Victoire processing my personal data.')} *</span>
        </label>
        <div class="divider"></div>
        <div class="application-box">
          <h3>${tx('Envoyer ma candidature', 'Submit my application')}</h3>
          <p>${tx('En envoyant ce formulaire, vous soumettez une demande d\'inscription. Cela ne constitue pas une confirmation d\'acceptation ni un engagement financier. Notre équipe prendra contact avec vous pour discuter du programme et des prochaines étapes.', 'By submitting this form, you are making an application request. This does not constitute acceptance or a financial commitment. Our team will contact you to discuss the programme and next steps.')}</p>
          <button class="btn-primary" onclick="submitApplication()">${tx('Envoyer ma candidature', 'Submit my application')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);

  const dobInp = document.getElementById('inp-dob');
  if (dobInp) {
    flatpickr(dobInp, getFpBase({ allowInput: true, maxDate: 'today',
      onChange() { const gf = document.getElementById('guardian-field'); if (gf) gf.style.display = isUnder18(dobInp.value) ? '' : 'none'; }
    }));
  }
}

function submitApplication() {
  sendWebhookApplication();
  render(`
    <div class="app-success">
      <div class="success-icon">
        <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
      </div>
      <div style="display:flex;align-items:center;gap:8px;justify-content:center;margin-bottom:.75rem;">
        <div style="width:40px;height:1px;background:var(--color-blue)"></div>
        <span style="font-size:.7rem;text-transform:uppercase;letter-spacing:.12em;color:var(--color-blue);font-weight:600;">${tx('CANDIDATURE REÇUE', 'APPLICATION RECEIVED')}</span>
        <div style="width:40px;height:1px;background:var(--color-blue)"></div>
      </div>
      <h2>${tx('Candidature envoyée.', 'Application submitted.')}</h2>
      <p>${tx('Nous avons bien reçu votre demande. Notre équipe vous contactera dans les prochains jours pour discuter du programme et des étapes suivantes.', 'We have received your request. Our team will contact you in the coming days to discuss the programme and next steps.')}</p>
      <p style="font-size:.8rem;color:var(--color-light);">${tx('La soumission de ce formulaire ne constitue pas une confirmation d\'inscription ni un engagement financier.', 'Submitting this form does not constitute confirmation of enrolment or a financial commitment.')}</p>
      <a href="${CONTACT_PHONE_HREF}" class="success-tom" style="display:inline-flex;margin-top:1rem;">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 9.81 19.79 19.79 0 01.5 1.18 2 2 0 012.49 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.91 7.09a16 16 0 006 6l.86-.86a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/></svg>
        ${tx('Contactez-nous', 'Contact us')}: ${CONTACT_PHONE}
      </a>
    </div>
  `);
}

// ════════════════════════════════════
// JOURNEY C — 2-DAY TRIAL
// ════════════════════════════════════

function showTrialStep() {
  STATE.renderFn = showTrialStep;
  const steps = [tx('Dates', 'Dates'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  render(`
    ${progressBar(steps, 0)}
    ${backBtn('showEntry()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 1 sur 3', 'Step 1 of 3')}</div>
        <h2 class="step-heading">${tx('Essai 2 jours.', '2-day trial.')}</h2>
        <p class="step-sub">${tx('€150 · Payé en ligne · 2 jours consécutifs', '€150 · Paid online · 2 consecutive days')}</p>
        <div class="info-block" style="margin-bottom:1rem;">
          <p style="font-size:.85rem;font-weight:400;margin-bottom:.5rem;">${tx('Cet essai de 2 jours concerne uniquement les programmes annuels (Haut Niveau ou Tennis & Études). Il ne s\'applique pas aux stages.', 'This 2-day trial only applies to the annual programs (High-Level or Tennis & Studies). It cannot be booked for the camps.')}</p>
          <p style="font-size:.85rem;font-weight:300;">${tx('Découvrez l\'académie avec 2 jours d\'entraînement complet. Si vous vous inscrivez ensuite à un programme annuel, les €150 seront remboursés ou déduits de votre inscription.', "Discover the academy with 2 full days of training. If you subsequently enrol in an annual program, the €150 will be refunded or deducted from your fees.")}</p>
        </div>
        <div class="section-title">${tx('Choisissez votre date de début', 'Choose your start date')}</div>
        <p style="font-size:.8rem;color:var(--color-light);margin-bottom:.5rem;">${tx('Sélectionnez le premier jour de votre essai. Le deuxième jour sera le lendemain.', 'Select the first day of your trial. The second day will be the following day.')}</p>
        <div class="date-field-wrap" style="max-width:300px;">
          <input id="trial-start" class="field-input" type="text" placeholder="${tx('Choisir une date', 'Pick a date')}">
        </div>
        <div class="section-title" style="margin-top:1.5rem">${tx('Transport aéroport / gare (optionnel)', 'Airport / station transfer (optional)')}</div>
        <label class="checkbox-item">
          <input type="checkbox" id="chk-transfer" ${STATE.transfer?'checked':''}>
          <div class="checkbox-box"></div>
          <span class="checkbox-label">${tx('Transfert aller-retour — €50', 'Return transfer — €50')}</span>
        </label>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToTrialStep2()">${tx('Continuer', 'Continue')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);
}

function goToTrialStep2() {
  STATE.renderFn = goToTrialStep2;
  const steps = [tx('Dates', 'Dates'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  render(`
    ${progressBar(steps, 1)}
    ${backBtn('showTrialStep()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 2 sur 3', 'Step 2 of 3')}</div>
        <h2 class="step-heading">${tx('Vos coordonnées.', 'Your details.')}</h2>
        <div class="form-grid">
          <div class="field">
            <label class="field-label">${tx('Prénom et nom', 'Full name')} <span>*</span></label>
            <input class="field-input" type="text" id="inp-player-name" value="${STATE.playerName}" placeholder="${tx('Nom complet', 'Full name')}" oninput="STATE.playerName=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Date de naissance', 'Date of birth')} <span>*</span></label>
            <div class="date-field-wrap">
              <input class="field-input" type="text" id="inp-dob" data-date="playerDob" value="${STATE.playerDob}" placeholder="dd/mm/yyyy">
            </div>
          </div>
          <div class="field" id="guardian-field" style="${isUnder18(STATE.playerDob)?'':'display:none'}">
            <label class="field-label">${tx('Responsable légal', 'Guardian')} <span>*</span></label>
            <input class="field-input" type="text" value="${STATE.guardianName}" placeholder="${tx('Nom complet', 'Full name')}" oninput="STATE.guardianName=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Email', 'Email')} <span>*</span></label>
            <input class="field-input" type="email" value="${STATE.contactEmail}" placeholder="email@example.com" oninput="STATE.contactEmail=this.value">
          </div>
          <div class="field">
            <label class="field-label">${tx('Téléphone', 'Phone')} <span>*</span></label>
            <input class="field-input" type="tel" data-phone value="${STATE.contactPhone}" placeholder="+33 6 00 00 00 00" oninput="STATE.contactPhone=this.value">
          </div>
        </div>
        <div class="divider"></div>
        <label class="checkbox-item">
          <input type="checkbox" id="chk-gdpr" required>
          <div class="checkbox-box"></div>
          <span class="checkbox-label">${tx('Je consens au traitement de mes données personnelles par Terra Victoire.', 'I consent to Terra Victoire processing my personal data.')} *</span>
        </label>
        <div class="btn-row">
          <button class="btn-primary" onclick="goToTrialPayment()">${tx('Continuer vers le paiement', 'Continue to payment')}</button>
        </div>
      </div>
      ${cartPanel()}
    </div>
  `);

  const dobInp = document.getElementById('inp-dob');
  if (dobInp) {
    flatpickr(dobInp, getFpBase({ allowInput: true, maxDate: 'today',
      onChange() { const gf = document.getElementById('guardian-field'); if (gf) gf.style.display = isUnder18(dobInp.value) ? '' : 'none'; }
    }));
  }
}

function goToTrialPayment() {
  STATE.renderFn = goToTrialPayment;
  const total = getCartTotal();
  const steps = [tx('Dates', 'Dates'), tx('Coordonnées', 'Details'), tx('Paiement', 'Payment')];
  render(`
    ${progressBar(steps, 2)}
    ${backBtn('goToTrialStep2()')}
    <div class="step-layout">
      <div class="step-content">
        <div class="step-eyebrow">${tx('Étape 3 sur 3', 'Step 3 of 3')}</div>
        <h2 class="step-heading">${tx('Paiement.', 'Payment.')}</h2>
        <div class="review-box">
          <div class="review-title">${tx('RÉCAPITULATIF', 'SUMMARY')}</div>
          <div class="review-items">
            <div class="review-item"><span class="review-item-label">${tx('Essai', 'Trial')}</span><span class="review-item-value">2 ${tx('jours', 'days')} — €150</span></div>
            ${STATE.campStartDate ? `<div class="review-item"><span class="review-item-label">${tx('Dates', 'Dates')}</span><span class="review-item-value">${STATE.campStartDate}</span></div>` : ''}
            ${STATE.transfer ? `<div class="review-item"><span class="review-item-label">${tx('Transport', 'Transfer')}</span><span class="review-item-value">€50</span></div>` : ''}
            <div class="review-divider"></div>
          </div>
          <div class="review-total"><span>${tx('Total', 'Total')}</span><span>€${total}</span></div>
        </div>
        <div class="btn-row">
          <button id="trial-pay-btn" class="btn-primary" onclick="sendWebhookAndCheckout('stripe_checkout', { payment_step: 'redirect_to_stripe' }, this)">${tx('Payer €'+total+' avec Stripe', 'Pay €'+total+' with Stripe')}</button>
        </div>
        <div id="checkout-error" style="display:none;margin-top:.75rem;padding:.75rem 1rem;background:#fef2f2;border:1px solid #fca5a5;border-radius:8px;color:#991b1b;font-size:.85rem;"></div>
        <p style="font-size:.75rem;color:var(--color-light);margin-top:.75rem;">${tx('Paiement sécurisé via Stripe.', 'Secure payment via Stripe.')}</p>
      </div>
      ${cartPanel()}
    </div>
  `);
}

// showTrialSuccess removed — Stripe redirect is handled by Make (sendWebhookAndCheckout)

// ════════════════════════════════════
// URL PARAM PRE-SELECTION
// (bypass entry for direct links)
// ════════════════════════════════════
function handleUrlParams() {
  const params = new URLSearchParams(window.location.search);

  // ── Stripe success redirect ──────────────────────────────────
  // Make encodes booking data as query params in the Stripe success_url
  // e.g. ?booking=success&journey=camps&camp_id=elite-20&paid=850&...
  const booking = params.get('booking');
  if (booking === 'success') {
    showSuccessFromUrl(params);
    return;
  }

  const type = params.get('type');
  const offer = params.get('offer');
  if (type === 'stage' || type === 'camps') {
    if (offer) {
      const mapOffer = { 'elite-20': 'elite-20', 'elite-30': 'elite-30', 'humanfab': 'humanfab', 'summer-tour': 'summer-tour' };
      if (mapOffer[offer]) { STATE.campId = mapOffer[offer]; }
    }
    startJourney('camps');
  } else if (type === 'programme' || type === 'annual') {
    if (offer) { const mapP = { 'high-level': 'high-level', 'tennis-studies': 'tennis-studies' }; if (mapP[offer]) STATE.annualId = mapP[offer]; }
    startJourney('annual');
  } else if (type === 'trial') {
    startJourney('trial');
  } else {
    showEntry();
  }
}

// ── Success screen reading from URL params (STATE is gone after Stripe redirect) ──
function showSuccessFromUrl(params) {
  const journey = params.get('journey') || 'camps';
  const campId = params.get('camp_id');
  const paid = parseInt(params.get('paid') || '0', 10);
  const remaining = parseInt(params.get('remaining') || '0', 10);
  const playerName = decodeURIComponent(params.get('player') || '');
  const startDate = decodeURIComponent(params.get('start') || '');
  const payMode = params.get('payment_mode') || 'full';

  if (journey === 'camps' && campId && CAMPS[campId]) {
    // restore minimal STATE so lang works
    STATE.journey = 'camps';
    STATE.campId = campId;
    STATE.paymentMode = payMode;
    const c = CAMPS[campId];
    render(`
      <div class="success-wrap">
        <div class="success-icon">
          <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <div>
          <div style="display:flex;align-items:center;gap:8px;justify-content:center;margin-bottom:.75rem;">
            <div style="width:40px;height:1px;background:var(--color-blue)"></div>
            <span style="font-size:.7rem;text-transform:uppercase;letter-spacing:.12em;color:var(--color-blue);font-weight:600;">${tx('RÉSERVATION CONFIRMÉE', 'BOOKING CONFIRMED')}</span>
            <div style="width:40px;height:1px;background:var(--color-blue)"></div>
          </div>
        </div>
        <h2>${tx('Bienvenue à Terra Victoire.', 'Welcome to Terra Victoire.')}</h2>
        <p>${tx('Votre réservation a été reçue et le paiement confirmé. Vous recevrez un email de confirmation dans les prochaines minutes.', 'Your booking has been received and payment confirmed. You will receive a confirmation email shortly.')}</p>
        <div class="success-detail">
          <div class="success-detail-row">
            <span class="success-detail-label">${tx('Stage', 'Camp')}</span>
            <span class="success-detail-value">${c[STATE.lang].name}</span>
          </div>
          ${playerName ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Joueur', 'Player')}</span><span class="success-detail-value">${playerName}</span></div>` : ''}
          ${startDate ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Date', 'Date')}</span><span class="success-detail-value">${startDate}</span></div>` : ''}
          ${paid > 0 ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Montant payé', 'Amount paid')}</span><span class="success-detail-value">€${paid.toLocaleString()}</span></div>` : ''}
          ${remaining > 0 ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Solde restant', 'Remaining balance')}</span><span class="success-detail-value">€${remaining.toLocaleString()} ${tx('(dû le premier jour)', '(due on first day)')}</span></div>` : ''}
        </div>
        <p style="font-size:.8rem;color:var(--color-light);margin-bottom:.5rem;">${tx('Un questionnaire post-inscription vous sera envoyé par email pour finaliser votre profil.', 'A post-booking questionnaire will be sent by email to finalise your profile.')}</p>
        <div>
          <a href="${CONTACT_PHONE_HREF}" class="success-tom">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 9.81 19.79 19.79 0 01.5 1.18 2 2 0 012.49 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.91 7.09a16 16 0 006 6l.86-.86a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/></svg>
            ${tx('Contactez-nous', 'Contact us')}: ${CONTACT_PHONE}
          </a>
        </div>
      </div>
    `);
  } else if (journey === 'trial') {
    STATE.journey = 'trial';
    render(`
      <div class="success-wrap">
        <div class="success-icon">
          <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <div>
          <div style="display:flex;align-items:center;gap:8px;justify-content:center;margin-bottom:.75rem;">
            <div style="width:40px;height:1px;background:var(--color-blue)"></div>
            <span style="font-size:.7rem;text-transform:uppercase;letter-spacing:.12em;color:var(--color-blue);font-weight:600;">${tx('RÉSERVATION CONFIRMÉE', 'BOOKING CONFIRMED')}</span>
            <div style="width:40px;height:1px;background:var(--color-blue)"></div>
          </div>
        </div>
        <h2>${tx('Essai réservé.', 'Trial booked.')}</h2>
        <p>${tx('Votre essai de 2 jours a été réservé et le paiement confirmé. Vous recevrez un email de confirmation dans les prochaines minutes.', 'Your 2-day trial has been booked and payment confirmed. You will receive a confirmation email shortly.')}</p>
        <div class="success-detail">
          ${playerName ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Joueur', 'Player')}</span><span class="success-detail-value">${playerName}</span></div>` : ''}
          ${startDate ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Dates', 'Dates')}</span><span class="success-detail-value">${startDate}</span></div>` : ''}
          ${paid > 0 ? `<div class="success-detail-row"><span class="success-detail-label">${tx('Montant payé', 'Amount paid')}</span><span class="success-detail-value">€${paid.toLocaleString()}</span></div>` : ''}
        </div>
        <p style="font-size:.8rem;color:var(--color-light);margin-bottom:.5rem;">${tx("Si vous souhaitez rejoindre un programme annuel, les €150 seront remboursés ou déduits.", 'If you join an annual program, the €150 will be refunded or deducted.')}</p>
        <div>
          <a href="${CONTACT_PHONE_HREF}" class="success-tom">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 9.81 19.79 19.79 0 01.5 1.18 2 2 0 012.49 0h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.91 7.09a16 16 0 006 6l.86-.86a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/></svg>
            ${tx('Contactez-nous', 'Contact us')}: ${CONTACT_PHONE}
          </a>
        </div>
      </div>
    `);
  } else {
    // unknown / fallback
    showEntry();
  }
}

// ─── Boot ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  handleUrlParams();

  // ── Dynamic iframe height ──────────────────────────────────────
  // Sends the document height to the parent Webflow page via postMessage
  // so the iframe can resize automatically instead of using a fixed height.
  // Debounced so rapid cart updates don't cause repeated iframe resizes/jerks.
  let _lastH = 0, _resizeTimer = null;
  function notifyHeight() {
    clearTimeout(_resizeTimer);
    _resizeTimer = setTimeout(() => {
      const h = document.documentElement.scrollHeight;
      if (h !== _lastH) { _lastH = h; window.parent.postMessage({ type: 'tv-resize', height: h }, '*'); }
    }, 80);
  }
  // Fire on load, then watch for DOM changes (step transitions)
  notifyHeight();
  const ro = new ResizeObserver(notifyHeight);
  ro.observe(document.body);
});
