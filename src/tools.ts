export interface Tool {
  id: string;
  name: string;
  description: string;
  href: string;
  icon: string;
  accent: string;
}

export const tools: Tool[] = [
  {
    id: 'mgmc',
    name: 'MGMC',
    description: 'Motion Graphics Music Cutter — trim, low-pass filter, add beat markers, and export music for motion graphics.',
    href: './mgmc/',
    icon: './favicon.svg',
    accent: '#4fc3f7',
  },
];
