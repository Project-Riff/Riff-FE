import fs from "fs";
import { OVERLAY_FPS } from "@/remotion/constants";
import { getJob, patchJob, pushJobLog } from "./job-store";
import { ensureJobDirs } from "./local-paths";
import {
  probeVideo,
  detectStableSceneChunks,
  cutSegments,
  normalizeClipsForTimeline,
  concatClips,
  muxVideoWithAudioAndSubtitles,
  extractAudioForTranscription,
  ensureVerticalVideo,
  muxOverlayWithOriginalAudio,
  mergeSourceVideos,
  clampSegmentsToSourceParts,
  SourcePartRange,
} from "./ffmpeg";
import {
  analyzeCutsWithGemini,
  countNarrationChars,
  deriveRegionTitle,
  getNarrationCharBudget,
  regenerateScriptWithGemini,
} from "./gemini";
import { makeTtsWav, measureSubtitleTimings, probeAudioDuration } from "./macos-tts";
import { renderRemotionOverlay } from "./remotion";
import { buildSfxCues } from "./sfx";
import { writeSrtFile } from "./srt";
import {
  applyCorrections,
  applyCorrectionsToWords,
  buildSubtitleCues,
  parseCorrections,
  transcribeAudio,
} from "./stt";
import { handleAutoPublish } from "./instagram-publish";
import { generateInstagramCaption } from "./instagram-caption";
import { generateThumbnail } from "./thumbnail";
import { AnalysisResult, ResumeFrom, StoreInfo } from "./types";
import {
  getAddressDisplay,
  getToggle,
  isRestaurantContent,
} from "@/lib/shortform-options";

function rawErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Gemini 결제·키 문제는 영어 원문 대신 무엇을 해야 하는지 바로 보이게 바꾼다. 원문은 뒤에 남긴다. */
function errorMessage(error: unknown) {
  const raw = rawErrorMessage(error);

  if (/prepayment credits are depleted|"code"\s*:\s*402/i.test(raw)) {
    return `Gemini 크레딧이 소진됐습니다. AI Studio(https://ai.studio/projects)에서 충전해주세요. (원문: ${raw})`;
  }

  if (/API key not valid|API_KEY_INVALID/i.test(raw)) {
    return `Gemini API 키가 올바르지 않습니다. .env.local의 GEMINI_API_KEY를 확인해주세요. (원문: ${raw})`;
  }

  return raw;
}

function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, "utf-8");
  return JSON.parse(raw) as T;
}

function shouldSkipAnalysis(resumeFrom?: ResumeFrom) {
  return (
    resumeFrom === "analysis" ||
    resumeFrom === "script" ||
    resumeFrom === "title" ||
    resumeFrom === "subtitle-only" ||
    resumeFrom === "subtitle" ||
    resumeFrom === "tts" ||
    resumeFrom === "body"
  );
}

function shouldSkipSubtitle(resumeFrom?: ResumeFrom) {
  return (
    resumeFrom === "subtitle" ||
    resumeFrom === "tts" ||
    resumeFrom === "body"
  );
}

function shouldSkipTts(resumeFrom?: ResumeFrom) {
  return (
    resumeFrom === "tts" ||
    resumeFrom === "body" ||
    resumeFrom === "title" ||
    resumeFrom === "subtitle-only"
  );
}

function shouldSkipBody(resumeFrom?: ResumeFrom) {
  return (
    resumeFrom === "script" ||
    resumeFrom === "body" ||
    resumeFrom === "title" ||
    resumeFrom === "subtitle-only"
  );
}

function scaleSubtitleTimingsToDuration(
  subtitles: AnalysisResult["subtitles"],
  targetDuration: number,
) {
  if (!subtitles || subtitles.length === 0) {
    return subtitles;
  }

  const sourceDuration = subtitles[subtitles.length - 1]?.end ?? 0;

  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) {
    return subtitles;
  }

  const ratio = targetDuration / sourceDuration;
  const scaled = subtitles.map((item) => {
    const rawDuration = Math.max(0, item.end - item.start);
    const scaledDuration = Number((rawDuration * ratio).toFixed(3));

    return {
      ...item,
      start: 0,
      end: scaledDuration,
    };
  });

  let cursor = 0;

  return scaled
    .map((item, index) => {
      const isLast = index === scaled.length - 1;
      const duration = Math.max(0, item.end - item.start);
      const start =
        index === 0
          ? 0
          : Number(cursor.toFixed(3));
      const end = isLast
        ? Number(targetDuration.toFixed(3))
        : Number((start + duration).toFixed(3));

      cursor = end;

      return {
        ...item,
        start,
        end,
      };
    })
    .map((item, index, arr) => ({
      ...item,
      end:
        index === arr.length - 1
          ? item.end
          : Number(Math.min(item.end, arr[index + 1].start).toFixed(3)),
    }));
}

