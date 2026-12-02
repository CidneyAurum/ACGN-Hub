import { createApp, h, reactive } from "vue";
import MediaPoster from "../../src/components/MediaPoster.vue";

export interface PosterFixture {
  id: string;
  src: string;
  loading?: "eager" | "lazy";
  top: number;
  left?: number;
}

declare global {
  interface Window {
    __posterFixtures: PosterFixture[];
    __posterState: { posters: PosterFixture[] };
  }
}

const state = reactive({ posters: window.__posterFixtures });
window.__posterState = state;

createApp({
  render: () => h("main", state.posters.map((item) => h("div", {
    key: item.id,
    id: item.id,
    style: { position: "absolute", top: `${item.top}px`, left: `${item.left ?? 30}px`, width: "160px", height: "230px" },
  }, [h(MediaPoster, { src: item.src, loading: item.loading ?? "lazy", alt: item.id })]))),
}).mount("#app");
