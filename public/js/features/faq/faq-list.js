import { icons } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/dom.js';

/**
 * Normalizes whitespace for comparing static HTML FAQ text against saved settings strings.
 * @param {*} value
 * @returns {string}
 */
function normalizeFaqText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Computes a deterministic signature for an ordered FAQ array.
 * @param {Array<object>} faqs
 * @returns {string}
 */
function computeFaqSignature(faqs) {
  return JSON.stringify(faqs.map((faq) => [faq.question, faq.answer]));
}

/**
 * Validates a single FAQ entry structure ({ question, answer }).
 * @param {*} item
 * @returns {boolean}
 */
export function isValidFaqItem(item) {
  return Boolean(
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.question === 'string' &&
    typeof item.answer === 'string' &&
    item.question.trim().length > 0 &&
    item.answer.trim().length > 0
  );
}

/**
 * Validates that a candidate FAQ list is a proper array of FAQ items (empty array [] is valid).
 * @param {*} faqs
 * @returns {boolean}
 */
export function isValidFaqList(faqs) {
  return Array.isArray(faqs) && faqs.every(isValidFaqItem);
}

/**
 * Pure generator rendering a single FAQ disclosure item using native <details>/<summary>.
 * Escapes all user-provided FAQ text before inserting HTML.
 * @param {object} faq - FAQ item with question and answer
 * @returns {string} HTML string
 */
export function renderFaqItem(faq) {
  const question = escapeHtml(faq?.question ?? '');
  const answer = escapeHtml(faq?.answer ?? '');
  return `<details><summary>${question} ${icons.plus(19)}</summary><p>${answer}</p></details>`;
}

/**
 * Pure generator rendering the full FAQ list HTML in saved array order.
 * @param {Array<object>} faqs - Validated FAQ entries
 * @returns {string} HTML string
 */
export function renderFaqsHtml(faqs) {
  if (!isValidFaqList(faqs) || faqs.length === 0) return '';
  return faqs.map((faq) => renderFaqItem(faq)).join('');
}

/**
 * Checks whether the DOM container already renders the exact FAQ list in order,
 * preventing unnecessary DOM replacements and preserving open <details> state.
 * @param {HTMLElement} container
 * @param {Array<object>} faqs
 * @param {string} [nextHtml]
 * @param {string} [nextSignature]
 * @returns {boolean}
 */
export function areFaqsEquivalent(
  container,
  faqs,
  nextHtml = renderFaqsHtml(faqs),
  nextSignature = computeFaqSignature(faqs)
) {
  if (!container || !isValidFaqList(faqs)) return false;

  const existingDetails = typeof container.querySelectorAll === 'function'
    ? Array.from(container.querySelectorAll('details'))
    : [];

  if (faqs.length === 0) {
    return existingDetails.length === 0 && String(container.innerHTML || '').trim() === '';
  }

  if (existingDetails.length === 0) {
    return Boolean(
      container.dataset?.faqHydrated === 'true' &&
      container.dataset?.faqSignature === nextSignature &&
      container.innerHTML === nextHtml
    );
  }

  if (existingDetails.length !== faqs.length) {
    return false;
  }

  if (
    container.dataset?.faqHydrated === 'true' &&
    container.dataset?.faqSignature !== undefined &&
    container.dataset.faqSignature !== nextSignature
  ) {
    return false;
  }

  return existingDetails.every((detail, index) => {
    const faq = faqs[index];
    const summaryEl = typeof detail.querySelector === 'function' ? detail.querySelector('summary') : null;
    const answerEl = typeof detail.querySelector === 'function' ? detail.querySelector('p') : null;
    if (!summaryEl || !answerEl) return false;

    return (
      normalizeFaqText(summaryEl.textContent) === normalizeFaqText(faq.question) &&
      normalizeFaqText(answerEl.textContent) === normalizeFaqText(faq.answer)
    );
  });
}

/**
 * Renders validated FAQs into the target .faq-list container.
 * Skips DOM updates when the payload is malformed or already equivalent.
 * @param {HTMLElement|null} container - Target .faq-list container
 * @param {Array<object>} faqs - FAQ array from settings.faqs
 * @returns {boolean} True when the container DOM was updated
 */
export function renderFaqs(container, faqs) {
  if (!container || !isValidFaqList(faqs)) return false;

  const nextHtml = renderFaqsHtml(faqs);
  const nextSignature = computeFaqSignature(faqs);

  if (areFaqsEquivalent(container, faqs, nextHtml, nextSignature)) {
    return false;
  }

  container.innerHTML = nextHtml;
  if (container.dataset) {
    container.dataset.faqHydrated = 'true';
    container.dataset.faqSignature = nextSignature;
  }
  return true;
}
