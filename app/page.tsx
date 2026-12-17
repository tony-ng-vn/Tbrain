import BrainView from "@/components/BrainView";

export default function Home() {
  return (
    <>
      <link rel="preload" href="/brain-face.json" as="fetch" crossOrigin="anonymous" />
      <BrainView />
    </>
  );
}
