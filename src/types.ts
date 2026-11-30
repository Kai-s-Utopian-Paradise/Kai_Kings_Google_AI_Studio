export interface PersonalFeatures {
  faceShape?: string;
  eyes?: string;
  hair?: string;
  distinctiveMarks?: string;
  expression?: string;
}

export interface GarmentDetails {
  primaryGarments?: string[];
  colors?: string[];
  patternsAndPrints?: string;
  texturesAndFabrics?: string;
  structuralElements?: string;
  accessories?: string[];
}

export interface FeatureAnalysis {
  personalFeatures: PersonalFeatures;
  garmentDetails: GarmentDetails;
  fidelityAnimePrompt?: string;
}

export interface AnimeStyle {
  id: string;
  name: string;
  studio: string;
  description: string;
  tags: string[];
  accentGradient: string;
  iconName: string;
}

export type UndergarmentSilhouette =
  | 'Auto-Detect'
  | 'Thong'
  | 'G-string'
  | 'Side-tie G-string'
  | 'Cheeky brief'
  | 'Low-rise bikini brief';

// Maps silhouette values saved by older versions of the app to Kai's current cuts.
const LEGACY_SILHOUETTE_MAP: Record<string, UndergarmentSilhouette> = {
  Thongs: 'Thong',
  'Micro Wear': 'G-string',
  'Cheeky Brief & Strings': 'Side-tie G-string',
  'Seamless High-Waist': 'Low-rise bikini brief',
};

const CURRENT_SILHOUETTES: UndergarmentSilhouette[] = [
  'Auto-Detect',
  'Thong',
  'G-string',
  'Side-tie G-string',
  'Cheeky brief',
  'Low-rise bikini brief',
];

export function normalizeSilhouette(value: string | undefined | null): UndergarmentSilhouette {
  if (!value) return 'Thong';
  if ((CURRENT_SILHOUETTES as string[]).includes(value)) return value as UndergarmentSilhouette;
  return LEGACY_SILHOUETTE_MAP[value] || 'Thong';
}

export interface SilhouettePresetOption {
  id: string;
  name: UndergarmentSilhouette;
  shortDesc: string;
  coverage: string;
  badge: string;
}

export interface TransformationItem {
  id: string;
  timestamp: number;
  originalImage: string;
  currentAnimeImage: string;
  historyVersions: string[];
  stylePreset: string;
  garmentFidelity: 'strict' | 'stylized';
  identityFidelity: number;
  undergarmentSilhouette?: UndergarmentSilhouette;
  customPrompt?: string;
  analysis?: FeatureAnalysis;
  usedModel?: string;
  notes?: string;
  softened?: boolean;
  provider?: 'google' | 'huggingface' | 'fal';
}
