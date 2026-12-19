/**
 * Sign in, create account, first-time setup and sign out.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { authLogin, authLogout, authMe, authRegister, authSetup, authSetupStatus } from '../api.js';
import { applyNavGating } from './admin.js';
import { refreshApps } from './apps.js';
import { aiDraft, aiEls, els, inboxState, setView, showAppConfirm, state, toast, views } from './core.js';
import { closeAiDraft, refreshInbox, renderInboxList, renderNotifyPanel, renderPendingAttachments, startThreadPolling, stopInboxPolling } from './inbox.js';
import { teardownChannels } from './channels.js';

/* ==========================================================================
   AUTH — local login (scrypt accounts + signed httpOnly session cookie)
   ========================================================================== */
export const authState = { user: null, mode: 'login', setupOpen: false };

/** Server-side codes from src/auth/google.js, mirrored for the UI. */
export const GOOGLE_SIGNIN_ERRORS = {
  not_configured: 'Google sign-in is not configured yet — add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the server.',
  bad_state: 'That sign-in attempt expired. Please try again.',
  denied: 'Google sign-in was cancelled.',
  no_code: 'Google did not return a sign-in code. Please try again.',
  no_email: 'That Google account has no email address we can use.',
  exchange_failed: 'Google rejected the sign-in. Please try again.',
  failed: 'Could not sign you in with Google. Please try again.',
};

export const authEls = {
  screen: document.getElementById('authScreen'),
  form: document.getElementById('authForm'),
  tabLogin: document.getElementById('authTabLogin'),
  tabRegister: document.getElementById('authTabRegister'),
  heading: document.getElementById('authTitle'),
  subtitle: document.getElementById('authSubtitle'),
  nameField: document.getElementById('authNameField'),
  name: document.getElementById('authName'),
  email: document.getElementById('authEmail'),
  password: document.getElementById('authPassword'),
  pwToggle: document.getElementById('authPwToggle'),
  codeField: document.getElementById('authCodeField'),
  code: document.getElementById('authCode'),
  codeHint: document.getElementById('authCodeHint'),
  error: document.getElementById('authError'),
  submit: document.getElementById('authSubmit'),
  switchText: document.getElementById('authSwitchText'),
  switchBtn: document.getElementById('authSwitch'),
  setupRow: document.getElementById('authSetupRow'),
  setupText: document.getElementById('authSetupText'),
  setupBtn: document.getElementById('authSetupBtn'),
  google: document.getElementById('authGoogle'),
  avatar: document.getElementById('btnUserMenu'),
  menu: document.getElementById('userMenu'),
  menuAvatar: document.getElementById('userMenuAvatar'),
  menuName: document.getElementById('userName'),
  menuEmail: document.getElementById('userEmail'),
  logout: document.getElementById('btnLogout'),
};

export function authSubmitLabel() {
  if (authState.mode === 'setup') return 'Create founder account';
  return authState.mode === 'register' ? 'Create account' : 'Sign in';
}

/** Copy for the three form shapes — one place so they never drift apart. */
export const AUTH_COPY = {
  login: {
    heading: 'Sign in',
    subtitle: 'Sign in to open your workspace and inbox.',
    switchText: 'Don’t have an account?',
    switchBtn: 'Create one',
  },
  register: {
    heading: 'Create your account',
    subtitle: 'It takes a minute — then your workspace is ready.',
    switchText: 'Already have an account?',
    switchBtn: 'Sign in',
  },
  setup: {
    heading: 'Set up first admin',
    subtitle: 'This workspace has no administrator yet. Create the founder account.',
    switchText: 'Already have an account?',
    switchBtn: 'Sign in',
  },
};

export function showAuthError(msg) {
  if (!authEls.error) return;
  authEls.error.textContent = msg || '';
  authEls.error.hidden = !msg;
  // Mark the fields invalid so assistive tech announces the problem too.
  const invalid = !!msg;
  for (const el of [authEls.email, authEls.password, authEls.name, authEls.code]) {
    if (el) el.setAttribute('aria-invalid', String(invalid));
  }
}

