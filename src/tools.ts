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
  {
    id: 'text-maker',
    name: '3D Text Maker',
    description: 'Vector editor for intro text — paths, editable text, HSV fills, gradients, blur, warps, extrusion, and bitmap glow.',
    href: './3d-text-maker/',
    icon: './3d-text-maker.svg',
    accent: '#4bbc51',
  },
];
