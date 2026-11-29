import { AnimeStyle } from '../types';

export const ANIME_STYLES: AnimeStyle[] = [
  {
    id: 'shinkai',
    name: 'Makoto Shinkai',
    studio: 'CoMix Wave Films',
    description: 'Luminous skies, hyper-detailed golden hour rim lighting, soft lens flares, and emotive cel-shading.',
    tags: ['Cinematic', 'Luminous Skies', 'Emotional Realism', 'Lens Flare'],
    accentGradient: 'from-amber-500 via-rose-500 to-indigo-600',
    iconName: 'SunMedium',
  },
  {
    id: 'ghibli',
    name: 'Studio Ghibli',
    studio: 'Hayao Miyazaki',
    description: 'Nostalgic hand-painted gouache warmth, organic line work, earthy jewel tones, and timeless charm.',
    tags: ['Hand-drawn', 'Watercolor', 'Nostalgic', 'Soft Cel'],
    accentGradient: 'from-emerald-500 via-teal-500 to-amber-600',
    iconName: 'Leaf',
  },
  {
    id: 'kyoani',
    name: 'Kyoto Animation',
    studio: 'KyoAni Prestige',
    description: 'Hyper-detailed reflective eyes with layered specular highlights, silky hair physics, and delicate lines.',
    tags: ['Detailed Eyes', 'Silky Hair', 'Radiant Lighting', 'Prestige'],
    accentGradient: 'from-violet-500 via-purple-500 to-pink-500',
    iconName: 'Sparkles',
  },
  {
    id: 'mappa',
    name: 'MAPPA Action',
    studio: 'Modern Shonen',
    description: 'Sharp dynamic ink outlines, dramatic chiaroscuro contrast, cinematic color grading, bold edge lighting.',
    tags: ['Dynamic Inking', 'High Contrast', 'Sharp Angles', 'Action Edge'],
    accentGradient: 'from-red-600 via-orange-600 to-zinc-800',
    iconName: 'Zap',
  },
  {
    id: 'retro90s',
    name: '90s Vintage Cel',
    studio: 'Classic Golden Era',
    description: 'Authentic 90s hand-painted animation cels, warm chromatic aberration, film grain, and bold contour inks.',
    tags: ['Retro Cel', 'Warm Grain', '90s Nostalgia', 'Bold Lines'],
    accentGradient: 'from-yellow-500 via-red-500 to-purple-600',
    iconName: 'Tv',
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk Neo-Tokyo',
    studio: 'Sci-Fi Noir',
    description: 'Neon cyan & magenta chromatic reflections, rain-slicked atmosphere, holographic glows, and dark city styling.',
    tags: ['Neon Cyan', 'Rain Reflections', 'Holographic', 'Futuristic'],
    accentGradient: 'from-cyan-400 via-blue-600 to-fuchsia-600',
    iconName: 'Cpu',
  },
  {
    id: 'highfashion',
    name: 'High-Fashion Anime',
    studio: 'Haute Couture Editorial',
    description: 'Clean runway aesthetics, immaculate fabric weave precision, sophisticated color harmony, and crisp manga lines.',
    tags: ['Runway Editorial', 'Textile Precision', 'Haute Couture', 'Minimalist'],
    accentGradient: 'from-slate-400 via-zinc-600 to-neutral-900',
    iconName: 'Crown',
  },
];

export interface SampleGarmentPreset {
  id: string;
  title: string;
  category: string;
  silhouetteType: string;
  garmentDescription: string;
  keyFeatures: string[];
  thumbnailSvg: string;
}

