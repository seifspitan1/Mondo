import { escapeHtml } from '../../../shared/dom.js';
import { markDirty } from '../ui/form-state.js';

/**
 * Splits package feature textarea input on LF/CRLF, trims surrounding whitespace,
 * and removes blank-only lines while preserving feature order, wording, and
 * intentional non-empty duplicate lines.
 * @param {string} value
 * @returns {Array<string>}
 */
export function normalizePackageFeatures(value) {
  if (typeof value !== 'string') return [];
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Resolves the active Packages sub-tab key ('one-off' or 'monthly').
 * Defaults to 'one-off'.
 * @param {Object} state
 * @returns {'one-off'|'monthly'}
 */
export function resolvePackageTab(state) {
  return state?.packageTab === 'monthly' ? 'monthly' : 'one-off';
}

/**
 * Filters packages by stored `monthly` boolean while preserving each package's
 * original index in `state.settings.packages`.
 * @param {Array} packages
 * @param {'one-off'|'monthly'} activeTab
 * @returns {Array<{ pkg: Object, idx: number }>}
 */
export function getVisiblePackageEntries(packages, activeTab) {
  if (!Array.isArray(packages)) return [];
  const showMonthly = activeTab === 'monthly';
  return packages
    .map((pkg, idx) => ({ pkg, idx }))
    .filter(({ pkg }) => Boolean(pkg) && pkg.monthly === showMonthly);
}

/**
 * Generates HTML for the Packages tab workspace with One-off and Monthly internal tabs.
 * @param {Object} state
 * @returns {string}
 */
export function generatePackagesTabHtml(state) {
  if (!state.settings?.packages) return '';

  const activeTab = resolvePackageTab(state);
  const showMonthly = activeTab === 'monthly';
  const visibleEntries = getVisiblePackageEntries(state.settings.packages, activeTab);

  return `
    <div class="packages-subtabs-bar">
      <div class="packages-subtabs" role="tablist" aria-label="Package billing type">
        <button
          type="button"
          role="tab"
          id="package-tab-one-off"
          class="packages-subtab ${!showMonthly ? 'is-active' : ''}"
          data-package-tab="one-off"
          aria-selected="${!showMonthly ? 'true' : 'false'}"
          aria-controls="packages-tabpanel"
          tabindex="${!showMonthly ? '0' : '-1'}"
        >One-off</button>
        <button
          type="button"
          role="tab"
          id="package-tab-monthly"
          class="packages-subtab ${showMonthly ? 'is-active' : ''}"
          data-package-tab="monthly"
          aria-selected="${showMonthly ? 'true' : 'false'}"
          aria-controls="packages-tabpanel"
          tabindex="${showMonthly ? '0' : '-1'}"
        >Monthly</button>
      </div>
    </div>

    <div
      class="packages-tabpanel"
      id="packages-tabpanel"
      role="tabpanel"
      aria-labelledby="package-tab-${activeTab}"
    >
      ${
        visibleEntries.length
          ? `<div class="package-admin-grid">
              ${visibleEntries
                .map(
                  ({ pkg: p, idx }, displayIdx) => `
                  <article class="package-editor ${p.highlighted ? 'is-highlighted' : ''}" data-idx="${idx}" data-package-id="${escapeHtml(p.id || '')}">
                    <div class="package-editor-head">
                      <div>
                        <span class="package-index">Package ${displayIdx + 1}</span>
                        <h3 class="pkg-heading">${escapeHtml(p.name || 'Untitled package')}</h3>
                      </div>
                      <div class="package-badges">
                        <span class="tag tag-featured pkg-badge-highlighted" ${p.highlighted ? '' : 'hidden'}>Highlighted</span>
                      </div>
                    </div>

                    <div class="package-field-group">
                      <label>
                        Package name
                        <input class="pkg-name" value="${escapeHtml(p.name)}" />
                      </label>
                      <label>
                        Short description
                        <input class="pkg-subtitle" value="${escapeHtml(p.subtitle)}" />
                      </label>
                    </div>

                    <div class="package-pricing-row">
                      <label>
                        Displayed price
                        <input class="pkg-price" value="${escapeHtml(p.price)}" />
                      </label>
                      <label>
                        Price period
                        <input class="pkg-cadence" value="${escapeHtml(p.cadence)}" />
                      </label>
                    </div>

                    <label class="package-features-field">
                      Included features · one per line
                      <textarea class="pkg-features" rows="5">${escapeHtml(Array.isArray(p.features) ? p.features.join('\n') : '')}</textarea>
                    </label>

                    <div class="package-flags-group">
                      <label class="checkbox-row">
                        <input type="checkbox" class="pkg-highlighted" ${p.highlighted ? 'checked' : ''} />
                        <span>Highlight this package</span>
                      </label>
                    </div>
                  </article>
                `
                )
                .join('')}
            </div>`
          : `<div class="admin-empty">
              <h3>No ${showMonthly ? 'monthly' : 'one-off'} packages configured.</h3>
              <p>Packages stored with ${showMonthly ? 'monthly' : 'one-off'} status will appear here.</p>
            </div>`
      }
    </div>
  `;
}

/**
 * Updates the active package sub-tab in the store without marking settings dirty.
 * @param {Object} store
 * @param {'one-off'|'monthly'} nextTab
 */
function setActivePackageTab(store, nextTab) {
  const normalized = nextTab === 'monthly' ? 'monthly' : 'one-off';
  if (typeof store.setPackageTab === 'function') {
    store.setPackageTab(normalized);
  } else if (typeof store.setState === 'function') {
    store.setState({ packageTab: normalized });
  } else {
    store.getState().packageTab = normalized;
  }
}

/**
 * Renders the Packages tab workspace and attaches tab and input binding listeners.
 *
 * @param {HTMLElement|string} target
 * @param {Object} store
 */
export function renderPackagesTab(target, store) {
  const container = typeof target === 'string' ? document.getElementById(target) : target;
  if (!container) return;

  const state = store.getState();
  if (!state.settings?.packages) return;

  container.innerHTML = generatePackagesTabHtml(state);

  const tabButtons = Array.from(container.querySelectorAll('[role="tab"][data-package-tab]') || []);
  const switchTab = (nextTab, { focusTab = false } = {}) => {
    const normalized = nextTab === 'monthly' ? 'monthly' : 'one-off';
    const current = resolvePackageTab(store.getState());
    if (normalized === current) return;

    setActivePackageTab(store, normalized);
    renderPackagesTab(container, store);

    if (focusTab) {
      const activeBtn = container.querySelector(`[data-package-tab="${normalized}"]`);
      if (activeBtn && typeof activeBtn.focus === 'function') {
        try {
          activeBtn.focus({ preventScroll: true });
        } catch {
          activeBtn.focus();
        }
      }
    }
  };

  tabButtons.forEach((btn, tabIdx) => {
    btn.addEventListener('click', () => {
      switchTab(btn.getAttribute('data-package-tab'), { focusTab: true });
    });

    btn.addEventListener('keydown', (e) => {
      if (!tabButtons.length) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight') {
        nextIdx = (tabIdx + 1) % tabButtons.length;
      } else if (e.key === 'ArrowLeft') {
        nextIdx = (tabIdx - 1 + tabButtons.length) % tabButtons.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = tabButtons.length - 1;
      }
      if (nextIdx !== -1) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const targetTab = tabButtons[nextIdx]?.getAttribute('data-package-tab');
        if (targetTab) {
          switchTab(targetTab, { focusTab: true });
        }
      }
    });
  });

  container.querySelectorAll('.package-editor').forEach((art) => {
    const idx = Number(art.getAttribute('data-idx'));
    const packages = store.getState().settings?.packages;
    if (!Number.isInteger(idx) || !packages || !packages[idx]) return;

    const headingEl = art.querySelector('.pkg-heading');
    const highlightedBadgeEl = art.querySelector('.pkg-badge-highlighted');

    art.querySelector('.pkg-name')?.addEventListener('input', (e) => {
      packages[idx].name = e.target.value;
      if (headingEl) {
        headingEl.textContent = e.target.value || 'Untitled package';
      }
      markDirty(store, 'Packages');
    });

    art.querySelector('.pkg-subtitle')?.addEventListener('input', (e) => {
      packages[idx].subtitle = e.target.value;
      markDirty(store, 'Packages');
    });

    art.querySelector('.pkg-price')?.addEventListener('input', (e) => {
      packages[idx].price = e.target.value;
      markDirty(store, 'Packages');
    });

    art.querySelector('.pkg-cadence')?.addEventListener('input', (e) => {
      packages[idx].cadence = e.target.value;
      markDirty(store, 'Packages');
    });

    art.querySelector('.pkg-features')?.addEventListener('input', (e) => {
      packages[idx].features = normalizePackageFeatures(e.target.value);
      markDirty(store, 'Packages');
    });

    art.querySelector('.pkg-highlighted')?.addEventListener('change', (e) => {
      packages[idx].highlighted = e.target.checked;
      art.classList?.toggle('is-highlighted', Boolean(e.target.checked));
      if (highlightedBadgeEl) {
        if (e.target.checked) highlightedBadgeEl.removeAttribute('hidden');
        else highlightedBadgeEl.setAttribute('hidden', '');
      }
      markDirty(store, 'Packages');
    });
  });
}
