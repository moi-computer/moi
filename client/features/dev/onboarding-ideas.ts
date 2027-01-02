import type { OnboardingIdea, OnboardingViewPlan } from '@/lib/onboarding'

// Fixed ideas for the preview and visual tests.
function view(name: string, icon: OnboardingViewPlan['icon']): OnboardingViewPlan {
  return { name, icon, description: name, features: [name] }
}

export const onboardingIdeas: OnboardingIdea[] = [
  {
    id: 'review-desk',
    name: 'Moi review desk',
    icon: 'palette',
    theme: { font: 'geometric', color: 'mint' },
    description:
      'Keep Moi’s product reviews, visual checks, and design decisions together. A focused place to turn ongoing development into clear next steps.',
    views: [
      view('Review queue', 'code'),
      view('Visual checks', 'photo'),
      view('Design decisions', 'bulb')
    ],
    widgets: []
  },
  {
    id: 'tool-notebook',
    name: 'Agent tool notebook',
    icon: 'flask',
    theme: { font: 'mono', color: 'lavender' },
    description:
      'Keep tool invites, hands-on trials, and useful product ideas in one place. Fits your ongoing exploration of agent software and personal computing.',
    views: [
      view('Access tracker', 'key'),
      view('Trial bench', 'flask'),
      view('Useful patterns', 'brain')
    ],
    widgets: []
  },
  {
    id: 'berlin-plans',
    name: 'Berlin plans',
    icon: 'compass',
    theme: { font: 'rounded', color: 'lemon' },
    description:
      'Turn Berlin guides and cinema emails into a short list of places and plans. Keep booked outings handy and save interesting finds for later.',
    views: [
      view('Saved places', 'map'),
      view('Outing planner', 'calendar'),
      view('Tickets', 'file')
    ],
    widgets: []
  }
]
