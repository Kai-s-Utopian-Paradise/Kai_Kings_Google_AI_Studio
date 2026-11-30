/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  Camera,
  Shirt,
  ShieldCheck,
  Wand2,
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Sliders,
  ChevronRight,
  Info,
} from 'lucide-react';
import { Header } from './components/Header';
import { ImageUploader } from './components/ImageUploader';
import { prepareImageForUpload, describePrepError } from './lib/prepareImage';
import { FidelityPanel } from './components/FidelityPanel';
import { StyleSelector } from './components/StyleSelector';
import { ComparisonViewer } from './components/ComparisonViewer';
import { EditPanel } from './components/EditPanel';
import { CameraModal } from './components/CameraModal';
import { ExportModal } from './components/ExportModal';
import { HistoryDrawer } from './components/HistoryDrawer';
import { TextToAnimeModal } from './components/TextToAnimeModal';
import { FeatureAnalysis, TransformationItem, UndergarmentSilhouette, normalizeSilhouette } from './types';
import { SampleGarmentPreset } from './data/samplePresets';
import { friendlyImageError, isSafetyBlockResponse, SOFTENED_NOTE, FAL_NOTE, HF_NOTE } from './lib/imageErrors';

export default function App() {
  // Image State
  const [referenceImage, setReferenceImage] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<FeatureAnalysis | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);

  // Settings State
  const [selectedStyle, setSelectedStyle] = useState<string>('Makoto Shinkai');
  const [garmentFidelity, setGarmentFidelity] = useState<'strict' | 'stylized'>('strict');
  const [identityFidelity, setIdentityFidelity] = useState<number>(95);
  const [selectedSilhouette, setSelectedSilhouette] = useState<UndergarmentSilhouette>('Thong');
  const [aspectRatio, setAspectRatio] = useState<string>('3:4');
  const [customPrompt, setCustomPrompt] = useState<string>('');

  // Transformation Results State
  const [transformedAnimeImage, setTransformedAnimeImage] = useState<string | null>(null);
  const [historyVersions, setHistoryVersions] = useState<string[]>([]);
  const [activeVersionIndex, setActiveVersionIndex] = useState<number>(0);
  const [isTransforming, setIsTransforming] = useState<boolean>(false);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isQuotaExhausted, setIsQuotaExhausted] = useState<boolean>(false);
  const [isSafetyBlocked, setIsSafetyBlocked] = useState<boolean>(false);
  // True when the current result came from the softened safety retry.
  const [wasSoftened, setWasSoftened] = useState<boolean>(false);
  // True when the current result was rendered by the Fal fallback.
  const [viaFal, setViaFal] = useState<boolean>(false);
  // True when the current result was rendered by the free Hugging Face fallback.
  const [viaHf, setViaHf] = useState<boolean>(false);

  // Modal Visibility State
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [isExportOpen, setIsExportOpen] = useState<boolean>(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [isTextToAnimeOpen, setIsTextToAnimeOpen] = useState<boolean>(false);

  // Local Storage History
  const [savedHistory, setSavedHistory] = useState<TransformationItem[]>(() => {
    try {
      const stored = localStorage.getItem('anime_garment_history');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Save history to local storage
  useEffect(() => {
    try {
      localStorage.setItem('anime_garment_history', JSON.stringify(savedHistory));
    } catch {
      // Storage quota or private browsing
    }
  }, [savedHistory]);

  // Deep Scan Features with the server's text model (TEXT_MODEL, default gemini-3.8-flash)
  const scanFeatures = async (imageDataUrl: string) => {
    setIsAnalyzing(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/analyze-features', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: imageDataUrl }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to analyze features');
      }
      setAnalysis(data.analysis);
    } catch (err: any) {
      console.warn('Feature analysis warning:', err.message);
      // Soft fail: create basic analysis fallback so user can still transform smoothly
      setAnalysis({
        personalFeatures: {
          faceShape: 'Preserved subject facial contours and proportions',
          eyes: 'Faithful anime eye geometry and color',
          hair: 'Accurate hair structure, parting, and natural color tones',
        },
        garmentDetails: {
          primaryGarments: ['Subject outfit and styled garments'],
          patternsAndPrints: 'Exact replication of textile patterns, weave, and seams',
          texturesAndFabrics: 'Authentic fabric shading and draping',
        },
      });
    } finally {
      setIsAnalyzing(false);
    }
  };

  // Image Selection Handler (Upload, Camera, or Preset)
  // Every source (upload, camera, sample SVG card, history) is normalized to JPEG/PNG/WebP
  // base64 here, so the API never receives SVG, HEIC or oversized images.
  const handleImageSelected = async (rawImage: string, sampleInfo?: SampleGarmentPreset) => {
    let imageDataUrl: string;
    try {
      imageDataUrl = await prepareImageForUpload(rawImage);
    } catch (err) {
      setErrorMessage(describePrepError(err));
      return;
    }
    setReferenceImage(imageDataUrl);
    setTransformedAnimeImage(null);
    setHistoryVersions([]);
    setActiveVersionIndex(0);
    setErrorMessage(null);

    if (sampleInfo) {
      // Immediate preset metadata for instant fidelity display
      setAnalysis({
        personalFeatures: {
          faceShape: 'Athletic proportional facial contours and jawline',
          eyes: 'Focused expressive anime character eyes',
          hair: 'Sculpted athletic anime hair highlights and clean contour',
        },
        garmentDetails: {
          primaryGarments: [sampleInfo.title, sampleInfo.silhouetteType],
          patternsAndPrints: sampleInfo.garmentDescription,
          texturesAndFabrics: sampleInfo.keyFeatures.join(', '),
          structuralElements: `${sampleInfo.silhouetteType} on a man's body with accurate strap widths, front pouch, elastic waistband, and rear coverage`,
        },
      });
    } else {
      scanFeatures(imageDataUrl);
    }
  };

  // Run Anime Transformation
  // mode 'animelock' uses the fixed AnimeLock prompt (MAPPA-style 2D cel, vertical 9:16).
  const handleTransform = async (mode: 'standard' | 'animelock' = 'standard') => {
    if (!referenceImage || isTransforming) return;
    setIsTransforming(true);
    setErrorMessage(null);
    const isAnimeLock = mode === 'animelock';
    const stylePresetUsed = isAnimeLock ? 'AnimeLock' : selectedStyle;

    try {
      const res = isAnimeLock
        ? await fetch('/api/animelock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64: referenceImage }),
          })
        : await fetch('/api/transform-anime', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imageBase64: referenceImage,
              stylePreset: selectedStyle,
              garmentFidelity,
              identityFidelity,
              undergarmentSilhouette: selectedSilhouette,
              customPrompt,
              aspectRatio,
              analysis,
            }),
          });

      const data = await res.json();
      if (!res.ok || !data.success) {
        const safetyBlock = isSafetyBlockResponse(data);
        setIsSafetyBlocked(safetyBlock);
        if (!safetyBlock && (data.isQuotaError || res.status === 429)) {
          setIsQuotaExhausted(true);
        }
        throw new Error(friendlyImageError(data, 'Anime transformation failed'));
      }
      setIsSafetyBlocked(false);
      setWasSoftened(!!data.softened);
      setViaFal(data.provider === 'fal');
      setViaHf(data.provider === 'huggingface');

      const generatedUrl = data.animeImageUrl;
      // Keep follow-up edits in the AnimeLock vertical frame.
      if (isAnimeLock) setAspectRatio('9:16');
      setTransformedAnimeImage(generatedUrl);
      setHistoryVersions([generatedUrl]);
      setActiveVersionIndex(0);

      // Save item to history
      const newItem: TransformationItem = {
        id: `trans_${Date.now()}`,
        timestamp: Date.now(),
        originalImage: referenceImage,
        currentAnimeImage: generatedUrl,
        historyVersions: [generatedUrl],
        stylePreset: stylePresetUsed,
        garmentFidelity,
        identityFidelity,
        undergarmentSilhouette: selectedSilhouette,
        customPrompt: isAnimeLock ? undefined : customPrompt,
        analysis: analysis || undefined,
        usedModel: data.usedModel,
        notes: data.notes,
        softened: !!data.softened,
        provider: data.provider === 'fal' || data.provider === 'huggingface' ? data.provider : 'google',
      };

      setSavedHistory((prev) => [newItem, ...prev.slice(0, 24)]);
    } catch (err: any) {
      console.error(err);
      setErrorMessage(
        err.message ||
          'Failed to transform image into anime. Please verify your GEMINI_API_KEY has image generation permissions or try another style.'
      );
    } finally {
      setIsTransforming(false);
    }
  };

  // Apply Iterative Text Prompt Edit to Anime Image
  const handleApplyEdit = async (editPrompt: string) => {
    if (!transformedAnimeImage || isEditing) return;
    setIsEditing(true);
    setErrorMessage(null);

    try {
      const res = await fetch('/api/edit-anime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentAnimeImage: transformedAnimeImage,
          editPrompt,
          aspectRatio,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        const safetyBlock = isSafetyBlockResponse(data);
        setIsSafetyBlocked(safetyBlock);
        if (!safetyBlock && (data.isQuotaError || res.status === 429)) {
          setIsQuotaExhausted(true);
        }
        throw new Error(friendlyImageError(data, 'Failed to edit image'));
      }
      setIsSafetyBlocked(false);
      setWasSoftened(!!data.softened);
      setViaFal(data.provider === 'fal');
      setViaHf(data.provider === 'huggingface');

      const updatedUrl = data.editedImageUrl;
      setTransformedAnimeImage(updatedUrl);
      setHistoryVersions((prev) => [...prev, updatedUrl]);
      setActiveVersionIndex(historyVersions.length);
    } catch (err: any) {
      console.error(err);
      setErrorMessage(err.message || 'Image edit failed. Please try a different prompt.');
    } finally {
      setIsEditing(false);
    }
  };

  // Rollback / Switch Version in Stack
  const handleSelectVersion = (index: number) => {
    if (historyVersions[index]) {
      setActiveVersionIndex(index);
      setTransformedAnimeImage(historyVersions[index]);
    }
  };

  // Load Past Transformation from History
  const handleLoadHistoryItem = (item: TransformationItem) => {
    setReferenceImage(item.originalImage);
    setTransformedAnimeImage(item.currentAnimeImage);
    setWasSoftened(!!item.softened);
    setViaFal(item.provider === 'fal');
    setViaHf(item.provider === 'huggingface');
    setHistoryVersions(item.historyVersions || [item.currentAnimeImage]);
    setActiveVersionIndex((item.historyVersions?.length || 1) - 1);
    setSelectedStyle(item.stylePreset);
    setGarmentFidelity(item.garmentFidelity);
    setIdentityFidelity(item.identityFidelity);
    if (item.undergarmentSilhouette) setSelectedSilhouette(normalizeSilhouette(item.undergarmentSilhouette));
    if (item.analysis) setAnalysis(item.analysis);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col selection:bg-rose-500 selection:text-white">
      {/* Top App Header */}
      <Header
        onOpenTextToAnime={() => setIsTextToAnimeOpen(true)}
        onOpenHistory={() => setIsHistoryOpen(true)}
        historyCount={savedHistory.length}
      />

      {/* Main Studio Viewport */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Banner / Guarantees */}
        <div className="bg-gradient-to-r from-zinc-900 via-zinc-900 to-rose-950/40 border border-zinc-800 rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-400 text-[10px] font-mono font-semibold uppercase tracking-wider border border-rose-500/30">
                Micro Wear &amp; Identity Preserved
              </span>
              <span className="text-xs text-zinc-400 font-mono">
                Powered by Nano Banana 2.1 (gemini-nano-banana-2.1)
              </span>
            </div>
            <h2 className="text-sm sm:text-base font-bold text-white">
              Transform into accurate, identical Japanese anime art while locking your thongs and micro wear cut, fabrics, and facial traits
            </h2>
          </div>

          <div className="flex items-center space-x-3 text-xs text-zinc-400 shrink-0">
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <span>Strap, Pouch &amp; Waistband Tracking</span>
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <span>Contour Silhouette Lock</span>
            </div>
          </div>
        </div>

        {/* Error Alert Banner */}
        {errorMessage && (
          <div className="p-4 rounded-xl bg-rose-950/40 border border-rose-800/80 text-xs text-rose-200 flex flex-col sm:flex-row items-start gap-3 animate-in fade-in duration-200">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-1">
              <span className="font-bold text-sm text-white block">
                {isQuotaExhausted
                  ? 'Paid Gemini API Key Required for Image Generation'
                  : isSafetyBlocked
                    ? "Blocked by Google's Safety Filter"
                    : 'Transformation Notice'}
              </span>
              <p className="text-zinc-300 leading-relaxed">{errorMessage}</p>
              {isQuotaExhausted && (
                <div className="pt-2 flex flex-wrap gap-2 text-[11px]">
                  <span className="text-zinc-400">
                    💡 Tip: In AI Studio, ensure your attached API key has Pay-as-you-go billing enabled to unlock image generation models.
                  </span>
                </div>
              )}
            </div>
            <button
              onClick={() => {
                setErrorMessage(null);
                setIsQuotaExhausted(false);
                setIsSafetyBlocked(false);
              }}
              className="text-rose-400 hover:text-white text-xs underline shrink-0 mt-1 sm:mt-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* 2-Column Responsive Studio Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Input, Reference, Fidelity Config (5 cols) */}
          <div className="lg:col-span-5 space-y-5">
            {/* Image Uploader & Live Camera Input */}
            <div className="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                <div className="flex items-center space-x-2">
                  <Shirt className="w-4 h-4 text-rose-400" />
                  <h3 className="text-sm font-bold text-white">1. Reference Fit / Thong &amp; Micro Wear</h3>
                </div>
                {referenceImage && (
                  <button
                    onClick={() => {
                      setReferenceImage(null);
                      setTransformedAnimeImage(null);
                      setAnalysis(null);
                    }}
                    className="text-xs text-zinc-400 hover:text-rose-400 transition"
                  >
                    Clear Photo
                  </button>
                )}
              </div>

              <ImageUploader
                currentImage={referenceImage}
                onImageSelected={handleImageSelected}
                onOpenCamera={() => setIsCameraOpen(true)}
                isAnalyzing={isAnalyzing}
                onImageError={setErrorMessage}
              />
            </div>

            {/* Feature & Garment Fidelity Controls */}
            <FidelityPanel
              analysis={analysis}
              isAnalyzing={isAnalyzing}
              garmentFidelity={garmentFidelity}
              onGarmentFidelityChange={setGarmentFidelity}
              identityFidelity={identityFidelity}
              onIdentityFidelityChange={setIdentityFidelity}
              selectedSilhouette={selectedSilhouette}
              onSelectSilhouette={setSelectedSilhouette}
              aspectRatio={aspectRatio}
              onAspectRatioChange={setAspectRatio}
              onReanalyze={() => referenceImage && scanFeatures(referenceImage)}
            />

            {/* Anime Studio Style Selector */}
            <StyleSelector
              selectedStyle={selectedStyle}
              onSelectStyle={setSelectedStyle}
              customPrompt={customPrompt}
              onCustomPromptChange={setCustomPrompt}
            />

            {/* Big Action Transform Button */}
            <button
              onClick={() => handleTransform('standard')}
              disabled={!referenceImage || isTransforming || isAnalyzing}
              className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-rose-600 via-pink-600 to-purple-600 hover:opacity-95 disabled:opacity-40 text-white font-bold text-sm tracking-wide transition shadow-xl shadow-rose-600/25 flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              {isTransforming ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Transforming with 100% Garment Fidelity...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-5 h-5 text-amber-300" />
                  <span>Transform into Identical Anime Art</span>
                  <ChevronRight className="w-4 h-4 ml-1" />
                </>
              )}
            </button>

            {/* AnimeLock: fixed prompt, MAPPA-style 2D cel, vertical 9:16 */}
            <button
              onClick={() => handleTransform('animelock')}
              disabled={!referenceImage || isTransforming || isAnalyzing}
              title="Same locked prompt every time. Your photo carries the outfit and setting."
              className="w-full py-3 px-6 rounded-2xl border border-rose-500/40 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 text-rose-200 font-semibold text-sm transition flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              {isTransforming ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Wand2 className="w-4 h-4 text-rose-400" />
              )}
              <span>AnimeLock (MAPPA 2D cel, 9:16)</span>
            </button>
          </div>

          {/* Right Column: Comparison Viewer & Iterative Editor (7 cols) */}
          <div className="lg:col-span-7 space-y-5">
            {transformedAnimeImage && referenceImage ? (
              <>
                {wasSoftened && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-950/40 border border-amber-800/60 text-[11px] text-amber-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                    <span>{SOFTENED_NOTE}</span>
                  </div>
                )}
                {viaHf && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-violet-950/40 border border-violet-800/60 text-[11px] text-violet-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 text-violet-400" />
                    <span>{HF_NOTE}</span>
                  </div>
                )}
                {viaFal && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-sky-950/40 border border-sky-800/60 text-[11px] text-sky-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 text-sky-400" />
                    <span>{FAL_NOTE}</span>
                  </div>
                )}

                {/* Interactive Split Slider Comparison Viewer */}
                <ComparisonViewer
                  originalImage={referenceImage}
                  animeImage={transformedAnimeImage}
                  stylePreset={selectedStyle}
                  onOpenExport={() => setIsExportOpen(true)}
                />

                {/* Prompt-based Image Editor (Feature Block) */}
                <EditPanel
                  onApplyEdit={handleApplyEdit}
                  isEditing={isEditing}
                  historyVersions={historyVersions}
                  activeVersionIndex={activeVersionIndex}
                  onSelectVersion={handleSelectVersion}
                />
              </>
            ) : (
              /* Empty Canvas State with Guides */
              <div className="bg-zinc-900/40 border border-zinc-800/80 rounded-2xl p-8 sm:p-12 text-center flex flex-col items-center justify-center min-h-[480px]">
                <div className="w-16 h-16 rounded-2xl bg-zinc-800/60 border border-zinc-700/60 flex items-center justify-center text-zinc-400 mb-4 shadow-inner">
                  <Sparkles className="w-8 h-8 text-rose-400 animate-pulse" />
                </div>

                <h3 className="text-base font-bold text-white mb-2">
                  Studio Canvas Ready
                </h3>
                <p className="text-xs text-zinc-400 max-w-md leading-relaxed mb-6">
                  Select or upload your garment photo on the left, then click{' '}
                  <span className="text-rose-400 font-semibold">Transform into Identical Anime Art</span>.
                  You'll be able to compare with an interactive split slider, inspect seam fidelity with a 2.5x loupe, and use iterative text prompts to refine the art.
                </p>

                {/* Feature Checklist */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left w-full max-w-md bg-zinc-950/60 p-4 rounded-xl border border-zinc-800/80">
                  <div className="flex items-start space-x-2 text-xs text-zinc-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>Exact fabric patterns, logos &amp; seam structures preserved</span>
                  </div>
                  <div className="flex items-start space-x-2 text-xs text-zinc-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>Facial identity, eyes, hair texture &amp; skin tone accuracy</span>
                  </div>
                  <div className="flex items-start space-x-2 text-xs text-zinc-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>Choice of 7 authentic Japanese anime studio aesthetics</span>
                  </div>
                  <div className="flex items-start space-x-2 text-xs text-zinc-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>Natural language prompt editing with Nano Banana 2.1</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-800/80 py-4 bg-zinc-950 text-center text-xs text-zinc-500 font-mono">
        Anime Garment &amp; Identity Studio • Powered by Nano Banana 2.1 &amp; Gemini 3.8 Flash
      </footer>

      {/* Modals */}
      <CameraModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={(dataUrl) => handleImageSelected(dataUrl)}
      />

      {referenceImage && transformedAnimeImage && (
        <ExportModal
          isOpen={isExportOpen}
          onClose={() => setIsExportOpen(false)}
          originalImage={referenceImage}
          animeImage={transformedAnimeImage}
          stylePreset={selectedStyle}
        />
      )}

      <HistoryDrawer
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        items={savedHistory}
        onSelectItem={handleLoadHistoryItem}
        onClearHistory={() => setSavedHistory([])}
      />

      <TextToAnimeModal
        isOpen={isTextToAnimeOpen}
        onClose={() => setIsTextToAnimeOpen(false)}
        onUseAsReference={(imgUrl) => handleImageSelected(imgUrl)}
      />
    </div>
  );
}
