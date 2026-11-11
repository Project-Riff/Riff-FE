export type Stage =
  | "queued"
  | "uploaded"
  | "compressing"
  | "probing"
  | "analyzing"
  | "cutting"
  | "tts"
  | "rendering"
  | "done"
  | "error";

export type ResumeFrom =
  | "full"
  | "analysis"
  | "script"
  | "title"
  | "subtitle-only"
  | "auto-subtitle"
  | "subtitle"
  | "tts"
  | "body";

export type AnalysisMood = "energetic" | "cozy" | "premium" | "cute";

export interface StoreInfo {
  address?: string;
  subtitle?: string;
  strengths?: string;
  thumbnailTitle?: string;
  thumbnailFont?: string;
  contentType?: string;
  addressDisplay?: string;
  sourceAudio?: string;
  sfx?: string;
  /** 자동 자막(STT) 교정표. "잘못 인식된 말 => 고칠 말"을 한 줄에 하나씩. */
  subtitleCorrections?: string;
}

export interface Segment {
  start: number;
  end: number;
  label?: string;
}

export type AnalysisShotType =
  | "food_hook"
  | "location"
  | "interior"
  | "food_detail"
  | "ending";

export type AnalysisSegment = {
  start: number;
  end: number;
  label: string;
  shotType: AnalysisShotType;
};

export type SceneChunk = {
  id: string;
  start: number;
  end: number;
  duration: number;
};

export type SubtitleItem = {
  start: number;
  end: number;
  text: string;
};

export type AnalysisResult = {
  title: string;
  heroTitle?: string;
  heroSubtitle?: string;
  mood: AnalysisMood;
  narration: string;
  bgmTags: string[];
  segments: AnalysisSegment[];
  subtitles: SubtitleItem[];
};

export interface JobLog {
  t: number;
  stage: Stage;
  progress: number;
  message?: string;
}

export interface JobArtifacts {
  sourcePath?: string;
  sourceOriginalPath?: string;
  compressedPath?: string;
  sourceUrl?: string;
  sceneChunksPath?: string;
  mergedSourcePath?: string;
  sourcePartRanges?: Array<{
    index: number;
    name: string;
    start: number;
    end: number;
  }>;
  analysisPath?: string;
  subtitlePath?: string;
  subtitleUrl?: string;
  analysisUrl?: string;
  bodyUrl?: string;
  ttsUrl?: string;
  clipPaths?: string[];
  ttsPath?: string;
  bodyPath?: string;
  overlayPath?: string;
  finalPath?: string;
  finalUrl?: string;
  thumbnailUrl?: string;
  thumbnailPath?: string;
  thumbnailCandidates?: Array<{
    index: number;
    url: string;
    path: string;
  }>;
  thumbnailPreferredIndex?: number;
  menuName?: string;
  instagramCaption?: string;
  sfxDiagnostics?: Array<{
    presetId: string;
    matchedKeyword: string;
    shotType: AnalysisShotType;
    label: string;
    startSec: number;
    volume: number;
    trimToSec: number;
  }>;
}

export interface Job {
  id: string;
  createdAt: number;
  updatedAt: number;

  stage: Stage;
  progress: number;
  message?: string;
  error?: string;
  sourceName?: string;

  sourcePath?: string;
  sourceUrl?: string;
  /** 같은 주제 영상 여러 개를 올렸을 때 각 원본 파일. 파이프라인 시작 시 하나로 합친다. */
  sourceParts?: Array<{ path: string; name: string }>;

  storeInfo?: StoreInfo;

  analysis?: AnalysisResult;
  artifacts?: JobArtifacts;
  logs?: JobLog[];

  // 나중에 중간 단계부터 재개할 때 사용
  resumeFrom?: ResumeFrom;
}
