/**
 * Isolated test-only project fixture module (never imported by production code or builds).
 * Mirrors the migrated six-row baseline with explicit responsive image metadata.
 */

export const TEST_PROJECTS = [
  {
    id: 'concept-orchard',
    slug: 'rainbow-orchard',
    title: 'Rainbow Orchard',
    category: 'Thumbnails',
    image: '/assets/rainbow-orchard.webp',
    imageSmall: '/assets/rainbow-orchard-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'A little discovery. A very big reason to play. A colorful orchard concept built around an impossible rainbow apple.',
    objective: 'Make the reward instantly understandable, even at thumbnail size.',
    hook: 'One extraordinary fruit turns a familiar orchard into a discovery worth chasing.',
    role: 'Creative direction · Thumbnail concept',
    published: true,
    featured: true,
    concept: true,
    order: 0
  },
  {
    id: 'concept-cat',
    slug: 'cat-battle',
    title: 'Cat Battles',
    category: 'Thumbnails',
    image: '/assets/cat-battle.webp',
    imageSmall: '/assets/cat-battle-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'Big personalities, one decisive moment. A playful arena concept that puts the action front and center.',
    objective: 'Show the competitive game loop through a single readable action.',
    hook: 'A dramatic throw and a clear reaction make the story easy to read in a split second.',
    role: 'Creative direction · Thumbnail concept',
    published: true,
    featured: true,
    concept: true,
    order: 1
  },
  {
    id: 'concept-cosmic',
    slug: 'cosmic-egg',
    title: 'The Cosmic Upgrade',
    category: 'Thumbnails',
    image: '/assets/cosmic-egg.webp',
    imageSmall: '/assets/cosmic-egg-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'Small beginning. Cosmic possibilities. A progression concept with a larger-than-life reward.',
    objective: 'Turn a progression system into a visually compelling promise.',
    hook: 'A strong contrast in scale makes the next upgrade the hero of the composition.',
    role: 'Creative direction · Thumbnail concept',
    published: true,
    featured: true,
    concept: true,
    order: 2
  },
  {
    id: 'concept-dragon',
    slug: 'dragon-escape',
    title: 'Dragon Egg Escape',
    category: 'Thumbnails',
    image: '/assets/dragon-escape.webp',
    imageSmall: '/assets/dragon-escape-small.webp',
    imageWidth: 1600,
    imageHeight: 965,
    imageSmallWidth: 800,
    video: '',
    description: 'One stolen egg. One very unhappy dragon. A chase concept built around urgency and character.',
    objective: 'Communicate danger, reward, and the player’s role in one frame.',
    hook: 'A close character reaction creates a focal point, while the dragon completes the story.',
    role: 'Creative direction · Thumbnail concept',
    published: true,
    featured: false,
    concept: true,
    order: 3
  },
  {
    id: 'concept-growth',
    slug: 'legendary-orchard',
    title: 'Grow Something Legendary',
    category: 'Thumbnails',
    image: '/assets/orchard-upgrade.webp',
    imageSmall: '/assets/orchard-upgrade-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'A playful orchard progression concept that turns growth into the main attraction.',
    objective: 'Make the transformation from ordinary to extraordinary easy to understand.',
    hook: 'A clear visual progression celebrates the reward at the end of the game loop.',
    role: 'Creative direction · Thumbnail concept',
    published: true,
    featured: false,
    concept: true,
    order: 4
  }
];

export const TEST_SIX_PROJECTS = [
  ...TEST_PROJECTS,
  {
    id: '3dd65333-8c71-4bc7-a080-b2f5e84a8ae2',
    slug: 'testtest',
    title: 'testtest',
    category: 'Trailers',
    image: '/media/e47a7a2c-136c-4237-bb4c-afcd01a117dc.png',
    video: '/media/77d919e0-9ebb-4206-87a9-c85120740346.mp4',
    description: 'testtest',
    objective: '',
    hook: '',
    role: 'Creative direction · GFX',
    published: true,
    featured: false,
    concept: false,
    order: 5
  }
];

export function cloneProject(index = 0, overrides = {}) {
  return { ...structuredClone(TEST_PROJECTS[index]), ...overrides };
}

export function makeProjectRow(project, overrides = {}) {
  return {
    id: project.id,
    slug: project.slug,
    data: project,
    updated_at: '2026-12-20T02:42:51.846013+00:00',
    ...overrides
  };
}
