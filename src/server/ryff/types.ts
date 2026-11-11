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
  /** 영업시간·휴무일. 본문의 "(영업 시간 및 휴무일)" 자리를 채운다. */
  businessHours?: string;
  /** 게시할 인스타 계정 ID (instagram-accounts 저장소). 비우면 기본 계정. */
  instagramAccountId?: string;
  /** 영상 완성 후 처리: manual=사람이 확인 후 게시, now=즉시 게시, slot=다음 게시 시간대에 예약 */
  publishMode?: PublishMode;
}

export type PublishMode = "manual" | "now" | "slot";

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
  instagramPublish?: InstagramPublishInfo;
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

export interface InstagramInsights {
  views?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  saved?: number;
  shares?: number;
  totalInteractions?: number;
  fetchedAt?: number;
}

export interface InstagramPublishInfo {
  status?: "scheduled" | "uploading" | "processing" | "published" | "error";
  accountId?: string;
  scheduledAt?: number;
  containerId?: string;
  mediaId?: string;
  permalink?: string;
  videoUrl?: string;
  /** 실제로 게시된 본문 (주소 자리 채운 뒤) */
  caption?: string;
  error?: string;
  publishedAt?: number;
  updatedAt?: number;
  insights?: InstagramInsights;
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

  /** 텔레그램 봇으로 들어온 작업이면 결과를 돌려보낼 채팅 */
  telegramChatId?: number;
  origin?: "studio" | "mobile" | "telegram";

  // 나중에 중간 단계부터 재개할 때 사용
  resumeFrom?: ResumeFrom;
}
