import { headers } from "next/headers";
import { cloudAuth } from "@/lib/cloud-auth.mjs";
import BrainView from "@/components/BrainView";

export default async function Home() {
  const auth = cloudAuth();
  if (auth.hosted && auth.deny(new Request("https://localhost/", { headers: await headers() }))) {
    return <main style={{ display: "grid", placeContent: "center", minHeight: "100dvh", textAlign: "center" }}>
      <h1>Tbrain</h1>
      <form action="/api/auth/login"><button style={{ padding: 16 }}>Sign in with GitHub</button></form>
    </main>;
  }
  return (
    <>
      <link rel="preload" href="/brain-face.json" as="fetch" crossOrigin="anonymous" />
      <BrainView hosted={auth.hosted} />
    </>
  );
}
