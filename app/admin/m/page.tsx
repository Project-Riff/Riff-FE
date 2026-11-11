import type { Metadata, Viewport } from "next";
import MobileUploadPage from "@/components/admin/MobileUploadPage";

export const metadata: Metadata = {
  title: "Ryff 업로드",
  manifest: "/admin-manifest.webmanifest",
  appleWebApp: { capable: true, title: "Ryff 업로드", statusBarStyle: "default" },
  icons: { apple: "/admin-icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: "#ff7a2f",
  width: "device-width",
  initialScale: 1,
};

export default function AdminMobilePage() {
  return <MobileUploadPage />;
}
