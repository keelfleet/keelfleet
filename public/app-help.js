// The welcome, the guided tour, and the browser's notifications.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- onboarding: welcome, sample project, guided tour (content in /onboarding.js) ----------
const OB = window.KeelfleetOnboarding;
let wlStep = 0;
const markOnboarded = (v) => store.set(OB.STORAGE_KEY, v);
function openWelcome(at = 0) { wlStep = at; $('#wl-err').textContent = ''; renderWelcome(); if (!$('#dlg-welcome').open) $('#dlg-welcome').showModal(); $('#wl-next').hidden ? $('#wl-sample').focus() : $('#wl-next').focus(); }
function renderWelcome() {
  const n = OB.CONCEPTS.length; const last = wlStep >= n; const c = OB.CONCEPTS[Math.min(wlStep, n - 1)];
  $('#wl-step').textContent = `${wlStep + 1} of ${n + 1}`;
  $('#wl-title').textContent = last ? 'Where would you like to start?' : c.title;
  $('#wl-text').textContent = last ? 'Try Keelfleet on a ready-made sample, or set up your own project. You can take the tour any time from the ? button.' : c.text;
  $('#wl-start').hidden = !last; $('#wl-next').hidden = last; $('#wl-back').disabled = wlStep === 0;
  $('#wl-dots').replaceChildren(...Array.from({ length: n + 1 }, (_, i) => el('span', { class: i === wlStep ? 'on' : '' })));
}
$('#wl-next').onclick = () => { wlStep++; renderWelcome(); if (wlStep >= OB.CONCEPTS.length) $('#wl-sample').focus(); };
$('#wl-back').onclick = () => { wlStep = Math.max(0, wlStep - 1); renderWelcome(); };
$('#wl-close').onclick = () => $('#dlg-welcome').close();
$('#dlg-welcome').addEventListener('close', () => { if (!store.get(OB.STORAGE_KEY)) markOnboarded('done'); });
function loadSample(btn) {
  if (btn) btn.disabled = true;
  return api('POST', '/api/projects/sample').then((p) => {
    markOnboarded('done'); $('#dlg-welcome').close(); adoptProject(p); if (view !== 'simple') setView('simple');
    setTimeout(startTourUI, 700);
  }).catch((e) => { $('#wl-err').textContent = e.message; if (!$('#dlg-welcome').open) oops(e); }).finally(() => { if (btn) btn.disabled = false; });
}
$('#wl-sample').onclick = (e) => loadSample(e.currentTarget);
$('#btn-sample-2').onclick = (e) => loadSample(e.currentTarget);
$('#wl-new').onclick = () => { markOnboarded('done'); $('#dlg-welcome').close(); openProjectDlg('new'); };
$('#wl-open').onclick = () => { markOnboarded('done'); $('#dlg-welcome').close(); openProjectDlg('open'); };
// Skip: no tour, straight to a blank project ("My project", or "My project 2"… if taken).
$('#wl-skip').onclick = async () => {
  markOnboarded('skipped');
  for (let i = 1; i <= 20; i++) {
    try { await createProject({ create: true, name: i === 1 ? 'My project' : `My project ${i}` }); $('#dlg-welcome').close(); return; }
    catch (e) { if (!/already exists|already a project/.test(e.message)) { $('#wl-err').textContent = e.message; return; } }
  }
};
$('#btn-help').onclick = () => openWelcome(0);

let tour = null;
function startTourUI() {
  if (!proj()) { openWelcome(OB.CONCEPTS.length); return; }
  if ($('#dlg-welcome').open) $('#dlg-welcome').close();
  if (view !== 'simple') setView('simple');
  tour = OB.startTour((st) => { const n = document.querySelector(st.target); return !!(n && !n.closest('[hidden]') && n.getClientRects().length); });
  showTourStep();
}
function showTourStep() {
  const st = tour && OB.current(tour);
  if (!st) { endTour(); return; }
  if (st.view && view !== st.view) setView(st.view);
  const n = document.querySelector(st.target); if (!n) { tour = OB.next(tour); showTourStep(); return; }
  n.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  $('#tour-step').textContent = OB.progress(tour); $('#tour-title').textContent = st.title; $('#tour-text').textContent = st.text;
  const lastStep = tour.i === tour.steps.length - 1;
  $('#tour-next').textContent = lastStep ? 'Finish' : 'Next'; $('#tour-back').disabled = tour.i === 0;
  $('#tour').hidden = false; placeTour(n); $('#tour-card').focus({ preventScroll: true });
}
function placeTour(n) {
  const r = n.getBoundingClientRect(); const pad = 6; const spot = $('#tour-spot').style;
  spot.top = `${r.top - pad}px`; spot.left = `${r.left - pad}px`; spot.width = `${r.width + pad * 2}px`; spot.height = `${Math.min(r.height, innerHeight - 20) + pad * 2}px`;
  const card = $('#tour-card'); const cw = card.offsetWidth || 340; const ch = card.offsetHeight || 180;
  const below = r.bottom + 14 + ch < innerHeight; const right = r.right + 14 + cw < innerWidth;
  let top = below ? r.bottom + 14 : Math.max(10, r.top - ch - 14); let left = Math.min(Math.max(10, r.left), innerWidth - cw - 10);
  if (!below && r.top - ch - 14 < 10 && right) { top = Math.max(10, Math.min(r.top, innerHeight - ch - 10)); left = r.right + 14; } // tall targets: beside them
  card.style.top = `${top}px`; card.style.left = `${left}px`;
}
function endTour() { tour = null; $('#tour').hidden = true; markOnboarded('done'); }
$('#tour-next').onclick = () => { tour = OB.next(tour); showTourStep(); };
$('#tour-back').onclick = () => { tour = OB.back(tour); showTourStep(); };
$('#tour-skip').onclick = () => { tour = OB.stop(tour); endTour(); };
document.addEventListener('keydown', (e) => { if (tour && e.key === 'Escape') { e.preventDefault(); endTour(); } }, true);
window.addEventListener('resize', () => { const st = tour && OB.current(tour); if (st) { const n = document.querySelector(st.target); if (n) placeTour(n); } });

// ---------- browser notifications when something needs you (lib/notify.js) ----------
// Off until you turn it on (the browser asks for permission then). Only while this tab isn't in front: when it
// is, "Needs you" and the Inbox already show it. Items already there when the page opens never notify.
const NT = window.KeelfleetNotify;
let notifySeen = null;
const canNotify = () => 'Notification' in window;
function renderNotifyButton() {
  const on = notifyOn(); const b = $('#btn-notify');
  b.hidden = !canNotify();
  b.setAttribute('aria-checked', String(on));
  setText(b.querySelector('.mi-label'), on ? 'Desktop notifications: on' : 'Desktop notifications: off');
  b.title = on ? 'Turn desktop notifications off' : 'Notify me on the desktop when something needs me';
  b.classList.toggle('on', on);
}
