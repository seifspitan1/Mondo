
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    normalizeCrossfadePath,
    isSupportedCrossfadeRoute,
    isEligibleCrossfadePair,
    prefersReducedMotion,
    supportsCrossDocumentViewTransition
} from '../public/js/features/transitions/pure-crossfade.js';

test('Normalizes public routes', () => {
    assert.equal(normalizeCrossfadePath('/work/'), '/work');
    assert.equal(normalizeCrossfadePath('/index.html'), '/');
});

test('Accepts supported public routes', () => {
    for (const path of ['/', '/work', '/privacy', '/work/rainbow-orchard']) {
        assert.equal(isSupportedCrossfadeRoute(path), true);
    }
});

test('Rejects excluded routes', () => {
    for (const path of ['/admin', '/api/v1/load', '/assets/logo.png', '/work/project.html']) {
        assert.equal(isSupportedCrossfadeRoute(path), false);
    }
});

test('Validates cross-page navigation', () => {
    assert.equal(isEligibleCrossfadePair('/', '/work'), true);
    assert.equal(isEligibleCrossfadePair('/work', '/work/'), false);
    assert.equal(isEligibleCrossfadePair('/admin', '/work'), false);
});

test('Detects native transition support', () => {
    assert.equal(
        supportsCrossDocumentViewTransition({
            onpageswap: null,
            onpagereveal: null
        }),
        true
    );
    assert.equal(supportsCrossDocumentViewTransition({}), false);
});

test('Respects reduced motion', () => {
    assert.equal(
        prefersReducedMotion({
            matchMedia: () => ({ matches: true })
        }),
        true
    );
});

test('CSS defines crossfade and reduced-motion behavior', () => {
    const css = readFileSync(
        new URL('../public/css/features/pure-crossfade.css', import.meta.url),
        'utf8'
    );

    assert.match(css, /navigation:\s*auto/);
    assert.match(css, /animation-duration:\s*340ms/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
});