export function setAuthMode(mode) {
  authState.mode = mode === 'register' || mode === 'setup' ? mode : 'login';
  const isReg = authState.mode === 'register';
  const isSetup = authState.mode === 'setup';
  const wantsName = isReg || isSetup;

  authEls.tabLogin?.classList.toggle('active', !isReg && !isSetup);
  authEls.tabRegister?.classList.toggle('active', isReg);
  authEls.tabLogin?.setAttribute('aria-selected', String(!isReg && !isSetup));
  authEls.tabRegister?.setAttribute('aria-selected', String(isReg));

  if (authEls.nameField) authEls.nameField.hidden = !wantsName;
  if (authEls.codeField) authEls.codeField.hidden = !isSetup;
  if (authEls.password) {
    authEls.password.autocomplete = wantsName ? 'new-password' : 'current-password';
    authEls.password.placeholder = wantsName ? 'At least 6 characters' : '••••••••';
  }
  if (authEls.submit) authEls.submit.textContent = authSubmitLabel();

  // Headline + the "already have an account?" link follow the active mode.
  const copy = AUTH_COPY[authState.mode];
  if (authEls.heading) authEls.heading.textContent = copy.heading;
  if (authEls.subtitle) authEls.subtitle.textContent = copy.subtitle;
  if (authEls.switchText) authEls.switchText.textContent = copy.switchText;
  if (authEls.switchBtn) authEls.switchBtn.textContent = copy.switchBtn;

  // The setup offer only belongs on the plain sign-in form — never while the
  // setup form itself is open, and never on Create account.
  if (authEls.setupRow) authEls.setupRow.hidden = authState.mode !== 'login' || !authState.setupOpen;

  resetPasswordVisibility();
  showAuthError('');
}

/** Put the password back to hidden when the form changes shape. */
export function resetPasswordVisibility() {
  const input = authEls.password;
  const btn = authEls.pwToggle;
  if (input) input.type = 'password';
  if (btn) {
    btn.classList.remove('on');
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', 'Show password');
    btn.title = 'Show password';
  }
}

export function showAuthScreen(show) {
  if (authEls.screen) authEls.screen.hidden = !show;
  // Hides the floating voice assistant + Foppy while signed out.
  document.body.classList.toggle('is-unauthenticated', !!show);
  if (show) {
    // Always land on a clean Sign in form (a logout must not come back to a
    // still-open Create account tab, and a stale password is never kept).
    setAuthMode('login');
    authEls.form?.reset();
    closeUserMenu();
    // Re-check the first-admin window every time this screen appears — it can
    // only ever close, so the offer may disappear but never reappear wrongly.
    refreshSetupOffer().catch(() => {});
    setTimeout(() => authEls.email?.focus(), 60);
  }
}

export function applyAuthUser(user) {
  authState.user = user || null;
  inboxState.meId = user ? 'usr-' + user.id : null;
  const initial = user
    ? (String(user.name || user.email || '?').trim().charAt(0).toUpperCase() || '?')
    : '?';
  if (authEls.avatar) authEls.avatar.textContent = initial;
  if (authEls.menuAvatar) authEls.menuAvatar.textContent = initial;
  if (authEls.menuName) authEls.menuName.textContent = user ? user.name : 'Not signed in';
  if (authEls.menuEmail) authEls.menuEmail.textContent = user ? user.email : '';
  applyNavGating();
  if (user) {
    startThreadPolling(); // the bell follows the signed-in account
  } else {
    stopInboxPolling();
    inboxState.pending = [];
    inboxState.notifications = [];
    renderPendingAttachments();
    renderNotifyPanel();
    teardownChannels();
  }
}

export function closeUserMenu() {
  if (authEls.menu) authEls.menu.hidden = true;
}

export function toggleUserMenu() {
  if (!authEls.menu || !authEls.avatar) return;
  if (!authEls.menu.hidden) { closeUserMenu(); return; }
  const rect = authEls.avatar.getBoundingClientRect();
  authEls.menu.hidden = false;
  const width = authEls.menu.offsetWidth;
  authEls.menu.style.top = `${Math.round(rect.bottom + 8)}px`;
  authEls.menu.style.left = `${Math.max(8, Math.round(rect.right - width))}px`;
}

/** Consume ?auth=google / ?auth_error=… left behind by the OAuth redirect,
 *  then strip them so a refresh never replays the message. */
export function consumeAuthRedirect() {
  const params = new URLSearchParams(window.location.search);
  const ok = params.get('auth');
  const err = params.get('auth_error');
  if (!ok && !err) return;

  params.delete('auth');
  params.delete('auth_error');
  const qs = params.toString();
  window.history.replaceState(
    {},
    '',
    window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
  );

  if (err) showAuthError(GOOGLE_SIGNIN_ERRORS[err] || GOOGLE_SIGNIN_ERRORS.failed);
  else if (ok === 'google') toast('Signed in with Google', 'info');
}

