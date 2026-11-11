import type { Metadata } from "next";
import ReviewPage from "@/components/ReviewPage";

export const metadata: Metadata = {
  title: "릴스 확인 | Ryff",
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ReviewPage token={token} />;
}