const TTS_OVERFLOW_TOLERANCE = 0.05;

async function synthesizeNarration(
  analysis: AnalysisResult,
  ttsPath: string,
  ttsDeadline: number,
) {
  const measuredSubtitles = await measureSubtitleTimings(
    analysis.subtitles,
    analysis.narration,
  );

  await makeTtsWav(analysis.narration, ttsPath, ttsDeadline);

  return {
    subtitles: measuredSubtitles,
    duration: await probeAudioDuration(ttsPath),
  };
}

function clearGeneratedArtifacts(paths: ReturnType<typeof ensureJobDirs>) {
  const filesToDelete = [
    paths.sceneChunksPath,
    paths.analysisPath,
    paths.subtitlePath,
    paths.ttsPath,
    paths.bodyPath,
    paths.overlayPath,
    paths.overlaySourcePath,
    paths.bodyPath.replace(/\.mp4$/, "_padded.mp4"),
    paths.finalPath,
  ];

  for (const filePath of filesToDelete) {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  if (fs.existsSync(paths.clipsDir)) {
    for (const fileName of fs.readdirSync(paths.clipsDir)) {
      const clipPath = `${paths.clipsDir}/${fileName}`;

      if (fs.existsSync(clipPath)) {
        fs.unlinkSync(clipPath);
      }
    }
  }
}

function assertFileExists(filePath: string, label: string) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} 파일이 없습니다: ${filePath}`);
  }
}

function assertAnalysis(analysis: AnalysisResult) {
  if (!analysis.segments || analysis.segments.length === 0) {
    throw new Error("Gemini 분석 결과에 segments가 없습니다.");
  }

  if (!analysis.subtitles || analysis.subtitles.length === 0) {
    throw new Error("Gemini 분석 결과에 subtitles가 없습니다.");
  }
}

function createAnalysisSkeleton(
  segments: AnalysisResult["segments"],
  storeInfo?: StoreInfo,
): AnalysisResult {
  return {
    title: "맛집 숏폼",
    heroTitle: storeInfo?.address?.trim()
      ? deriveRegionTitle(storeInfo.address, storeInfo.addressDisplay)
      : isRestaurantContent(storeInfo?.contentType)
        ? "맛집"
        : "",
    heroSubtitle: storeInfo?.subtitle?.trim() || "",
    mood: "energetic",
    narration: "",
    bgmTags: ["food", "shortform", "instagram"],
    segments,
    subtitles: [],
  };
}


/**
 * 중간 결과물을 public으로 복사해 브라우저에서 바로 내려받게 한다.
 * 재개 모드가 body.mp4 / tts.wav / analysis.json 업로드를 요구하므로,
 * 직전 작업물을 사이트에서 그대로 받을 수 있어야 한다.
 */
function publishArtifactFile(
  sourcePath: string,
  publicPath: string,
  publicUrl: string,
  label: string,
) {
  try {
    if (!fs.existsSync(sourcePath)) return undefined;

    fs.copyFileSync(sourcePath, publicPath);

    return publicUrl;
  } catch (error) {
    console.error(`[Pipeline] ${label} 공개 복사 실패:`, error);
    return undefined;
  }
}

/** 한 job의 중간 결과물을 한꺼번에 공개하고 URL 묶음을 돌려준다. */
function publishJobArtifacts(
  paths: ReturnType<typeof ensureJobDirs>,
  subtitlePath: string,
  options: { includeTts?: boolean } = {},
) {
  return {
    subtitleUrl: publishArtifactFile(
      subtitlePath,
      paths.subtitlePublicPath,
      paths.subtitleUrl,
      "subtitle",
    ),
    analysisUrl: publishArtifactFile(
      paths.analysisPath,
      paths.analysisPublicPath,
      paths.analysisUrl,
      "analysis",
    ),
    ttsUrl:
      options.includeTts === false
        ? undefined
        : publishArtifactFile(
            paths.ttsPath,
            paths.ttsPublicPath,
            paths.ttsUrl,
            "tts",
          ),
    // body는 오버레이 입력으로 이미 public에 복사돼 있어 그대로 가리킨다.
    bodyUrl: fs.existsSync(paths.overlaySourcePath)
      ? paths.overlaySourceUrl
      : undefined,
  };
}

/**
 * 이미 완성된 영상(나레이션 음성이 들어있는)을 받아 음성 인식으로 자막만 만들어 얹는다.
 * 컷 편집, 대본 생성, TTS를 전부 건너뛰고 STT -> 자막 -> 오버레이 -> 합성만 수행한다.
 */
async function runAutoSubtitlePipeline(jobId: string) {
  const job = await getJob(jobId);

  if (!job) throw new Error("job not found");
  if (!job.sourcePath) {
    throw new Error("자동 자막은 자막을 얹을 영상 파일이 필요합니다.");
  }

  const paths = ensureJobDirs(jobId);
  const subtitlePath = paths.subtitlePath;

  await patchJob(jobId, {
    stage: "probing",
    progress: 10,
    message: "영상 규격 확인",
    error: undefined,
  });
  await pushJobLog(jobId, "probing", 10, "영상 규격 확인");

  const bodyMeta = await ensureVerticalVideo(job.sourcePath, paths.bodyPath);
  fs.copyFileSync(paths.bodyPath, paths.overlaySourcePath);

  console.log(
    `[AutoSubtitle] body 준비 완료 duration=${bodyMeta.duration.toFixed(2)}s ${bodyMeta.width}x${bodyMeta.height}`,
  );

  await patchJob(jobId, {
    stage: "analyzing",
    progress: 30,
    message: "음성 추출 중",
    artifacts: { bodyPath: paths.bodyPath },
    error: undefined,
  });
  await pushJobLog(jobId, "analyzing", 30, "음성 추출 중");

  await extractAudioForTranscription(paths.bodyPath, paths.sttAudioPath);

  await patchJob(jobId, {
    stage: "analyzing",
    progress: 45,
    message: "음성 인식 중",
    error: undefined,
  });
  await pushJobLog(jobId, "analyzing", 45, "음성 인식 중");

  const transcript = await transcribeAudio(paths.sttAudioPath);

  await pushJobLog(
    jobId,
    "analyzing",
    60,
    `음성 인식 완료 (${transcript.words.length}단어${
      transcript.languageCode ? `, ${transcript.languageCode}` : ""
    })`,
  );

  const rules = parseCorrections(job.storeInfo?.subtitleCorrections);
  const { words: correctedWords, appliedCount } = applyCorrectionsToWords(
    transcript.words,
    rules,
  );
  const cues = buildSubtitleCues(correctedWords, {
    videoDurationSec: bodyMeta.duration,
  });

  if (cues.length === 0) {
    throw new Error(
      "음성에서 자막을 만들지 못했습니다. 나레이션이 또렷하게 들어간 영상인지 확인해주세요.",
    );
  }

  await pushJobLog(
    jobId,
    "analyzing",
    70,
    rules.length > 0
      ? `자막 ${cues.length}줄 생성, 교정 ${appliedCount}곳 적용`
      : `자막 ${cues.length}줄 생성`,
  );

  const analysis: AnalysisResult = {
    title: job.sourceName ?? "자동 자막",
    heroTitle: job.storeInfo?.address?.trim()
      ? deriveRegionTitle(job.storeInfo.address, job.storeInfo.addressDisplay)
      : "",
    heroSubtitle: job.storeInfo?.subtitle?.trim() || "",
    mood: "energetic",
    narration: applyCorrections(transcript.text, rules),
    bgmTags: [],
    segments: [
      {
        start: 0,
        end: bodyMeta.duration,
        label: "업로드 영상",
        shotType: "food_hook",
      },
    ],
    subtitles: cues,
  };

  fs.writeFileSync(
    paths.analysisPath,
    JSON.stringify(analysis, null, 2),
    "utf-8",
  );
  writeSrtFile(cues, subtitlePath);

  const publicArtifacts = publishJobArtifacts(paths, subtitlePath, {
    includeTts: false,
  });

  await patchJob(jobId, {
    stage: "rendering",
    progress: 80,
    message: "자막 오버레이 렌더 중",
    analysis,
    artifacts: {
      analysisPath: paths.analysisPath,
      bodyPath: paths.bodyPath,
      subtitlePath,
      ...publicArtifacts,
    },
    error: undefined,
  });
  await pushJobLog(jobId, "rendering", 80, "자막 오버레이 렌더 중");

  await renderRemotionOverlay(
    {
      videoSrc: paths.overlaySourceUrl,
      heroTitle: analysis.heroTitle ?? "",
      heroSubtitle: analysis.heroSubtitle,
      infoSubtitles: cues,
      durationInFrames: Math.ceil(bodyMeta.duration * OVERLAY_FPS),
    },
    paths.overlayPath,
  );

  await patchJob(jobId, {
    stage: "rendering",
    progress: 92,
    message: "원본 음성과 합성 중",
    error: undefined,
  });
  await pushJobLog(jobId, "rendering", 92, "원본 음성과 합성 중");

  await muxOverlayWithOriginalAudio(
    paths.overlayPath,
    paths.bodyPath,
    paths.finalPath,
  );

  const finalMeta = await probeVideo(paths.finalPath);

  console.log(
    `[AutoSubtitle] final 생성 완료 path=${paths.finalPath}, duration=${finalMeta.duration.toFixed(2)}s`,
  );

  try {
    await generateThumbnail(jobId);
  } catch (thumbnailError) {
    console.error("[AutoSubtitle] thumbnail generation failed:", thumbnailError);
  }

  await handleAutoPublish(jobId);

  await patchJob(jobId, {
    stage: "done",
    progress: 100,
    message: `완료 (${finalMeta.duration.toFixed(1)}초)`,
    analysis,
    artifacts: {
      analysisPath: paths.analysisPath,
      bodyPath: paths.bodyPath,
      subtitlePath,
      ...publicArtifacts,
      overlayPath: paths.overlayPath,
      finalPath: paths.finalPath,
      finalUrl: paths.finalUrl,
    },
    error: undefined,
  });

  await pushJobLog(
    jobId,
    "done",
    100,
    `완료 (${finalMeta.duration.toFixed(1)}초)`,
  );
}

export async function runRealPipeline(jobId: string) {
  try {
    console.log(`[Pipeline] start job=${jobId}`);

    const job = await getJob(jobId);

    if (!job) throw new Error("job not found");

    if (job.resumeFrom === "auto-subtitle") {
      await runAutoSubtitlePipeline(jobId);
      return;
    }

    if (
      !job.sourcePath &&
      job.resumeFrom !== "body" &&
      job.resumeFrom !== "script" &&
      job.resumeFrom !== "title" &&
      job.resumeFrom !== "subtitle-only"
    ) {
      throw new Error("sourcePath가 없습니다.");
    }

    const paths = ensureJobDirs(jobId);
    const resumeFrom = job.resumeFrom ?? "full";
    const subtitlePath = job.artifacts?.subtitlePath ?? paths.subtitlePath;

    if (resumeFrom === "full") {
      clearGeneratedArtifacts(paths);
      console.log("[Pipeline] full mode artifact reset done");
    }

    let sourceMeta: Awaited<ReturnType<typeof probeVideo>> | undefined;
    let sceneChunks: Awaited<ReturnType<typeof detectStableSceneChunks>> = [];
    let sourcePartRanges: SourcePartRange[] = job.artifacts?.sourcePartRanges ?? [];

    // 같은 주제 영상을 여러 개 올렸으면 먼저 하나로 합쳐 이후 단계는 영상 1개처럼 처리한다.
    // 붙는 순서는 상관없다: 컷은 Gemini가 전체에서 고르고, 배치는 구성(훅→위치→디테일→엔딩) 순으로 정해진다.
    if (
      job.sourceParts &&
      job.sourceParts.length > 1 &&
      (resumeFrom === "full" ||
        resumeFrom === "analysis" ||
        !fs.existsSync(paths.mergedSourcePath))
    ) {
      await patchJob(jobId, {
        stage: "probing",
        progress: 6,
        message: `영상 ${job.sourceParts.length}개 합치는 중`,
        error: undefined,
      });
      await pushJobLog(jobId, "probing", 6, `영상 ${job.sourceParts.length}개 합치는 중`);

      sourcePartRanges = await mergeSourceVideos(
        job.sourceParts,
        paths.mergedSourcePath,
        paths.sourcePartsDir,
      );

      job.sourcePath = paths.mergedSourcePath;

      await patchJob(jobId, {
        sourcePath: paths.mergedSourcePath,
        artifacts: {
          mergedSourcePath: paths.mergedSourcePath,
          sourcePartRanges,
        },
      });

      await pushJobLog(
        jobId,
        "probing",
        7,
        `영상 ${sourcePartRanges.length}개 합치기 완료 (총 ${sourcePartRanges[sourcePartRanges.length - 1].end.toFixed(1)}초)`,
      );
    }

    if (
      resumeFrom !== "body" &&
      resumeFrom !== "script" &&
      resumeFrom !== "title" &&
      resumeFrom !== "subtitle-only"
    ) {
      await patchJob(jobId, {
        stage: "probing",
        progress: 8,
        message: "영상 정보 확인",
        error: undefined,
      });

      await pushJobLog(jobId, "probing", 10, "영상 정보 확인");

      if (!job.sourcePath) {
        throw new Error("sourcePath가 없습니다.");
      }

      sourceMeta = await probeVideo(job.sourcePath);

      await patchJob(jobId, {
        stage: "probing",
        progress: 12,
        message: `길이 ${sourceMeta.duration.toFixed(1)}초 확인`,
        error: undefined,
      });

      await pushJobLog(
        jobId,
        "probing",
        15,
        `길이 ${sourceMeta.duration.toFixed(1)}초 확인`,
      );

      await patchJob(jobId, {
        stage: "probing",
        progress: 16,
        message: "안정 구간(scene chunk) 분석 중",
        error: undefined,
      });

      await pushJobLog(jobId, "probing", 18, "안정 구간(scene chunk) 분석 중");

      sceneChunks = await detectStableSceneChunks(job.sourcePath, {
        forcedBoundaries: sourcePartRanges.slice(1).map((range) => range.start),
      });

      fs.writeFileSync(
        paths.sceneChunksPath,
        JSON.stringify(sceneChunks, null, 2),
        "utf-8",
      );

      await patchJob(jobId, {
        stage: "probing",
        progress: 22,
        message: `안정 구간 ${sceneChunks.length}개 추출`,
        artifacts: {
          sceneChunksPath: paths.sceneChunksPath,
        },
        error: undefined,
      });

      await pushJobLog(
        jobId,
        "probing",
        22,
        `안정 구간 ${sceneChunks.length}개 추출`,
      );
    }

    let analysis: AnalysisResult;
    let regeneratedAnalysis = false;

    const existingAnalysisPath =
      job.artifacts?.analysisPath && fs.existsSync(job.artifacts.analysisPath)
        ? job.artifacts.analysisPath
        : fs.existsSync(paths.analysisPath)
          ? paths.analysisPath
          : undefined;

    if (shouldSkipAnalysis(resumeFrom)) {
      if (!existingAnalysisPath) {
        throw new Error(
          `resumeFrom=${resumeFrom} 이지만 analysis.json이 없습니다.`,
        );
      }

      await patchJob(jobId, {
        stage: "analyzing",
        progress: 28,
        message: "기존 분석 결과 불러오는 중",
        error: undefined,
      });

      await pushJobLog(jobId, "analyzing", 28, "기존 분석 결과 불러오는 중");

      analysis = readJsonFile<AnalysisResult>(existingAnalysisPath);
    } else {
      if (!job.sourcePath) {
        throw new Error("Gemini 분석을 위해 sourcePath가 필요합니다.");
      }

      await patchJob(jobId, {
        stage: "analyzing",
        progress: 28,
        message: "Gemini 전체 영상 업로드 및 분석 시작",
        error: undefined,
      });

      await pushJobLog(
        jobId,
        "analyzing",
        28,
        "Gemini 전체 영상 업로드 및 분석 시작",
      );

      const segments = clampSegmentsToSourceParts(
        await analyzeCutsWithGemini(
          job.sourcePath,
          job.storeInfo,
          jobId,
          sourceMeta?.duration,
          sceneChunks,
          sourcePartRanges,
        ),
        sourcePartRanges,
      );
      analysis = createAnalysisSkeleton(segments, job.storeInfo);
      regeneratedAnalysis = true;

      fs.writeFileSync(
        paths.analysisPath,
        JSON.stringify(analysis, null, 2),
        "utf-8",
      );

      console.log(`[Pipeline] analysis 저장 완료 path=${paths.analysisPath}`);
    }

    await patchJob(jobId, {
      stage: "analyzing",
      progress: 46,
      message: "컷 분석 완료",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "analyzing", 46, "컷 분석 완료");

    let clipPaths =
      regeneratedAnalysis
        ? []
        : job.artifacts?.clipPaths && job.artifacts.clipPaths.length > 0
          ? job.artifacts.clipPaths.filter((clipPath) =>
              fs.existsSync(clipPath),
            )
          : [];

    if (
      resumeFrom !== "body" &&
      resumeFrom !== "script" &&
      resumeFrom !== "title" &&
      resumeFrom !== "subtitle-only"
    ) {
      await patchJob(jobId, {
        stage: "cutting",
        progress: 58,
        message: "Gemini 분석 구간 컷팅 중",
        analysis,
        artifacts: {
          analysisPath: paths.analysisPath,
          subtitlePath,
        },
        error: undefined,
      });

      await pushJobLog(jobId, "cutting", 58, "Gemini 분석 구간 컷팅 중");

      if (!job.sourcePath) {
        throw new Error("clip 생성에는 sourcePath가 필요합니다.");
      }

      if (resumeFrom === "full" || clipPaths.length === 0) {
        const rawClipPaths = await cutSegments(
          job.sourcePath,
          analysis.segments,
          paths.clipsDir,
        );

        console.log("[Pipeline] raw clip 생성 완료", rawClipPaths);

        clipPaths = await normalizeClipsForTimeline(rawClipPaths, paths.clipsDir);

        console.log("[Pipeline] 20초 기준 clip 정규화 완료", clipPaths);
      }
    }

    if (
      clipPaths.length === 0 &&
      resumeFrom !== "body" &&
      resumeFrom !== "script" &&
      resumeFrom !== "title" &&
      resumeFrom !== "subtitle-only"
    ) {
      throw new Error("사용 가능한 clipPaths가 없습니다.");
    }

    if (!shouldSkipBody(resumeFrom) || !fs.existsSync(paths.bodyPath)) {
      await concatClips(clipPaths, paths.bodyPath);
      console.log(`[Pipeline] body 생성 완료 path=${paths.bodyPath}`);
    } else {
      assertFileExists(paths.bodyPath, "body");
      console.log(`[Pipeline] body 재사용 path=${paths.bodyPath}`);
    }

    const bodyMeta = await probeVideo(paths.bodyPath);

    fs.copyFileSync(paths.bodyPath, paths.overlaySourcePath);

    console.log(`[Pipeline] body duration=${bodyMeta.duration.toFixed(2)}s`);
    await patchJob(jobId, {
      stage: "cutting",
      progress: 66,
      message: "body 영상 준비 완료",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        bodyPath: paths.bodyPath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "cutting", 66, "body 영상 준비 완료");

    const ttsDeadline = Math.max(0.5, Number((bodyMeta.duration - 0.5).toFixed(3)));

    if (resumeFrom === "full" || resumeFrom === "script") {
      await patchJob(jobId, {
        stage: "analyzing",
        progress: 72,
        message: "선택된 컷 기준으로 문구 생성 중",
        analysis,
        artifacts: {
          analysisPath: paths.analysisPath,
          clipPaths,
          bodyPath: paths.bodyPath,
        },
        error: undefined,
      });

      await pushJobLog(jobId, "analyzing", 72, "선택된 컷 기준으로 문구 생성 중");

      analysis = await regenerateScriptWithGemini(analysis.segments, job.storeInfo, {
        targetDurationSec: ttsDeadline,
      });

      fs.writeFileSync(
        paths.analysisPath,
        JSON.stringify(analysis, null, 2),
        "utf-8",
      );

      console.log(`[Pipeline] body 이후 script 생성 완료 path=${paths.analysisPath}`);
    }

    if (
      resumeFrom === "title" &&
      (job.storeInfo?.address?.trim() ||
        getAddressDisplay(job.storeInfo?.addressDisplay) === "none")
    ) {
      analysis.heroTitle = deriveRegionTitle(
        job.storeInfo?.address,
        job.storeInfo?.addressDisplay,
      );
      fs.writeFileSync(
        paths.analysisPath,
        JSON.stringify(analysis, null, 2),
        "utf-8",
      );
      console.log(`[Pipeline] title-only analysis 갱신 완료 path=${paths.analysisPath}`);
    }

    if (resumeFrom === "subtitle-only" && job.storeInfo?.subtitle?.trim()) {
      analysis.heroSubtitle = job.storeInfo.subtitle.trim();
      fs.writeFileSync(
        paths.analysisPath,
        JSON.stringify(analysis, null, 2),
        "utf-8",
      );
      console.log(`[Pipeline] subtitle-only analysis 갱신 완료 path=${paths.analysisPath}`);
    }

    assertAnalysis(analysis);

    if (!shouldSkipSubtitle(resumeFrom)) {
      writeSrtFile(analysis.subtitles, subtitlePath);
      console.log(`[Pipeline] subtitle 저장 완료 path=${subtitlePath}`);
    } else {
      assertFileExists(subtitlePath, "subtitle");
      console.log(`[Pipeline] subtitle 재사용 path=${subtitlePath}`);
    }

    await patchJob(jobId, {
      stage: "tts",
      progress: 82,
      message: "TTS 생성 중",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        bodyPath: paths.bodyPath,
        subtitlePath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "tts", 82, "TTS 생성 중");

    if (!shouldSkipTts(resumeFrom) || !fs.existsSync(paths.ttsPath)) {
      let tts = await synthesizeNarration(analysis, paths.ttsPath, ttsDeadline);

      // 배속 상한에 걸려 영상보다 길어지면 끝부분이 잘리므로, 대본을 더 짧게 받아 한 번 더 만든다.
      const canRewriteScript = resumeFrom === "full" || resumeFrom === "script";

      if (canRewriteScript && tts.duration > ttsDeadline + TTS_OVERFLOW_TOLERANCE) {
        const currentChars = countNarrationChars(analysis.narration);
        const charBudget = Math.floor(
          Math.min(
            getNarrationCharBudget(ttsDeadline) * 0.8,
            currentChars * (ttsDeadline / tts.duration) * 0.9,
          ),
        );

        await pushJobLog(
          jobId,
          "tts",
          84,
          `나레이션이 영상보다 ${(tts.duration - ttsDeadline).toFixed(1)}초 길어 대본을 ${charBudget}자 이내로 다시 생성`,
        );

        analysis = await regenerateScriptWithGemini(analysis.segments, job.storeInfo, {
          targetDurationSec: ttsDeadline,
          charBudget,
        });
        assertAnalysis(analysis);
        tts = await synthesizeNarration(analysis, paths.ttsPath, ttsDeadline);
      }

      if (tts.duration > ttsDeadline + TTS_OVERFLOW_TOLERANCE) {
        await pushJobLog(
          jobId,
          "tts",
          86,
          `주의: 나레이션이 영상보다 ${(tts.duration - ttsDeadline).toFixed(1)}초 길어 끝부분이 잘릴 수 있음`,
        );
      }

      analysis.subtitles = scaleSubtitleTimingsToDuration(
        tts.subtitles,
        tts.duration,
      );
      writeSrtFile(analysis.subtitles, subtitlePath);
      fs.writeFileSync(
        paths.analysisPath,
        JSON.stringify(analysis, null, 2),
        "utf-8",
      );

      console.log(`[Pipeline] TTS 생성 완료 path=${paths.ttsPath}`);
    } else {
      assertFileExists(paths.ttsPath, "TTS");
      console.log(`[Pipeline] TTS 재사용 path=${paths.ttsPath}`);
    }

    await patchJob(jobId, {
      stage: "tts",
      progress: 88,
      message: "TTS 및 자막 동기화 완료",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        bodyPath: paths.bodyPath,
        subtitlePath,
        ttsPath: paths.ttsPath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "tts", 88, "TTS 및 자막 동기화 완료");

    await patchJob(jobId, {
      stage: "rendering",
      progress: 92,
      message: "20초 영상 합성 중",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        ttsPath: paths.ttsPath,
        subtitlePath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "rendering", 92, "20초 영상 합성 중");

    await patchJob(jobId, {
      stage: "rendering",
      progress: 96,
      message: "디자인 오버레이 렌더링",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        ttsPath: paths.ttsPath,
        subtitlePath,
        bodyPath: paths.bodyPath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "rendering", 96, "디자인 오버레이 렌더링");

    // 주소 사용 안 함이면 상단 큰 제목을 비운다.
    const overlayTitle =
      getAddressDisplay(job.storeInfo?.addressDisplay) === "none"
        ? ""
        : analysis.heroTitle?.trim() || analysis.title || "맛집 숏폼";
    const overlaySubtitle =
      job.storeInfo?.subtitle?.trim() ||
      analysis.heroSubtitle?.trim() ||
      undefined;

    await renderRemotionOverlay(
      {
        videoSrc: paths.overlaySourceUrl,
        heroTitle: overlayTitle,
        heroSubtitle: overlaySubtitle,
        infoSubtitles: analysis.subtitles,
        durationInFrames: Math.ceil(bodyMeta.duration * OVERLAY_FPS),
      },
      paths.overlayPath,
    );

    await patchJob(jobId, {
      stage: "rendering",
      progress: 98,
      message: "음성 및 자막 합성",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        ttsPath: paths.ttsPath,
        subtitlePath,
        bodyPath: paths.bodyPath,
        overlayPath: paths.overlayPath,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "rendering", 98, "음성 및 자막 합성");

    const sfxResult = buildSfxCues(analysis.segments);
    const sfxCues = sfxResult.cues;

    if (sfxResult.diagnostics.length > 0) {
      await pushJobLog(
        jobId,
        "rendering",
        97,
        `효과음 매칭 ${sfxResult.diagnostics
          .map(
            (item) =>
              `${item.presetId} <- ${item.shotType}(${item.matchedKeyword})`,
          )
          .join(", ")}`,
      );
    } else {
      await pushJobLog(jobId, "rendering", 97, "효과음 매칭 없음");
    }

    await patchJob(jobId, {
      artifacts: {
        sfxDiagnostics: sfxResult.diagnostics,
      },
    });

    const keepSourceAudio = getToggle(job.storeInfo?.sourceAudio) === "on";
    const keepSfx = getToggle(job.storeInfo?.sfx) === "on";

    await muxVideoWithAudioAndSubtitles(
      paths.overlayPath,
      paths.ttsPath,
      undefined,
      paths.finalPath,
      keepSfx ? sfxCues : [],
      keepSourceAudio ? 0.8 : 0,
    );

    const finalMeta = await probeVideo(paths.finalPath);

    console.log(
      `[Pipeline] final 생성 완료 path=${paths.finalPath}, duration=${finalMeta.duration.toFixed(2)}s`,
    );

    await patchJob(jobId, {
      stage: "rendering",
      progress: 99,
      message: "썸네일 및 게시물 패키징",
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        ttsPath: paths.ttsPath,
        subtitlePath,
        bodyPath: paths.bodyPath,
        overlayPath: paths.overlayPath,
        finalPath: paths.finalPath,
        finalUrl: paths.finalUrl,
      },
      error: undefined,
    });

    await pushJobLog(jobId, "rendering", 99, "썸네일 및 게시물 패키징");

    const publicArtifacts = publishJobArtifacts(paths, subtitlePath);

    try {
      await generateThumbnail(jobId);
    } catch (thumbnailError) {
      console.error("[Pipeline] thumbnail generation failed:", thumbnailError);
    }

    try {
      await generateInstagramCaption(jobId);
    } catch (captionError) {
      console.error("[Pipeline] instagram caption generation failed:", captionError);
    }

    await handleAutoPublish(jobId);

    await patchJob(jobId, {
      stage: "done",
      progress: 100,
      message: `완료 (${finalMeta.duration.toFixed(1)}초)`,
      analysis,
      artifacts: {
        analysisPath: paths.analysisPath,
        clipPaths,
        ttsPath: paths.ttsPath,
        subtitlePath,
        ...publicArtifacts,
        bodyPath: paths.bodyPath,
        overlayPath: paths.overlayPath,
        finalPath: paths.finalPath,
        finalUrl: paths.finalUrl,
      },
      error: undefined,
    });

    await pushJobLog(
      jobId,
      "done",
      100,
      `완료 (${finalMeta.duration.toFixed(1)}초)`,
    );
  } catch (error) {
    const message = errorMessage(error);

    console.error(`[Pipeline] job ${jobId} 실패:`, error);

    try {
      await patchJob(jobId, {
        stage: "error",
        progress: 100,
        message: `실패: ${message}`,
        error: message,
      });

      await pushJobLog(jobId, "error", 100, `실패: ${message}`);
    } catch (patchError) {
      console.error("[Pipeline] 실패 상태 기록 중 추가 오류:", patchError);
    }

    throw error;
  }
}