// Generate base64 SVG data URLs for high-quality instant testing presets
function createSvgDataUrl(svgString: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svgString)}`;
}

// Simple, non-explicit male figure (front view) used for every sample cut.
interface MaleCutArt {
  accent: string;
  fabric: string;
  label: string;
  garment: string; // SVG markup for the garment drawn over the figure
}

function maleCutSvg({ accent, fabric, label, garment }: MaleCutArt): string {
  return createSvgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800" width="100%" height="100%">
      <rect width="600" height="800" fill="#0c0a09"/>
      <ellipse cx="300" cy="420" rx="200" ry="260" fill="${accent}" opacity="0.12"/>
      <!-- Head and neck -->
      <ellipse cx="300" cy="120" rx="44" ry="54" fill="#6b4226"/>
      <path d="M 258 104 Q 262 62 300 60 Q 338 62 342 104 Q 330 82 300 80 Q 270 82 258 104 Z" fill="#111"/>
      <rect x="284" y="166" width="32" height="30" fill="#6b4226"/>
      <!-- Male torso: broad shoulders, V-taper, flat chest -->
      <path d="M 300 192 L 200 214 Q 176 224 170 260 L 150 420 L 178 424 L 200 300 L 214 360 Q 222 420 236 470 L 364 470 Q 378 420 386 360 L 400 300 L 422 424 L 450 420 L 430 260 Q 424 224 400 214 Z" fill="#6b4226"/>
      <!-- Legs -->
      <path d="M 236 470 L 364 470 L 372 560 L 356 780 L 312 780 L 304 580 L 296 580 L 288 780 L 244 780 L 228 560 Z" fill="#6b4226"/>
      <!-- Chest and ab contour lines -->
      <g stroke="#4a2c18" stroke-width="2" fill="none" opacity="0.7">
        <path d="M 236 282 Q 266 300 296 284"/>
        <path d="M 304 284 Q 334 300 364 282"/>
        <line x1="300" y1="300" x2="300" y2="440"/>
      </g>
      ${garment.split('FABRIC').join(fabric).split('ACCENT').join(accent)}
      <text x="300" y="760" fill="${accent}" font-size="14" font-family="sans-serif" font-weight="bold" text-anchor="middle" letter-spacing="3">${label}</text>
    </svg>
  `);
}

