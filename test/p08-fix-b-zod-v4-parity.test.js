/**
 * Permanent Zod v4 Validation Parity & Security Regression Suite (P08-FIX-B).
 *
 * Covers all five MONDO schemas (common, event, media, project, settings) on
 * Zod v4 without requiring any Zod v3 compatibility dependency.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { safeUrl, mediaUrl, firstError } from '../src/schemas/common.js';
import { eventSchema } from '../src/schemas/event.schema.js';
import {
  uploadUrlRequestSchema,
  uploadConfirmRequestSchema,
  MAX_IMAGE_UPLOAD_BYTES
} from '../src/schemas/media.schema.js';
import { projectSchema } from '../src/schemas/project.schema.js';
import {
  settingsSchema,
  discordStudioUrlSchema,
  xStudioUrlSchema
} from '../src/schemas/settings.schema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const VALID_PROJECT = {
  id: 'proj_01-ab',
  slug: 'rainbow-orchard',
  title: 'Rainbow Orchard',
  category: 'Thumbnails',
  image: '/assets/rainbow-orchard.webp',
  description: 'A colorful orchard thumbnail concept.'
};

const VALID_PACKAGE = (i = 0) => ({
  id: `pkg-${i}`,
  name: `MONDO PKG ${i}`,
  subtitle: 'Clear subtitle',
  price: '$500',
  cadence: 'per project',
  features: ['Feature one'],
  monthly: i % 2 === 1,
  highlighted: i === 1
});

const VALID_SERVICE = (i = 0) => ({
  title: `Service ${i}`,
  description: 'Short description',
  detail: 'Detailed copy'
});

const VALID_FAQ = (i = 0) => ({
  question: `Question ${i}?`,
  answer: `Answer ${i}.`
});

const VALID_SETTINGS = {
  email: 'hello@mondo.example',
  discordUrl: 'https://discord.gg/mondo-studio',
  xUrl: 'https://x.com/mondo_studio',
  tagline: 'Big ideas, built around your game.',
  packages: [VALID_PACKAGE(0)],
  services: [VALID_SERVICE(0)],
  faqs: [VALID_FAQ(0)]
};

describe('P08-FIX-B — Zod v4 Schema Parity & Security Regression', () => {
  it('runs application schemas on installed zod@4.6.7 with zero zod/v3 imports', () => {
    const zodPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'node_modules/zod/package.json'), 'utf8'));
    assert.equal(zodPkg.version, '4.6.7');
    for (const file of ['common.js', 'event.schema.js', 'media.schema.js', 'project.schema.js', 'settings.schema.js']) {
      const src = fs.readFileSync(path.join(ROOT_DIR, 'src/schemas', file), 'utf8');
      assert.equal(src.includes('zod/v3'), false, `${file} must not import zod/v3`);
      assert.equal(src.includes('ZodIssueCode'), false, `${file} must not depend on ZodIssueCode`);
      assert.equal(src.includes('invalid_type_error'), false, `${file} must not use removed invalid_type_error`);
    }
  });

  it('common.js preserves safeUrl/mediaUrl trimming, HTTPS, traversal, and firstError semantics', () => {
    assert.equal(safeUrl.parse(''), '');
    assert.equal(safeUrl.parse('  https://example.com/a  '), 'https://example.com/a');
    assert.equal(safeUrl.safeParse('http://example.com/a').success, false);
    assert.equal(safeUrl.safeParse('https://user:pass@example.com/').success, false);
    assert.equal(safeUrl.safeParse('javascript:alert(1)').success, false);
    assert.equal(safeUrl.parse('   '), ''); // trims to empty string in both v3 and v4
    assert.equal(safeUrl.safeParse('https://example.com/' + 'a'.repeat(990)).success, false);
    assert.equal(safeUrl.safeParse(null).success, false);
    assert.equal(safeUrl.safeParse(undefined).success, false);

    assert.equal(mediaUrl.parse('/assets/film/poster.webp'), '/assets/film/poster.webp');
    assert.equal(mediaUrl.parse('/media/abc-123.webp'), '/media/abc-123.webp');
    assert.equal(mediaUrl.safeParse('/assets/../secret.txt').success, false);
    assert.equal(mediaUrl.safeParse('/media/sub/abc.webp').success, false);
    assert.equal(mediaUrl.safeParse('/assets/a\\b.webp').success, false);
    assert.equal(mediaUrl.safeParse('http://cdn.example.com/img.webp').success, false);
    assert.equal(firstError(null), 'Please check the form.');
  });

  it('event.schema.js preserves allowed types, slug defaults/regex, and unknown-key stripping', () => {
    assert.deepEqual(eventSchema.parse({ type: 'project_open' }), { type: 'project_open', slug: '' });
    assert.deepEqual(eventSchema.parse({ type: 'project_open', slug: undefined }), { type: 'project_open', slug: '' });
    assert.deepEqual(eventSchema.parse({ type: 'trailer_play', slug: 'rainbow-orchard', extra: 1 }), {
      type: 'trailer_play',
      slug: 'rainbow-orchard'
    });
    assert.equal(eventSchema.safeParse({ type: 'form_start', slug: '' }).success, false);
    assert.equal(eventSchema.safeParse({ type: 'enquiry_submitted', slug: '' }).success, false);
    assert.equal(eventSchema.safeParse({ type: 'project_open', slug: null }).success, false);
    assert.equal(eventSchema.safeParse({ type: 'project_open', slug: 'Bad_Slug' }).success, false);
    assert.equal(eventSchema.safeParse({ type: 'project_open', slug: 'a'.repeat(101) }).success, false);
  });

  it('media.schema.js enforces strict objects, MIME normalization, size bounds, and exact error messages', () => {
    assert.deepEqual(
      uploadUrlRequestSchema.parse({ mimeType: '  IMAGE/WEBP  ', sizeBytes: 1024 }),
      { kind: 'image', mimeType: 'image/webp', sizeBytes: 1024 }
    );
    assert.equal(
      uploadUrlRequestSchema.safeParse({ mimeType: 'image/png', sizeBytes: MAX_IMAGE_UPLOAD_BYTES }).success,
      true
    );

    const expectFirstErr = (schema, input, expected) => {
      const r = schema.safeParse(input);
      assert.equal(r.success, false);
      assert.equal(firstError(r.error), expected);
    };
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png' }, 'Required');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: undefined }, 'Required');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: null }, 'File size must be a positive integer.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: '1024' }, 'File size must be a positive integer.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: 12.5 }, 'File size must be a positive integer.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: Number.NaN }, 'File size must be a positive integer.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: Number.POSITIVE_INFINITY }, 'File size must be a positive integer.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: 0 }, 'Selected file is empty.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: -5 }, 'Selected file is empty.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/png', sizeBytes: MAX_IMAGE_UPLOAD_BYTES + 1 }, 'Images must be under 12 MB.');
    expectFirstErr(uploadUrlRequestSchema, { mimeType: 'image/svg+xml', sizeBytes: 100 }, 'Unsupported image format. Choose a JPG, PNG, or WebP file.');
    assert.equal(uploadUrlRequestSchema.safeParse({ mimeType: 'image/png', sizeBytes: 100, extra: true }).success, false);

    assert.deepEqual(uploadConfirmRequestSchema.parse({ confirmToken: '  tok_1  ' }), { confirmToken: 'tok_1' });
    assert.deepEqual(
      uploadConfirmRequestSchema.parse({
        confirmToken: 'tok_1',
        key: '11111111-2222-4333-8444-555555555555.webp'
      }),
      { confirmToken: 'tok_1', key: '11111111-2222-4333-8444-555555555555.webp' }
    );
    assert.equal(uploadConfirmRequestSchema.safeParse({ confirmToken: 'tok_1', key: null }).success, false);
    assert.equal(uploadConfirmRequestSchema.safeParse({ confirmToken: 'tok_1', key: '../bad.png' }).success, false);
    assert.equal(uploadConfirmRequestSchema.safeParse({ confirmToken: 'tok_1', extra: 1 }).success, false);
  });

  it('project.schema.js preserves imageSmall default/optional/null semantics, defaults, stripping, and all superRefine rules', () => {
    const missing = projectSchema.parse({ ...VALID_PROJECT, extraField: 'drop' });
    assert.equal(missing.imageSmall, '');
    assert.equal(Object.prototype.hasOwnProperty.call(missing, 'imageSmall'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(missing, 'extraField'), false);
    assert.equal(missing.published, false);
    assert.equal(missing.order, 0);

    assert.equal(projectSchema.parse({ ...VALID_PROJECT, imageSmall: undefined }).imageSmall, '');
    assert.equal(projectSchema.parse({ ...VALID_PROJECT, imageSmall: '' }).imageSmall, '');
    assert.equal(projectSchema.safeParse({ ...VALID_PROJECT, imageSmall: null }).success, false);
    assert.equal(projectSchema.safeParse({ ...VALID_PROJECT, imageSmall: 'http://bad/s.webp' }).success, false);

    const expectIssue = (input, expectedPath, expectedMsg) => {
      const r = projectSchema.safeParse(input);
      assert.equal(r.success, false);
      assert.deepEqual(r.error.issues[0].path, expectedPath);
      assert.equal(r.error.issues[0].message, expectedMsg);
    };
    expectIssue({ ...VALID_PROJECT, category: 'Trailers', published: true }, ['video'], 'Published trailers need a video.');
    expectIssue({ ...VALID_PROJECT, imageWidth: 1600 }, ['imageHeight'], 'Primary image width and height must both be provided.');
    expectIssue({ ...VALID_PROJECT, imageHeight: 900 }, ['imageWidth'], 'Primary image width and height must both be provided.');
    expectIssue(
      { ...VALID_PROJECT, imageSmall: VALID_PROJECT.image, imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800 },
      ['imageSmall'],
      'Responsive secondary image must differ from the primary image.'
    );
    expectIssue(
      { ...VALID_PROJECT, imageSmall: '/assets/s.webp', imageSmallWidth: 800 },
      ['imageWidth'],
      'Primary image dimensions are required when a secondary image is set.'
    );
    expectIssue(
      { ...VALID_PROJECT, imageSmall: '/assets/s.webp', imageWidth: 1600, imageHeight: 900 },
      ['imageSmallWidth'],
      'Secondary image width is required when a secondary image is set.'
    );
    expectIssue(
      { ...VALID_PROJECT, imageSmall: '/assets/s.webp', imageWidth: 600, imageHeight: 400, imageSmallWidth: 700 },
      ['imageSmallWidth'],
      'Secondary image width cannot exceed primary image width.'
    );
    expectIssue(
      { ...VALID_PROJECT, imageSmallWidth: 800 },
      ['imageSmallWidth'],
      'Secondary image width cannot be set without a secondary image.'
    );
    assert.equal(projectSchema.safeParse({ ...VALID_PROJECT, category: 'Trailers', published: false }).success, true);
  });

  it('settings.schema.js preserves email validation, social URLs, array limits, and bounded issue count on oversized invalid collections', () => {
    assert.equal(discordStudioUrlSchema.safeParse('https://discord.gg/mondo-studio').success, true);
    assert.equal(discordStudioUrlSchema.safeParse('https://discord.gg/').success, false);
    assert.equal(xStudioUrlSchema.safeParse('https://x.com/gfx_ozai').success, true);
    assert.equal(xStudioUrlSchema.safeParse('https://evil.example/gfx_ozai').success, false);

    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, email: '' }).success, true);
    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, email: 'owner+tag@sub.example.co' }).success, true);
    for (const badEmail of ['not-an-email', 'owner@localhost', ' owner@example.com ', null, undefined]) {
      const r = settingsSchema.safeParse({ ...VALID_SETTINGS, email: badEmail });
      assert.equal(r.success, false, `Expected email rejection for ${String(badEmail)}`);
    }
    assert.equal(firstError(settingsSchema.safeParse({ ...VALID_SETTINGS, email: 'bad' }).error), 'Invalid email');

    assert.equal(
      settingsSchema.safeParse({
        ...VALID_SETTINGS,
        packages: Array.from({ length: 12 }, (_, i) => ({ ...VALID_PACKAGE(i), features: Array.from({ length: 8 }, (_, j) => `F${j}`) })),
        services: Array.from({ length: 6 }, (_, i) => VALID_SERVICE(i)),
        faqs: Array.from({ length: 16 }, (_, i) => VALID_FAQ(i))
      }).success,
      true
    );
    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, packages: Array.from({ length: 13 }, (_, i) => VALID_PACKAGE(i)) }).success, false);
    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, packages: [{ ...VALID_PACKAGE(0), features: Array.from({ length: 9 }, (_, j) => `F${j}`) }] }).success, false);
    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, services: Array.from({ length: 7 }, (_, i) => VALID_SERVICE(i)) }).success, false);
    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, services: [] }).success, false);
    assert.equal(settingsSchema.safeParse({ ...VALID_SETTINGS, faqs: Array.from({ length: 17 }, (_, i) => VALID_FAQ(i)) }).success, false);

    // Bounded regression for GHSA-mrhx-c7xc-m3w5 (CVE-2023-54404):
    // Zod v4 short-circuits oversized invalid arrays to a single max-length issue instead of 401 issues.
    const oversized = settingsSchema.safeParse({
      ...VALID_SETTINGS,
      faqs: Array.from({ length: 200 }, () => ({ question: '', answer: '' }))
    });
    assert.equal(oversized.success, false);
    assert.equal(oversized.error.issues.length, 1);
    assert.deepEqual(oversized.error.issues[0].path, ['faqs']);
  });
});
