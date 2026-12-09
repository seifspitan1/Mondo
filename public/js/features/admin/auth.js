import { icons } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/dom.js';
import { adminLogin as defaultAdminLogin, adminLogout as defaultAdminLogout } from '../../shared/api.js';

/**
 * Generates HTML for the Admin Login screen.
 * @param {string} errorMsg
 * @returns {string}
 */
export function generateLoginHtml(errorMsg = '') {
  return `
    <div class="admin-auth-stage">
      <div class="admin-auth-card">
        <div class="admin-auth-brand">
          <a class="brand" href="/">
            <img src="/assets/mondo-mark.webp" alt="MONDO Mark" class="brand-mark" width="28" height="42" />
            <span class="brand-divider" aria-hidden="true"></span>
            <img src="/assets/mondo-wordmark.svg" alt="MONDO" class="brand-wordmark" width="95" height="20" />
          </a>
        </div>
        <p class="eyebrow">STUDIO ACCESS</p>
        <h1>Sign in to workspace</h1>
        <p class="muted admin-auth-subtitle">Enter your configured studio credentials to continue.</p>

        ${errorMsg ? `<div class="admin-notice admin-error" role="alert">${escapeHtml(errorMsg)}</div>` : ''}

        <form id="login-form" class="admin-auth-form">
          <label>
            Username
            <input name="username" type="text" required autocomplete="username" autofocus placeholder="admin" />
          </label>
          <label>
            Password
            <input name="password" type="password" required autocomplete="current-password" placeholder="••••••••••••" />
          </label>

          <button class="button button-small admin-auth-submit" id="login-btn" type="submit">
            Sign in ${icons.arrowUpRight(16)}
          </button>
        </form>
      </div>
    </div>
  `;
}

/**
 * Renders the Login view and binds submission events.
 * @param {HTMLElement|string} target
 * @param {string} errorMsg
 * @param {Object} context
 */
export function renderLogin(target, errorMsg = '', context = {}) {
  const container = typeof target === 'string' ? document.getElementById(target) : target;
  if (!container) return;

  container.innerHTML = generateLoginHtml(errorMsg);

  const form = container.querySelector('#login-form');
  const btn = container.querySelector('#login-btn');
  const loginFn = context.adminLogin || defaultAdminLogin;

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const u = fd.get('username');
      const p = fd.get('password');

      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Signing in…';
      }

      try {
        await loginFn(u, p);
        if (typeof context.onLoginSuccess === 'function') {
          await context.onLoginSuccess();
        }
      } catch (err) {
        renderLogin(container, err.message || 'Login failed.', context);
      }
    });
  }
}

/**
 * Handles administrator sign out action.
 * @param {Object} context
 */
export async function handleLogout(context = {}) {
  const logoutFn = context.adminLogout || defaultAdminLogout;
  try {
    await logoutFn();
  } catch (err) {
    console.warn('Logout notification failed:', err);
  }
  if (context.store) {
    context.store.reset();
  }
  if (typeof context.onLogoutSuccess === 'function') {
    context.onLogoutSuccess();
  }
}

/**
 * Generates HTML for the recoverable server/service failure screen.
 * @param {string} errorMsg
 * @returns {string}
 */
export function generateServerErrorHtml(errorMsg = '') {
  const displayMsg = errorMsg || 'Studio workspace is temporarily unavailable due to a connection or server error.';
  return `
    <div class="admin-auth-stage">
      <div class="admin-auth-card admin-auth-card--error">
        <div class="admin-auth-brand">
          <a class="brand" href="/">
            <img src="/assets/mondo-mark.webp" alt="MONDO Mark" class="brand-mark" width="28" height="42" />
            <span class="brand-divider" aria-hidden="true"></span>
            <img src="/assets/mondo-wordmark.svg" alt="MONDO" class="brand-wordmark" width="95" height="20" />
          </a>
        </div>
        <p class="eyebrow admin-eyebrow-warn">WORKSPACE UNAVAILABLE</p>
        <h1>Connection issue</h1>
        <p class="muted admin-auth-subtitle">
          ${escapeHtml(displayMsg)}
        </p>

        <div class="admin-auth-actions">
          <button class="button button-small" id="admin-retry-btn" type="button">
            Retry connection
          </button>
          <button class="button button-outline button-small" id="admin-error-signout-btn" type="button">
            Sign out
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * Renders the recoverable server/service failure view and binds retry and sign-out actions.
 * @param {HTMLElement|string} target
 * @param {string} errorMsg
 * @param {Object} context
 * @param {Function} onRetry
 */
export function renderServerError(target, errorMsg = '', context = {}, onRetry = null) {
  const container = typeof target === 'string' ? document.getElementById(target) : target;
  if (!container) return;

  container.innerHTML = generateServerErrorHtml(errorMsg);

  const retryBtn = container.querySelector('#admin-retry-btn');
  const signoutBtn = container.querySelector('#admin-error-signout-btn');

  if (retryBtn) {
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = 'Retrying…';
      if (typeof onRetry === 'function') {
        await onRetry();
      } else if (typeof context.refreshSession === 'function') {
        await context.refreshSession();
      }
    });
  }

  if (signoutBtn) {
    signoutBtn.addEventListener('click', async () => {
      signoutBtn.disabled = true;
      await handleLogout(context);
    });
  }
}