export async function initAuth() {
  setAuthMode('login');
  try {
    const data = await authMe();
    applyAuthUser(data.user || null);
    // showAuthScreen(true) also re-checks the first-admin window.
    showAuthScreen(!data.user);
    if (data.user && state.activeView === 'inbox') refreshInbox();
  } catch {
    applyAuthUser(null);
    showAuthScreen(true);
  }
  // After showAuthScreen() so a fresh Sign-in form is on screen first.
  consumeAuthRedirect();
  consumeAppRedirect();
  consumeReportMailRedirect();
}

/** Consume ?reportmail=<status>: back from connecting the Gmail account of the daily sales email. */
export function consumeReportMailRedirect() {
  const params = new URLSearchParams(window.location.search);
  const status = params.get('reportmail');
  if (status === null) return;
  params.delete('reportmail');
  const qs = params.toString();
  window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
  if (!authState.user) return;
  const said = {
    connected: ['Gmail connected', 'success'],
    denied: ['Connecting Gmail was cancelled', 'info'],
    noscope: ['Google did not get permission to send email. Connect again and tick that box.', 'error'],
    not_admin: ['Only an admin can connect this Gmail account', 'error'],
  }[status] || ["Couldn't finish connecting Gmail. Please try again.", 'error'];
  toast(...said);
  if (!['admin', 'founder'].includes(authState.user.role)) return;
  document.getElementById('navHealth')?.click();
  views.salesHealthView.openSettings();
}

/** Consume ?app=<id>&status=… left by an app-connection OAuth redirect. */
export function consumeAppRedirect() {
  const params = new URLSearchParams(window.location.search);
  const appId = params.get('app');
  const status = params.get('status');
  if (!status || appId === null) return;
  params.delete('app');
  params.delete('status');
  params.delete('reason');
  const qs = params.toString();
  window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);

  const name = appId ? appId.replace(/-/g, ' ') : 'App';
  if (status === 'connected') toast(`${name} connected`, 'success');
  else if (status === 'denied') toast(`${name} connection was cancelled`, 'info');
  else toast(`Couldn't finish connecting ${name}. Please try again.`, 'error');
  setView('apps');
  refreshApps();
}

/**
 * Ask the server whether the first-admin window is still open, and render
 * (or remove) the "Set up first admin" offer to match. The endpoint answers
 * `needed: false` forever once an admin exists, so this can only ever hide
 * the offer — never resurrect it.
 */
