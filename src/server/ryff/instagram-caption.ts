import { geminiModel } from "./gemini-model";
import { GoogleGenAI } from "@google/genai";
import { getJob, patchJob, pushJobLog } from "./job-store";
import { getContentAddress, getContentType } from "@/lib/shortform-options";
import type { Job } from "./types";
import { getTopPerformingCaptions } from "./instagram-performance";

export async function generateInstagramCaption(jobId: string): Promise<string> {
  console.log(`[InstagramCaption] Starting for job=${jobId}`);

  try {
    return await runInstagramCaption(jobId);
  } catch (error) {
    await pushJobLog(
      jobId,
      "done",
      100,
      `인스타그램 본문 생성 실패: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    throw error;
  }
}

async function runInstagramCaption(jobId: string): Promise<string> {
  const job = await getJob(jobId);
  if (!job) throw new Error("Job not found");

  await patchJob(jobId, {
    stage: "rendering",
    progress: 99,
    message: "인스타그램 본문 생성 중...",
  });

  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY가 없습니다.");
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const isRestaurant = getContentType(job.storeInfo?.contentType).id === "restaurant";
  const menuName = job.artifacts?.menuName?.trim() || (isRestaurant ? "맛집" : "");
  const address = getContentAddress(job.storeInfo);
  const subtitle = job.storeInfo?.subtitle?.trim() || "";
  const strengths = job.storeInfo?.strengths?.trim() || "";
  const narration = job.analysis?.narration?.trim() || "";

  const promptText = isRestaurant
    ? `
당신은 한국의 맛집 인스타그램 인플루언서입니다. 아래 매장 정보와 영상 내레이션을 바탕으로, 예시 포맷과 똑같은 톤·구조·이모지 사용으로 인스타그램 본문을 작성하세요.

[매장 정보]
- 메뉴/음식: ${menuName}
- 주소: ${address || "(미입력)"}
- 컨셉/부제: ${subtitle || "(미입력)"}
- 가게 특장점: ${strengths || "(미입력)"}

[영상 내레이션]
${narration || "(없음)"}

[예시 포맷 — 이 흐름/톤/이모지 사용/문장 길이를 그대로 모방]

누가 참치 사준다고 하면 무조건 여기입니다. 🐟
친구 반응 제대로 터지는 참치 맛집

📍#참치

입안에서 사르르 녹는 참치 뱃살에 소주 한 잔 걸치니까 미쳤다 .. 🤤
해동 완벽하고 기름기 꽉 찬 참치 퀄리티가 진짜 미친놈입니다. 신선함이 남달라요.
저는 김에 참치 싸서 제대로 조졌는데, 혀에 감기는 녹진한 맛 때문에 술을 안 시킬 수가 없는 맛임 ..

참치 한 점에 소주 한 잔? 이건 못 참지 🍶
오늘 제대로 된 고급 안주 때리고 싶은 형들은 당장 여기로 달려가세요! 🫶🏻

최고급 부위만 엄선해 내어주는 사장님의 자부심이 담긴 곳 🇰🇷
지친 퇴근길에 힐링을 선물할 아지트 같은 공간입니다!

📍(상세 주소 입력)
⏰ (영업 시간 및 휴무일)

#참치 #참치맛집 #참치회 #강서구참치 #화곡동참치 #술집추천 #안주맛집 #먹스타그램 #소주도둑

[작성 규칙]
- 위 예시와 동일한 단락 구조를 그대로 유지:
  (1) 첫 훅 한 문장 + 캐치프레이즈 한 문장
  (2) "📍#${menuName.replace(/\s+/g, "")}" 한 줄
  (3) 맛/식감/경험 묘사 단락 (2~3문장)
  (4) 짧은 권유 + CTA 단락 (2문장)
  (5) 매장/공간 분위기 묘사 단락 (2문장)
  (6) "📍(상세 주소 입력)" 줄 + "⏰ (영업 시간 및 휴무일)" 줄
  (7) 해시태그 한 줄
- 단락 사이는 빈 줄로 구분. 줄바꿈은 예시 그대로 모방.
- 한국어 인스타 구어체. 짧은 문장. 친구한테 추천하듯 친근하게. 슬랭/감탄("미쳤다", "조졌다", "녹진한", "사르르", "꽉 찬", "이건 못 참지" 등) 적절히 사용.
- 이모지 6~10개 적절히 배치 (음식/감정/공간 어울리는 것).
- 메뉴 "${menuName}"을 본문 곳곳에 자연스럽게 녹여서 반복.
- 주소·영업시간 줄은 반드시 "(상세 주소 입력)", "(영업 시간 및 휴무일)" placeholder 그대로 출력. 실제 주소/시간을 채우지 말 것.
- 마지막 해시태그 줄은 8~10개. 메뉴/카테고리/지역 조합. 지역 해시태그는 주소에서 시·구·동을 뽑아 "#XX구${menuName}", "#XX동${menuName}" 형태로. 주소가 없으면 일반 해시태그만.
- 출력은 본문 텍스트만. 머리말, 설명, 코드블록, 따옴표 감싸기 금지.
`
    : buildGeneralCaptionPrompt(job, { menuName, address, subtitle, strengths, narration });

  let caption = "";

  // 같은 계정에서 반응이 좋았던 본문을 참고 예시로 붙여, 잘 된 말투·구조를 따라가게 한다.
  const topCaptions = getTopPerformingCaptions(job.storeInfo?.instagramAccountId);
  const feedbackBlock = topCaptions.length
    ? `

[참고: 이 계정에서 반응이 좋았던 본문]
아래는 실제로 조회수·반응이 높았던 본문입니다. 내용은 베끼지 말고, 훅 문장 스타일·문장 길이·이모지 밀도·해시태그 구성처럼 반응을 만든 요소만 참고하세요. 위의 형식 규칙이 우선입니다.
${topCaptions
  .map(
    (item, index) =>
      `--- 예시 ${index + 1} (조회 ${item.insights.views ?? "-"}, 도달 ${item.insights.reach ?? "-"}, 저장 ${item.insights.saved ?? "-"})\n${item.caption}`,
  )
  .join("\n")}
---`
    : "";

  try {
    const response = await ai.models.generateContent({
      model: geminiModel(),
      contents: [{ text: promptText + feedbackBlock }],
    });

    caption = (response.text || "").trim();
  } catch (error) {
    console.error("[InstagramCaption] Gemini call failed:", error);
    throw error;
  }

  if (!caption) {
    throw new Error("Gemini returned empty caption");
  }

  const cleaned = caption
    .replace(/^```[a-zA-Z]*\n?/g, "")
    .replace(/```$/g, "")
    .trim();

  console.log(
    `[InstagramCaption] Generated (${cleaned.length} chars): ${cleaned.slice(0, 80)}...`,
  );

  await patchJob(jobId, {
    artifacts: {
      instagramCaption: cleaned,
    },
  });

  await pushJobLog(jobId, "rendering", 99, "인스타그램 본문 생성 완료");

  return cleaned;
}

function buildGeneralCaptionPrompt(
  job: Job,
  input: {
    menuName: string;
    address: string;
    subtitle: string;
    strengths: string;
    narration: string;
  },
) {
  const contentType = getContentType(job.storeInfo?.contentType);
  const subjectTag = input.menuName.replace(/\s+/g, "");

  return `
당신은 한국의 인기 인스타그램 크리에이터입니다. 아래 영상 정보와 영상 내레이션을 바탕으로 인스타그램 본문을 작성하세요.

[영상 정보]
- 영상 종류: ${contentType.label}
- 영상 종류 설명: ${contentType.hint}
- 핵심 주제: ${input.menuName || "(영상 내레이션에서 판단)"}
- 주소/장소: ${input.address || "(사용 안 함)"}
- 컨셉/부제: ${input.subtitle || "(미입력)"}
- 강조할 점: ${input.strengths || "(미입력)"}

[영상 내레이션]
${input.narration || "(없음)"}

[단락 구조 — 반드시 유지]
(1) 첫 훅 한 문장 + 캐치프레이즈 한 문장
(2) "📍#${subjectTag || "핵심주제"}" 한 줄 (핵심 주제를 공백 없이 해시태그로)
(3) 경험/감정/인상 묘사 단락 (2~3문장)
(4) 짧은 공감 또는 권유 + CTA 단락 (2문장)
(5) 분위기나 여운을 묘사하는 단락 (2문장)
(6) ${input.address ? '"📍(상세 장소 입력)" 한 줄' : "장소 줄은 넣지 말 것"}
(7) 해시태그 한 줄

[작성 규칙]
- 단락 사이는 빈 줄로 구분.
- 한국어 인스타 구어체. 짧은 문장. 친구한테 공유하듯 친근하게. "미쳤다", "소름", "이건 못 참지" 같은 감탄을 적절히 사용.
- 영상 종류에 맞는 표현을 쓰세요. 영상에 음식이 없다면 맛/먹방 표현을 쓰지 마세요.
- 이모지 6~10개 적절히 배치 (주제/감정/분위기에 어울리는 것).
- 선택된 컷과 내레이션에 없는 사실(가격, 날짜, 결과, 이름 등)은 지어내지 마세요.
- 장소 줄을 넣는 경우 "(상세 장소 입력)" placeholder 그대로 출력. 실제 주소를 채우지 말 것.
- 마지막 해시태그 줄은 8~10개. 주제/카테고리${input.address ? "/지역" : ""} 조합.${input.address ? " 지역 해시태그는 주소에서 시·구·동을 뽑아 조합." : " 지역 해시태그는 넣지 말 것."}
- 출력은 본문 텍스트만. 머리말, 설명, 코드블록, 따옴표 감싸기 금지.
`;
}
