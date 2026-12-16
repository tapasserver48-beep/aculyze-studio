/**
 * The frame around every page: grouped menu with search, the phone bar, and the
 * Zara and voice buttons in the top bar. Page permissions stay where they were
 * (applyNavGating in aculyze-studio.js); this file only follows them.
 */
const KEY = 'aculyze.menu-groups:v1';
const $ = (id) => document.getElementById(id);
const compact = window.matchMedia('(max-width: 1024px)');

const groups = [...document.querySelectorAll('.nav-group')];
const items = [...document.querySelectorAll('#sidebar .sidebar-item, #sidebar .agent-item')];
const barItems = [...document.querySelectorAll('#phoneBar [data-nav]')];
const search = $('navSearch');

let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* private mode or old value */ }

function setGroup(group, open) {
  group.classList.toggle('is-open', open);
  group.querySelector('.nav-group-head').setAttribute('aria-expanded', String(open));
}
const isOpen = (group) => (group.dataset.group in saved ? saved[group.dataset.group] === true : group.dataset.open !== 'false');

/** Show what may be seen, open what should be open, and apply the search. */
export function refreshMenu() {
  const text = (search?.value || '').trim().toLowerCase();
  let found = 0;
  items.forEach((item) => {
    const hit = !text || item.textContent.toLowerCase().includes(text) && (!item.querySelector('.label, .agent-name') || item.querySelector('.label, .agent-name').textContent.toLowerCase().includes(text));
    item.classList.toggle('is-filtered', !hit);
    if (hit && !item.hidden) found += 1;
  });
  groups.forEach((group) => {
    const mine = items.filter((i) => group.contains(i) && !i.hidden);
    group.hidden = !mine.some((i) => !i.classList.contains('is-filtered'));
    // The page you are on is always visible in the menu.
    setGroup(group, !!text || isOpen(group) || mine.some((i) => i.classList.contains('active')));
  });
  const here = !text && items.find((i) => i.classList.contains('active'));
  const box = here && here.closest('.sidebar-scroll');
  if (box) { // keep it in sight, not half under the buttons below
    const a = here.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (a.bottom > b.bottom - 8) box.scrollTop += a.bottom - b.bottom + 8;
    else if (a.top < b.top) box.scrollTop -= b.top - a.top + 8;
  }
  if ($('navNone')) $('navNone').hidden = !text || found > 0;
  barItems.forEach((b) => {
    const target = $(b.dataset.nav);
    b.hidden = !target || target.hidden;
    const on = !!target && target.classList.contains('active');
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

groups.forEach((group) => {
  group.querySelector('.nav-group-head').addEventListener('click', () => {
    const open = !group.classList.contains('is-open');
    saved[group.dataset.group] = open;
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* works for this visit */ }
    setGroup(group, open);
  });
});

/* ---------- search ---------- */
const clearSearch = () => { if (search && search.value) { search.value = ''; refreshMenu(); } };
search?.addEventListener('input', refreshMenu);
search?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const first = items.find((i) => !i.hidden && !i.classList.contains('is-filtered'));
    if (search.value.trim() && first) { e.preventDefault(); first.click(); }
  } else if (e.key === 'Escape' && search.value) {
    e.stopPropagation(); // first Escape clears, the next one closes the menu
    clearSearch();
  }
});
items.forEach((i) => i.addEventListener('click', clearSearch));

/* ---------- phone bar ---------- */
barItems.forEach((b) => b.addEventListener('click', () => $(b.dataset.nav)?.click()));
$('phoneMenu')?.addEventListener('click', () => $('sidebarOpen')?.click());

// The menu is a drawer on small screens: focus goes in, and comes back out.
let opener = null;
new MutationObserver(() => {
  const open = document.body.classList.contains('sidebar-open');
  $('phoneMenu')?.setAttribute('aria-expanded', String(open));
  $('sidebarOpen')?.setAttribute('aria-expanded', String(open));
  if (open && !opener) {
    opener = document.activeElement;
    setTimeout(() => $('sidebarCollapse')?.focus({ preventScroll: true }), 60); // once it is visible
  } else if (!open && opener) {
    if ($('sidebar').contains(document.activeElement) || document.activeElement === document.body) opener.focus?.({ preventScroll: true });
    opener = null;
    clearSearch();
  }
}).observe(document.body, { attributes: true, attributeFilter: ['class'] });

/* ---------- Zara and voice ---------- */
const panel = $('copilot');
const zaraBtn = $('topZara');
const panelOpen = () => !!panel && !panel.classList.contains('collapsed');
function followPanel() {
  zaraBtn?.setAttribute('aria-expanded', String(panelOpen()));
  zaraBtn?.classList.toggle('is-on', panelOpen());
  document.body.classList.toggle('panel-over', panelOpen() && compact.matches);
}
zaraBtn?.addEventListener('click', () => $(panelOpen() ? 'copilotCollapse' : 'copilotExpand')?.click());
if (panel) new MutationObserver(followPanel).observe(panel, { attributes: true, attributeFilter: ['class'] });
compact.addEventListener('change', followPanel);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !panelOpen() || !compact.matches || document.body.classList.contains('sidebar-open')) return;
  $('copilotCollapse')?.click();
  zaraBtn?.focus();
});
$('topVoice')?.addEventListener('click', () => document.dispatchEvent(new CustomEvent('voice:open')));

followPanel();
refreshMenu();