export async function refreshSetupOffer() {
  let state = null;
  try {
    state = await authSetupStatus();
  } catch {
    state = null; // unreachable/offline → treat as closed, never offer it
  }
  authState.setupOpen = !!(state && state.needed);
  if (authState.mode === 'login' && authEls.setupRow) {
    authEls.setupRow.hidden = !authState.setupOpen;
  }
  if (authEls.setupText) {
    authEls.setupText.textContent = 'No administrator yet?';
  }
  if (authEls.codeHint) {
    authEls.codeHint.textContent = state && state.codeSource === 'env'
      ? 'Use the SETUP_CODE configured for this server.'
      : 'Find the code in the server log (look for "first-admin code").';
  }
  return authState.setupOpen;
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startAuth() {
  authEls.tabLogin?.addEventListener('click', () => setAuthMode('login'));
  authEls.tabRegister?.addEventListener('click', () => setAuthMode('register'));

  /* The link under the form is the same switch as the tabs, worded for the
     mode you are NOT in — so "already have an account?" is one click away.
     From the setup form it always returns to Sign in. */
  authEls.switchBtn?.addEventListener('click', () => {
    const next = authState.mode === 'login' ? 'register' : 'login';
    setAuthMode(next);
    (next === 'register' ? authEls.name : authEls.email)?.focus();
  });

  /* First-admin offer → the setup form. Rendered only while the server says
     zero admins exist; see refreshSetupOffer(). */
  authEls.setupBtn?.addEventListener('click', () => {
    setAuthMode('setup');
    authEls.code?.focus();
  });

  /* Password view / hide — the button keeps focus so it can be toggled back. */
  authEls.pwToggle?.addEventListener('click', () => {
    const input = authEls.password;
    const btn = authEls.pwToggle;
    if (!input || !btn) return;
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    const label = showing ? 'Show password' : 'Hide password';
    btn.classList.toggle('on', !showing);
    btn.setAttribute('aria-pressed', String(!showing));
    btn.setAttribute('aria-label', label);
    btn.title = label;
  });

  /* Google sign-in — a full-page redirect handled by /api/auth/google. */
  authEls.google?.addEventListener('click', () => {
    if (!authEls.google || authEls.google.disabled) return;
    authEls.google.disabled = true;
    authEls.google.setAttribute('aria-busy', 'true');
    window.location.assign('/api/auth/google');
  });

  authEls.form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const isSetup = authState.mode === 'setup';
    const isReg = authState.mode === 'register';
    const wantsName = isReg || isSetup;
    const payload = {
      name: (authEls.name?.value || '').trim(),
      email: (authEls.email?.value || '').trim(),
      password: authEls.password?.value || '',
      code: (authEls.code?.value || '').trim(),
    };
    if (!payload.email || !payload.password) {
      showAuthError('Enter your email and password.');
      return;
    }
    if (wantsName && !payload.name) {
      showAuthError('Enter your name.');
      return;
    }
    if (isSetup && !payload.code) {
      showAuthError('Enter the setup code from the server log.');
      authEls.code?.focus();
      return;
    }

    showAuthError('');
    if (authEls.submit) {
      authEls.submit.disabled = true;
      authEls.submit.textContent = isSetup ? 'Setting up…' : isReg ? 'Creating…' : 'Signing in…';
    }

    try {
      const data = isSetup
        ? await authSetup(payload)
        : isReg ? await authRegister(payload) : await authLogin(payload);
      // The window is closed for good — never offer it again this session.
      authState.setupOpen = false;
      applyAuthUser(data.user);
      showAuthScreen(false);
      authEls.form?.reset();
      toast(isSetup ? 'Workspace ready — you are the founder' : `Welcome, ${data.user.name}`, 'info');
      if (state.activeView === 'inbox') refreshInbox();
    } catch (err) {
      // Someone else completed setup first → the window is shut for good.
      // Switch mode BEFORE showing the error: setAuthMode() clears the error
      // slot, so doing it the other way round swallowed the reason entirely.
      if (isSetup && err?.code === 'setup_complete') {
        authState.setupOpen = false;
        setAuthMode('login');
      }
      showAuthError(err?.message || 'Could not sign in.');
    } finally {
      if (authEls.submit) {
        authEls.submit.disabled = false;
        authEls.submit.textContent = authSubmitLabel();
      }
    }
  });

  authEls.avatar?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleUserMenu();
  });

  document.addEventListener('click', (e) => {
    if (!authEls.menu || authEls.menu.hidden) return;
    if (authEls.menu.contains(e.target) || authEls.avatar?.contains(e.target)) return;
    closeUserMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (authEls.menu && !authEls.menu.hidden) { closeUserMenu(); return; }
    if (aiDraft.instruction && aiEls.panel && !aiEls.panel.hidden) closeAiDraft();
  });

  authEls.logout?.addEventListener('click', async () => {
    closeUserMenu();

    // Confirm first — a stray click on the menu must not end the session.
    // Reuses the shared utility dialog (Escape / backdrop / × all cancel).
    const confirmed = await showAppConfirm({
      title: 'Log out?',
      detail: 'You will need to sign in again to open your workspace. Your conversations and settings stay saved on this device.',
      okLabel: 'Log out',
      cancelLabel: 'Stay signed in',
    });
    if (!confirmed) return;

    try { await authLogout(); } catch { /* cookie cleared best effort */ }

    // Reset inbox to a signed-out state so no account data lingers on screen.
    inboxState.messages = {};
    inboxState.threads = {};
    inboxState.users = [];
    inboxState.selectedUserId = null;
    inboxState.meId = null;
    teardownChannels(); // drop WS + channel cache with it
    aiDraft.peer = null;
    closeAiDraft();
    if (els.inboxDetail) els.inboxDetail.hidden = true;
    if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = '';
    if (els.inboxMessages) els.inboxMessages.innerHTML = '';
    renderInboxList();

    applyAuthUser(null);
    showAuthScreen(true);
    toast('Signed out', 'info');
  });

  initAuth();
}
