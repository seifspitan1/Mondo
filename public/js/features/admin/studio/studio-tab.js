import { icons } from '../../../shared/icons.js';
import { escapeHtml } from '../../../shared/dom.js';
import { markDirty } from '../ui/form-state.js';

/**
 * Generates HTML for the Studio settings tab workspace.
 * Displays Contact & Social Links and Frequently Asked Questions while preserving
 * non-editable `settings.tagline` and `settings.services` in the shared store.
 * @param {Object} state
 * @returns {string}
 */
export function generateStudioTabHtml(state) {
  if (!state.settings) return '';
  const s = state.settings;
  const faqs = Array.isArray(s.faqs) ? s.faqs : [];

  return `
    <section class="settings-section">
      <div class="settings-section-head">
        <h3>Contact &amp; Social Links</h3>
      </div>
      <div class="studio-fields">
        <label>
          Discord link
          <input id="studio-discord" type="url" value="${escapeHtml(s.discordUrl)}" placeholder="https://discord.gg/…" />
        </label>
        <label>
          X / Twitter link
          <input id="studio-x" type="url" value="${escapeHtml(s.xUrl)}" placeholder="https://x.com/…" />
        </label>
      </div>
    </section>

    <section class="settings-section">
      <div class="admin-toolbar settings-faq-toolbar">
        <div class="settings-faq-heading">
          <h3>Frequently Asked Questions</h3>
          <span class="settings-section-count">${faqs.length} / 16</span>
        </div>
        <button type="button" class="admin-btn-secondary" id="add-faq-btn" ${faqs.length >= 16 ? 'disabled' : ''}>
          ${icons.plus(13)} Add FAQ
        </button>
      </div>

      <div class="settings-editor">
        ${faqs
      .map(
        (faq, i) => `
          <div class="editor-row" data-faq-idx="${i}">
            <div class="editor-row-header">
              <span>QUESTION ${(i + 1).toString().padStart(2, '0')}</span>
              <button type="button" class="icon-button remove-faq-btn" data-faq-idx="${i}" aria-label="Remove FAQ">
                ${icons.close(13)}
              </button>
            </div>
            <label>
              Question
              <input class="faq-q" value="${escapeHtml(faq.question)}" />
            </label>
            <label>
              Answer
              <textarea class="faq-a" rows="2">${escapeHtml(faq.answer)}</textarea>
            </label>
          </div>
        `
      )
      .join('')}
      </div>
    </section>
  `;
}

/**
 * Renders the Studio settings tab workspace and attaches input listeners.
 *
 * @param {HTMLElement|string} target
 * @param {Object} store
 */
export function renderStudioTab(target, store) {
  const container = typeof target === 'string' ? document.getElementById(target) : target;
  if (!container) return;

  const state = store.getState();
  if (!state.settings) return;

  container.innerHTML = generateStudioTabHtml(state);

  // Contact & Social Links inputs
  container.querySelector('#studio-discord')?.addEventListener('input', (e) => {
    const s = store.getState().settings;
    if (s) s.discordUrl = e.target.value;
    markDirty(store, 'Studio');
  });

  container.querySelector('#studio-x')?.addEventListener('input', (e) => {
    const s = store.getState().settings;
    if (s) s.xUrl = e.target.value;
    markDirty(store, 'Studio');
  });

  // FAQ inputs
  container.querySelectorAll('[data-faq-idx]').forEach((row) => {
    const idx = Number(row.getAttribute('data-faq-idx'));
    const s = store.getState().settings;
    if (!s?.faqs?.[idx]) return;

    row.querySelector('.faq-q')?.addEventListener('input', (e) => {
      s.faqs[idx].question = e.target.value;
      markDirty(store, 'Studio');
    });
    row.querySelector('.faq-a')?.addEventListener('input', (e) => {
      s.faqs[idx].answer = e.target.value;
      markDirty(store, 'Studio');
    });
  });

  // Remove FAQ buttons
  container.querySelectorAll('.remove-faq-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-faq-idx'));
      const s = store.getState().settings;
      if (s?.faqs) {
        s.faqs.splice(idx, 1);
        markDirty(store, 'Studio');
        renderStudioTab(container, store);
        const remainingInputs = container.querySelectorAll('.faq-q');
        const nextFocus = remainingInputs[Math.min(idx, remainingInputs.length - 1)] || container.querySelector('#add-faq-btn');
        nextFocus?.focus?.();
      }
    });
  });

  // Add FAQ button
  container.querySelector('#add-faq-btn')?.addEventListener('click', () => {
    const s = store.getState().settings;
    if (s?.faqs && s.faqs.length < 16) {
      s.faqs.push({ question: 'New question', answer: 'Add your answer here.' });
      markDirty(store, 'Studio');
      renderStudioTab(container, store);
      const inputs = container.querySelectorAll('.faq-q');
      const newest = inputs[inputs.length - 1];
      newest?.focus?.();
    }
  });
}
