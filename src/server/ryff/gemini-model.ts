// 모든 Gemini 호출이 쓰는 모델 이름.
// .env.local의 GEMINI_MODEL로 바꿀 수 있다 (모델이 단종되면 코드 수정 없이 교체).
export const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";

export function geminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}