export const SAMPLE_GARMENTS: SampleGarmentPreset[] = [
  {
    id: 'mens_thong',
    title: "Men's Thong",
    category: "Men's Micro Wear",
    silhouetteType: 'Thong',
    garmentDescription: "Black men's thong on a male body: full front pouch, thin rear strap, mid-to-low-rise elastic waistband with clean edge binding.",
    keyFeatures: ['Thin Rear Strap', 'Full Front Pouch', 'Mid/Low-Rise Waistband', 'Clean Edge Binding'],
    thumbnailSvg: maleCutSvg({
      accent: '#f43f5e',
      fabric: '#18181b',
      label: "MEN'S THONG",
      garment: `
        <path d="M 236 462 Q 300 474 364 462 L 364 474 Q 300 486 236 474 Z" fill="FABRIC" stroke="ACCENT" stroke-width="1.5"/>
        <path d="M 262 476 Q 300 482 338 476 Q 326 520 300 540 Q 274 520 262 476 Z" fill="FABRIC" stroke="ACCENT" stroke-width="1.5"/>`,
    }),
  },
  {
    id: 'mens_g_string',
    title: "Men's G-string",
    category: "Men's Micro Wear",
    silhouetteType: 'G-string',
    garmentDescription: "Black men's g-string on a male body: minimal front pouch, string back, and thin string waistband.",
    keyFeatures: ['String Back', 'String Waistband', 'Minimal Front Pouch', 'Fine Elastic Cords'],
    thumbnailSvg: maleCutSvg({
      accent: '#38bdf8',
      fabric: '#18181b',
      label: "MEN'S G-STRING",
      garment: `
        <path d="M 236 470 Q 300 482 364 470" stroke="ACCENT" stroke-width="3" fill="none"/>
        <path d="M 274 478 Q 300 484 326 478 Q 318 512 300 528 Q 282 512 274 478 Z" fill="FABRIC" stroke="ACCENT" stroke-width="1.5"/>`,
    }),
  },
  {
    id: 'mens_side_tie_g_string',
    title: "Men's Side-tie G-string",
    category: "Men's Micro Wear",
    silhouetteType: 'Side-tie G-string',
    garmentDescription: "Men's side-tie g-string on a male body: front pouch, string back, and tie cords knotted at each hip.",
    keyFeatures: ['Hip Tie Cords', 'String Back', 'Front Pouch', 'Knotted Sides'],
    thumbnailSvg: maleCutSvg({
      accent: '#f59e0b',
      fabric: '#1c1917',
      label: "SIDE-TIE G-STRING",
      garment: `
        <path d="M 240 470 Q 300 482 360 470" stroke="ACCENT" stroke-width="3" fill="none"/>
        <path d="M 240 470 l -12 22 M 240 470 l 4 24" stroke="ACCENT" stroke-width="2.5" fill="none"/>
        <path d="M 360 470 l 12 22 M 360 470 l -4 24" stroke="ACCENT" stroke-width="2.5" fill="none"/>
        <circle cx="240" cy="470" r="5" fill="ACCENT"/>
        <circle cx="360" cy="470" r="5" fill="ACCENT"/>
        <path d="M 272 478 Q 300 484 328 478 Q 318 514 300 530 Q 282 514 272 478 Z" fill="FABRIC" stroke="ACCENT" stroke-width="1.5"/>`,
    }),
  },
  {
    id: 'mens_cheeky_brief',
    title: "Men's Cheeky Brief",
    category: "Men's Micro Wear",
    silhouetteType: 'Cheeky brief',
    garmentDescription: "Men's cheeky brief on a male body: front pouch, low-rise waistband, and partial rear coverage that rides up the cheeks.",
    keyFeatures: ['Partial Rear Coverage', 'Front Pouch', 'Low-Rise Waistband', 'Cheeky Leg Line'],
    thumbnailSvg: maleCutSvg({
      accent: '#34d399',
      fabric: '#1f2937',
      label: "MEN'S CHEEKY BRIEF",
      garment: `
        <path d="M 236 460 Q 300 472 364 460 L 362 490 Q 330 506 312 548 L 288 548 Q 270 506 238 490 Z" fill="FABRIC" stroke="ACCENT" stroke-width="1.5"/>
        <path d="M 236 460 Q 300 472 364 460 L 364 472 Q 300 484 236 472 Z" fill="ACCENT" opacity="0.8"/>`,
    }),
  },
  {
    id: 'mens_low_rise_bikini_brief',
    title: "Men's Low-rise Bikini Brief",
    category: "Men's Micro Wear",
    silhouetteType: 'Low-rise bikini brief',
    garmentDescription: "Men's low-rise bikini brief on a male body: front pouch, full back coverage, low-rise waistband, and high-cut leg openings.",
    keyFeatures: ['Full Back Coverage', 'Low Rise', 'High-Cut Leg', 'Front Pouch'],
    thumbnailSvg: maleCutSvg({
      accent: '#a78bfa',
      fabric: '#1e1b4b',
      label: "LOW-RISE BIKINI BRIEF",
      garment: `
        <path d="M 236 466 Q 300 476 364 466 L 360 486 Q 326 500 310 546 L 290 546 Q 274 500 240 486 Z" fill="FABRIC" stroke="ACCENT" stroke-width="1.5"/>
        <path d="M 236 466 Q 300 476 364 466 L 364 474 Q 300 484 236 474 Z" fill="ACCENT" opacity="0.8"/>`,
    }),
  },
];

export const QUICK_EDIT_PROMPTS = [
  'Highlight thong waistband and strap lines with subtle anime rim lighting',
  'Add floating cherry blossom (sakura) petals swirling gently in the scene',
  'Shift lighting to golden hour sunset rim light with soft anime glow',
  'Transform background into a serene modern minimalist anime studio apartment with warm sunlight',
  'Add an ethereal glowing anime aura around the character',
  'Enhance micro wear fabric sheen and waistband texture',
  'Add soft watercolor anime bokeh background with gentle pastel tones',
  'Refine anime eye reflections and sparkling light particle ambiance',
];
