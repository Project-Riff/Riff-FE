import { redirect } from "next/navigation";

// 예전 주소. 빠르게 만들기가 관리자 첫 화면(/admin)으로 옮겨졌다.
export default function AdminBatchPage() {
  redirect("/admin");
}
