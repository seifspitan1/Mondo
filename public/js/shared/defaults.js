/**
 * MONDO Browser-Safe Client Defaults
 * Dedicated frontend data module providing non-project studio settings defaults.
 * Synchronized with src/config/defaults.js with automated equality testing to prevent drift.
 * Projects are sourced strictly from Supabase via /api/v1/load.
 */

export const defaultSettings = {
  email: '',
  discordUrl: 'https://discord.com/users/1156746551968923648',
  xUrl: 'https://x.com/gfx_ozai',
  tagline: 'Thumbnails and trailers built around what makes your game worth playing.',
  packages: [
    {
      id: 'lab',
      name: 'MONDO LAB',
      subtitle: 'Find your strongest hook.',
      price: 'Request a quote',
      cadence: 'per creative pack',
      features: [
        '3 distinct thumbnail concepts',
        'Export-ready images',
        'Creative direction & review'
      ],
      monthly: false,
      highlighted: false
    },
    {
      id: 'launch',
      name: 'MONDO LAUNCH',
      subtitle: 'Make your next release an event.',
      price: 'Request a quote',
      cadence: 'per project',
      features: [
        '1 game trailer',
        '3 thumbnail concepts',
        'Social cutdowns scoped to your launch'
      ],
      monthly: false,
      highlighted: true
    },
    {
      id: 'custom',
      name: 'YOUR NEXT MOVE',
      subtitle: 'A scope that fits your game.',
      price: 'Let’s talk',
      cadence: 'custom project',
      features: [
        'Individual thumbnails or trailers',
        'Launch & update visuals',
        'A brief built around your goals'
      ],
      monthly: false,
      highlighted: false
    },
    {
      id: 'loop',
      name: 'MONDO LOOP',
      subtitle: 'Keep your game in the conversation.',
      price: 'Request a quote',
      cadence: 'per month',
      features: [
        '2 thumbnails every week',
        '1 game trailer every month',
        'A planned creative schedule'
      ],
      monthly: true,
      highlighted: false
    },
    {
      id: 'plus',
      name: 'MONDO PLUS',
      subtitle: 'More ideas. More ways to stand out.',
      price: 'Request a quote',
      cadence: 'per month',
      features: [
        '4 thumbnails every week',
        '2 game trailers every month',
        'One trailer every two weeks'
      ],
      monthly: true,
      highlighted: true
    },
    {
      id: 'studio',
      name: 'MONDO STUDIO',
      subtitle: 'A creative partner for every update.',
      price: 'Request a quote',
      cadence: 'per month',
      features: [
        '7 thumbnails every week',
        '4 game trailers every month',
        'An ongoing creative schedule'
      ],
      monthly: true,
      highlighted: false
    }
  ],
  services: [
    {
      title: 'Game Thumbnails',
      description: 'We find the best moment in your game and put it in one picture.',
      detail: 'Clear concepts, expressive characters, and compositions that communicate your game at a glance.'
    },
    {
      title: 'Game Trailers',
      description: '30 seconds that show what your game is actually like to play.',
      detail: 'From the first hook to the final frame: creative direction, gameplay storytelling, editing, and sound scoped to your game.'
    },
    {
      title: 'Thumbnail Testing',
      description: 'Run 3 ideas at once and keep the ones players click.',
      detail: 'Explore distinct hooks and visual directions, then use the performance data you share to plan the next creative round.'
    }
  ],
  faqs: [
    {
      question: 'What do you need to get started?',
      answer: 'Send your game link or a description of the core gameplay, the assets you need, and any references. If your game is not live yet, a short overview is enough to start the conversation.'
    },
    {
      question: 'Can I order a thumbnail or trailer on its own?',
      answer: 'Yes. Individual thumbnails and game trailers are available alongside launch packs and ongoing creative plans. Tell us what you need and we’ll scope the project with you.'
    },
    {
      question: 'How do the monthly plans work?',
      answer: 'Each plan pairs a weekly thumbnail allowance with a monthly trailer allowance. The creative calendar, trailer length, revisions, and asset requirements are agreed before work begins.'
    },
    {
      question: 'What about delivery times and revisions?',
      answer: 'Delivery dates and included revision rounds are confirmed in your project quote. Scope and timing depend on the creative direction, available assets, and the number of deliverables.'
    },
    {
      question: 'Do you capture gameplay or use my footage?',
      answer: 'We agree on the capture approach in the brief. Let us know whether you already have footage, game access, character rigs, and other assets so the quote covers the work you need.'
    },
    {
      question: 'Can you guarantee performance?',
      answer: 'Creative work is designed to attract the right attention. Results also depend on your audience, distribution, and game experience. When you share testing data, we can use it to inform future concepts.'
    }
  ]
};
