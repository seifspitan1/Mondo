import { test } from 'node:test';
import assert from 'node:assert/strict';

import { generateProjectEditorHtml, bindProjectEditorEvents } from '../public/js/features/admin/projects/project-editor.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { projectSchema } from '../src/schemas/project.schema.js';

function createNode(tag = 'div') {
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    textContent: '',
    value: '',
    files: [],
    _queryMap: new Map(),
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    async trigger(evt, eventObj = {}) {
      const fns = listeners.get(evt) || [];
      for (const fn of fns) {
        await fn(eventObj);
      }
    },
    querySelector(sel) {
      return node._queryMap.get(sel) || null;
    },
    setAttribute() {},
    removeAttribute() {},
    focus() {}
  };
  return node;
}

test('P04-FIX-A2: video upload overlay covers legacy control, preserves DOM IDs/handlers, and leaves image upload unaffected', () => {
  const trailerEditor = { ...defaultProjects[0], category: 'Trailers', video: '' };
  const state = { projects: [trailerEditor], uploading: '', busy: false };
  const html = generateProjectEditorHtml(trailerEditor, state);

  // Approved copy & Cloudflare R2 shortcut
  assert.match(html, /id="video-upload-overlay"/);
  assert.match(html, /Direct video upload unavailable/);
  assert.match(html, /Upload your video to Cloudflare R2 and paste its public URL below\./);
  assert.match(html, /R2 &gt; Video bucket &gt; Upload &gt; Copy URL/);
  assert.match(
    html,
    /<a[^>]*id="open-cloudflare-r2-link"[^>]*href="https:\/\/dash\.cloudflare\.com\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>Open Cloudflare R2/
  );

  // Existing legacy video upload control preserved inside inert wrapper
  assert.match(html, /<div class="video-upload-legacy-slot" inert aria-hidden="true">/);
  assert.match(html, /id="upload-video-btn"/);
  assert.match(html, /<input type="file" id="upload-video-input" accept="video\/mp4,video\/webm" tabindex="-1"/);

  // Editable URL input sits below overlay, unaffected
  const overlayPos = html.indexOf('id="video-upload-overlay"');
  const urlInputPos = html.indexOf('id="proj-video"');
  assert.ok(overlayPos > 0 && urlInputPos > overlayPos, 'Trailer URL input must appear below overlay');
  assert.doesNotMatch(html, /<input id="proj-video"[^>]*disabled/);

  // Cover image upload remains outside the overlay and completely accessible
  const coverInputPos = html.indexOf('id="upload-image-input"');
  const hostPos = html.indexOf('id="video-upload-overlay-host"');
  assert.ok(coverInputPos > 0 && coverInputPos < hostPos, 'Cover image upload must remain outside video overlay');
  assert.doesNotMatch(html.slice(Math.max(0, coverInputPos - 180), coverInputPos + 180), /\binert\b|tabindex="-1"/);
});

test('P04-FIX-A2: overlay host blocks drag-and-drop events while URL input, save flow, and legacy video change listener remain intact', async () => {
  const trailerProject = {
    ...defaultProjects[0],
    id: 'trailer-a2',
    slug: 'trailer-a2',
    category: 'Trailers',
    video: ''
  };
  const store = createAdminStore({
    projects: [trailerProject],
    editor: { ...trailerProject }
  });

  const dom = createNode('div');
  const host = createNode('div');
  const videoInput = createNode('input');
  const videoStatus = createNode('span');
  const uploadVideoInput = createNode('input');
  const form = createNode('form');

  dom._queryMap.set('#video-upload-overlay-host', host);
  dom._queryMap.set('#proj-video', videoInput);
  dom._queryMap.set('#proj-video-status', videoStatus);
  dom._queryMap.set('#upload-video-input', uploadVideoInput);
  dom._queryMap.set('#project-form', form);

  let savedPayload = null;
  let legacyVideoUploadCalled = false;

  bindProjectEditorEvents(dom, store, () => {}, {
    uploadMedia: async () => {
      legacyVideoUploadCalled = true;
      return { ok: true, url: '/media/12345678-1234-4234-8234-123456789abc.mp4' };
    },
    saveProject: async (payload) => {
      savedPayload = { ...payload };
      return { project: { ...payload } };
    }
  });

  // 1. dragenter / dragover / drop are prevented & stopped
  for (const evtName of ['dragenter', 'dragover', 'drop']) {
    let prevented = false;
    let stopped = false;
    await host.trigger(evtName, {
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; }
    });
    assert.equal(prevented, true, `${evtName} must call preventDefault()`);
    assert.equal(stopped, true, `${evtName} must call stopPropagation()`);
  }

  // 2. External HTTPS trailer URL remains editable & saves cleanly
  const externalUrl = 'https://video.example.com/trailers/trailer-a2.mp4';
  await videoInput.trigger('input', { target: { value: externalUrl } });
  assert.equal(store.getState().editor.video, externalUrl);
  assert.match(videoStatus.textContent, /https:\/\/video\.example\.com\/trailers\/trailer-a2\.mp4/);

  await form.trigger('submit', { preventDefault() {} });
  assert.equal(savedPayload.video, externalUrl);
  assert.equal(store.getState().projects[0].video, externalUrl);

  // 3. Reopening retains saved URL
  store.setEditor({ ...store.getState().projects[0] });
  const reopenHtml = generateProjectEditorHtml(store.getState().editor, store.getState());
  assert.match(reopenHtml, /value="https:\/\/video\.example\.com\/trailers\/trailer-a2\.mp4"/);

  // 4. Underlying legacy video upload change listener still works if invoked programmatically
  await uploadVideoInput.trigger('change', {
    target: {
      files: [{ name: 'legacy.mp4', type: 'video/mp4', size: 1024 }],
      value: 'C:\\fakepath\\legacy.mp4'
    }
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(legacyVideoUploadCalled, true, 'Underlying legacy video upload handler must remain operational');
});

test('P04-FIX-A2: projectSchema preserves compatibility with HTTPS, /media/:key, /assets/*, and empty draft trailer URLs', () => {
  const base = { ...defaultProjects[0], id: 'vid-compat', slug: 'vid-compat', category: 'Trailers', published: true };

  // External HTTPS (including future R2 custom domain)
  assert.equal(projectSchema.safeParse({ ...base, video: 'https://media.mondostudio.example/trailer.mp4' }).success, true);
  // Legacy /media/:key
  assert.equal(projectSchema.safeParse({ ...base, video: '/media/123e4567-e89b-12d3-a456-426614174000.mp4' }).success, true);
  // Local /assets/*
  assert.equal(projectSchema.safeParse({ ...base, video: '/assets/sample-trailer.mp4' }).success, true);
  // Empty trailer allowed on unpublished draft
  assert.equal(projectSchema.safeParse({ ...base, published: false, video: '' }).success, true);
  // Empty trailer still blocked on published Trailer
  assert.equal(projectSchema.safeParse({ ...base, published: true, video: '' }).success, false);
});
