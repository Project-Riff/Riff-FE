import { describe, expect, it } from "vitest";
import { finalizeCaption } from "@/src/server/ryff/instagram-publish";
import { makeJob } from "./helpers";

const CAPTION = "훅!\n\n📍#맛집\n\n본문\n\n📍(상세 주소 입력)\n⏰ (영업 시간 및 휴무일)\n\n#a #b";

describe("finalizeCaption — 본문 자리표시자", () => {
  it("주소·영업시간이 있으면 채운다", () => {
    const job = makeJob({ id: "j1", storeInfo: { address: "서울 마포구 연남동", addressDisplay: "full", businessHours: "매일 11-21시" } });
    const result = finalizeCaption(CAPTION, job);
    expect(result).toContain("📍서울 마포구 연남동");
    expect(result).toContain("⏰ 매일 11-21시");
    expect(result).not.toContain("입력)");
  });

  it("값이 없으면 그 줄을 지우고 빈 줄이 겹치지 않게 한다", () => {
    const result = finalizeCaption(CAPTION, makeJob({ id: "j2", storeInfo: {} }));
    expect(result).not.toMatch(/상세|영업 시간/);
    expect(result).not.toMatch(/\n{3,}/);
    expect(result.endsWith("#a #b")).toBe(true);
  });

  it("주소 표시를 '안 함'으로 하면 주소 줄도 지운다", () => {
    const result = finalizeCaption(CAPTION, makeJob({ id: "j3", storeInfo: { address: "서울", addressDisplay: "none" } }));
    expect(result).not.toContain("서울");
  });

  it("일반 영상의 (상세 장소 입력)도 처리하고 2200자로 자른다", () => {
    const long = `📍(상세 장소 입력)\n${"가".repeat(3000)}`;
    const result = finalizeCaption(long, makeJob({ id: "j4", storeInfo: { address: "부산 해운대", addressDisplay: "full" } }));
    expect(result.startsWith("📍부산 해운대")).toBe(true);
    expect(result.length).toBe(2200);
  });
});
